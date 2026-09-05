import { Inject, Injectable } from "@nestjs/common";
import { buildSnapshot } from "@crypto-tracker/domain/buildSnapshot";
import { toDecimalText } from "@crypto-tracker/domain/decimal";
import type { PriceRef, Snapshot, Transport } from "@crypto-tracker/domain/types";
import { PrismaService } from "../prisma/prisma.service";
import { NETWORK_TRANSPORT } from "../http/network.transport";
import { withApiKeys } from "../http/keyed.transport";
import { PortfolioConfigService } from "./portfolio-config.service";
import { RESTORED_DECIMALS, SnapshotStoreService } from "./snapshot-store.service";

/** Что именно не вышло в Попытке. Диагностика, а не история Портфеля. */
export type AttemptFailure = {
  kind: "source" | "price" | "asset";
  subject: string;
  reason: string;
};

/**
 * Исход Попытки. Снимок отдаётся ВСЕГДА, даже когда он неполон: свежий
 * неполный честнее вчерашней суммы, выданной за текущую. В историю при этом
 * попадает только полный (ADR-0011), и `stored` говорит, что именно
 * произошло.
 */
export type AttemptResult =
  | {
      attemptId: string;
      snapshot: Snapshot;
      stored: true;
      /** У попавшего в историю Снимка идентификатор есть всегда — это тип, а не обещание. */
      snapshotId: string;
      failures: AttemptFailure[];
    }
  | { attemptId: string; snapshot: Snapshot; stored: false; failures: AttemptFailure[] };

/**
 * Что сделал `takeIfStale`. Разбор случая обязателен: Попытка и отказ
 * от неё — разные события, и общая форма позволила бы показать вчерашний
 * Снимок как только что снятый.
 */
export type TakeOutcome =
  | { kind: "attempt"; attempt: AttemptResult }
  | { kind: "reused"; takenAt: Date };

/** Сколько ждать обхода всех Источников, прежде чем счесть Попытку неудачной. */
const DEFAULT_DEADLINE_MS = 60_000;

/**
 * Порог свежести: моложе этого срока Снимок считается текущим и заново
 * не снимается.
 *
 * Дашборд снимает Снимок при каждом открытии, и без порога перезагрузка
 * страницы означала бы полный обход дюжины узлов и CoinGecko. Минута выбрана
 * так, чтобы владелец не смотрел на устаревшие деньги: она короче любого
 * осмысленного «только что посмотрел и вернулся», но длиннее случайной
 * двойной загрузки.
 */
const DEFAULT_FRESHNESS_MS = 60_000;

/**
 * Сборка Снимка на сервере.
 *
 * Сервис ничего не знает про HTTP: периодический опрос подключится к нему
 * одним вызовом, без второй кодовой тропы. Это и есть причина, по которой
 * воркер вынесен за скоуп этапа, а не откладывает архитектуру.
 */
