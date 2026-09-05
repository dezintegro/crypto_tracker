import { Inject, Injectable } from "@nestjs/common";
import { buildSnapshot } from "@crypto-tracker/domain/buildSnapshot";
import { toDecimalText } from "@crypto-tracker/domain/decimal";
import type { PriceRef, Snapshot, Transport } from "@crypto-tracker/domain/types";
import { PrismaService } from "../prisma/prisma.service";
import { NETWORK_TRANSPORT } from "../http/network.transport";
import { withApiKeys } from "../http/keyed.transport";
import { PortfolioConfigService } from "./portfolio-config.service";

/** Что именно не вышло в Попытке. Диагностика, а не история Портфеля. */
export type AttemptFailure = { kind: "source" | "price"; subject: string; reason: string };

/**
 * Исход Попытки. Снимок отдаётся ВСЕГДА, даже когда он неполон: свежий
 * неполный честнее вчерашней суммы, выданной за текущую. В историю при этом
 * попадает только полный (ADR-0011), и `stored` говорит, что именно
 * произошло.
 */
export type AttemptResult = {
  attemptId: string;
  snapshot: Snapshot;
  stored: boolean;
  snapshotId?: string;
  failures: AttemptFailure[];
};

/** Сколько ждать обхода всех Источников, прежде чем счесть Попытку неудачной. */
const DEFAULT_DEADLINE_MS = 60_000;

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
    @Inject(NETWORK_TRANSPORT) private readonly transport: Transport,
  ) {}

  async take(userId: string): Promise<AttemptResult> {
    const attempt = await this.prisma.attempt.create({ data: { userId }, select: { id: true } });

    let snapshot: Snapshot;
    try {
      const config = await this.config.forUser(userId);
      snapshot = await buildSnapshot(config, withApiKeys(this.transport), {
        deadlineMs: Number(process.env["SNAPSHOT_DEADLINE_MS"] ?? DEFAULT_DEADLINE_MS),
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

    const snapshotId = await this.store(attempt.id, userId, snapshot);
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
  private async store(attemptId: string, userId: string, snapshot: Snapshot): Promise<string> {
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
  return failures;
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