@Injectable()
export class SnapshotService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: PortfolioConfigService,
    private readonly stored: SnapshotStoreService,
    @Inject(NETWORK_TRANSPORT) private readonly transport: Transport,
  ) {}

  /**
   * Съёмки, идущие прямо сейчас, по владельцу. В памяти процесса, а не в базе:
   * это защита от двойного клика, а не распределённая блокировка. Воркер,
   * когда появится, будет ходить сюда же — и в одном процессе с API.
   */
  private readonly running = new Map<string, Promise<AttemptResult>>();

  /**
   * Снять Снимок, если последний уже несвежий. Порог живёт здесь, а не
   * в контроллере: периодический опрос обязан вести себя так же, а два
   * места с одним правилом рано или поздно разойдутся.
   *
   * Отдельный исход `reused`, а не молчаливая подмена: владельцу показывают
   * время Снимка, и «сняли сейчас» от «показали минутной давности» ничем
   * не должно отличаться только внутри сервера.
   */
  async takeIfStale(userId: string, freshnessMs = readFreshnessMs()): Promise<TakeOutcome> {
    const latestAt = await this.stored.latestMoment(userId);
    if (latestAt !== undefined && Date.now() - latestAt.getTime() < freshnessMs) {
      return { kind: "reused", takenAt: latestAt };
    }

    // Порог свежести разводит запросы во ВРЕМЕНИ, но два одновременных
    // открытия страницы он не разводит: оба видят одинаково несвежую историю
    // и оба уходят обходить дюжину узлов. Второй присоединяется к первому,
    // а не заводит вторую Попытку с теми же числами.
    const running = this.running.get(userId);
    if (running !== undefined) return { kind: "attempt", attempt: await running };

    const attempt = this.take(userId).finally(() => this.running.delete(userId));
    this.running.set(userId, attempt);
    return { kind: "attempt", attempt: await attempt };
  }

  async take(userId: string): Promise<AttemptResult> {
    const attempt = await this.prisma.attempt.create({ data: { userId }, select: { id: true } });

    let snapshot: Snapshot;
    try {
      const config = await this.config.forUser(userId);
      snapshot = await buildSnapshot(config, withApiKeys(this.transport), {
        deadlineMs: readMs("SNAPSHOT_DEADLINE_MS", DEFAULT_DEADLINE_MS, 1),
      });
    } catch (cause) {
      // Попытка, упавшая целиком, тоже остаётся в журнале: иначе дыра
      // в истории окажется без объяснения.
      const reason = cause instanceof Error ? cause.message : String(cause);
      await this.prisma.attempt.update({
        where: { id: attempt.id },
        data: { finishedAt: new Date(), outcome: "failed", reason },
      });
      throw cause;
    }

    const failures = judge(snapshot);
    if (failures.length > 0) {
      await this.recordFailure(attempt.id, failures);
      return { attemptId: attempt.id, snapshot, stored: false, failures };
    }

    const snapshotId = await this.persist(attempt.id, userId, snapshot);
    return { attemptId: attempt.id, snapshot, stored: true, snapshotId, failures: [] };
  }

  private async recordFailure(attemptId: string, failures: AttemptFailure[]): Promise<void> {
    await this.prisma.$transaction([
      this.prisma.attempt.update({
        where: { id: attemptId },
        data: {
          finishedAt: new Date(),
          outcome: "failed",
          reason: summarize(failures),
        },
      }),
      this.prisma.attemptFailure.createMany({
        data: failures.map((failure) => ({
          attemptId,
          kind: failure.kind,
          subject: failure.subject,
          reason: failure.reason,
        })),
      }),
    ]);
  }

  /**
   * Пишет Снимок целиком одной транзакцией. Наполовину записанный Снимок был
   * бы неотличим от полного и врал бы суммой.
   */
  private async persist(attemptId: string, userId: string, snapshot: Snapshot): Promise<string> {
    const prices = new Map<string, { priceUsd: number; origin: string }>();
    for (const holding of snapshot.holdings) {
      if (holding.priceUsd === undefined) continue;
      // Цена — свойство пары «Снимок + Актив»: один и тот же ETH в шести
      // Сетях приезжает шестью Холдингами с одной ценой.
      prices.set(holding.asset.key, {
        priceUsd: holding.priceUsd,
        origin: priceOrigin(holding.asset.price),
      });
    }

    const created = await this.prisma.snapshot.create({
      data: {
        attemptId,
        userId,
        takenAt: snapshot.at,
        totalUsd: snapshot.totalValueUsd,
        holdings: {
          createMany: {
            data: snapshot.holdings.map((holding) => ({
              sourceId: holding.sourceId,
              sourceKind: holding.sourceKind,
              address: holding.address ?? null,
              account: holding.account ?? null,
              // Размещение домен пока не проставляет: колонка ждёт чтения
              // протоколов, а не заполняется догадкой.
              placement: null,
              assetKey: holding.asset.key,
              symbol: holding.asset.symbol,
              amount: toDecimalText(holding.amount, holding.asset.decimals),
            })),
          },
        },
        prices: {
          createMany: {
            data: [...prices].map(([assetKey, price]) => ({
              assetKey,
              priceUsd: price.priceUsd,
              origin: price.origin,
            })),
          },
        },
      },
      select: { id: true },
    });

    await this.prisma.attempt.update({
      where: { id: attemptId },
      data: { finishedAt: new Date(), outcome: "snapshot" },
    });
    return created.id;
  }
}

/**
 * Планка Полноты. Снимок годится в историю, если ответили все Источники
 * И ни по одному Активу не отказал источник цен.
 *
 * Актив, цену которого спрашивать негде, планку не ломает: он попадает
 * в Снимок строкой без стоимости, и недостача видна поимённо
 * (CONTEXT.md, «Полнота»).
 */
function judge(snapshot: Snapshot): AttemptFailure[] {
  const failures: AttemptFailure[] = snapshot.unavailableSources.map((source) => ({
    kind: "source" as const,
    subject: source.sourceId,
    reason: source.reason,
  }));

  for (const failure of snapshot.priceFailures) {
    failures.push({ kind: "price", subject: failure.what, reason: failure.reason });
  }

  // Актив, чей масштаб не влезает в общий масштаб истории, записался бы
  // без ошибки и сломал бы ЧТЕНИЕ — навсегда и без пути к восстановлению:
  // масштаб приходит от площадки, и объявить она может что угодно. Пусть
  // лучше такая сборка честно забракуется, как и всякая другая непригодная.
  for (const key of oversizedAssets(snapshot)) {
    failures.push({
      kind: "asset",
      subject: key,
      reason:
        `масштаб Актива больше общего масштаба истории (${RESTORED_DECIMALS} знаков): ` +
        `записанное количество нельзя было бы прочитать обратно`,
    });
  }
  return failures;
}

/** Активы, чей масштаб не переживёт запись и чтение. Ключи, а не символы: чинить по ключу. */
function oversizedAssets(snapshot: Snapshot): string[] {
  return [
    ...new Set(
      snapshot.holdings
        .filter((holding) => holding.asset.decimals > RESTORED_DECIMALS)
        .map((holding) => holding.asset.key),
    ),
  ];
}

function summarize(failures: AttemptFailure[]): string {
  const sources = failures.filter((failure) => failure.kind === "source");
  const prices = failures.filter((failure) => failure.kind === "price");
  const parts: string[] = [];
  if (sources.length > 0) {
    parts.push(`не ответили Источники: ${sources.map((failure) => failure.subject).join(", ")}`);
  }
  if (prices.length > 0) {
    parts.push(`не ответил источник цен: ${prices.map((failure) => failure.subject).join(", ")}`);
  }
  return parts.join("; ");
}

/**
 * Кто дал цену. Без этого скачок в истории при объявлении Актива — смена
 * источника цены — был бы необъясним, а Дифф показал бы его приростом.
 */
function priceOrigin(ref: PriceRef): string {
  if (ref.kind !== "fixed") return "coingecko";
  // Цена без площадки — известная без всякого источника: так у количества,
  // уже выраженного в Базовой валюте.
  return ref.venue === undefined ? "declared" : "venue";
}

/**
 * Срок из окружения. Читается на каждый вызов, а не на старте: в отличие
 * от ключа шифрования, неверное значение здесь ничего не ломает, а подвинуть
 * порог не перезапуская сервер полезно.
 *
 * Непонятое значение откатывается к умолчанию, и пустая строка тоже:
 * `SNAPSHOT_DEADLINE_MS=` в `.env` даёт не «нет значения», а `""`, и `Number("")`
 * равен нулю. Нулевой дедлайн отменяет каждый запрос на следующем такте —
 * все Источники становятся недоступны, ни один Снимок не сохраняется,
 * и причина этого ниоткуда не видна.
 */
function readMs(name: string, fallback: number, minimum: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === "") return fallback;
  const value = Number(raw);
  return Number.isFinite(value) && value >= minimum ? value : fallback;
}

/** Порог свежести. Ноль законен и означает «снимать всегда». */
function readFreshnessMs(): number {
  return readMs("SNAPSHOT_FRESHNESS_MS", DEFAULT_FRESHNESS_MS, 0);
}
