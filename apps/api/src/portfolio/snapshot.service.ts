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
  kind: "source" | "price" | "asset" | "composition";
  subject: string;
  reason: string;
};

/**
 * Отметка состава Источников: то значение `User.sourcesChangedAt`, которое
 * Попытка прочитала перед чтением самого состава. `null` — правок не было
 * вовсе.
 *
 * Это метка, а не момент: её сравнивают на равенство со значением, а не
 * на «раньше — позже» с чужими часами.
 */
type SourcesMark = Date | null;

/**
 * Исход Попытки. Снимок отдаётся ВСЕГДА, даже когда в историю он не пошёл:
 * свежий Снимок с названным изъяном честнее вчерашней суммы, выданной
 * за текущую. `stored` говорит, что именно произошло, а `failures` — почему.
 *
 * В историю не идут двое: неполный (ADR-0011) и снятый по составу, который
 * к моменту записи уже изменился. Второй полон, но не сравним с соседями
 * по истории — а ради сравнимости история и хранится.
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
   *
   * Отметка состава хранится вместе с обещанием: присоединяться к обходу,
   * читавшему ДРУГОЙ состав, нельзя — он вернёт Снимок без только что
   * заведённого Кошелька, да ещё и с исходом «снят только что».
   */
  private readonly running = new Map<
    string,
    { mark: SourcesMark; attempt: Promise<AttemptResult> }
  >();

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
    // Отметка состава читается ОДНИМ запросом вместе с отметкой последнего
    // Снимка — и до всего остального. Она нужна на обоих путях: на пути
    // «отдать готовый» ею сверяется Снимок, на пути «снимать» она уезжает
    // в новую Попытку.
    const { mark, latest } = await this.marks(userId);

    if (
      latestAt !== undefined &&
      Date.now() - latestAt.getTime() < freshnessMs &&
      // Свежесть — это не только «снят недавно», но и «снят по тому, что
      // отслеживается сейчас»: иначе владелец заведёт Кошелёк, вернётся
      // на дашборд и получит по порогу свежести Снимок без него.
      //
      // Снимка нет — переиспользовать нечего; сюда мы попадаем только гонкой
      // с чисткой истории.
      latest !== undefined &&
      sameMark(latest, mark)
    ) {
      return { kind: "reused", takenAt: latestAt };
    }

    // Порог свежести разводит запросы во ВРЕМЕНИ, но два одновременных
    // открытия страницы он не разводит: оба видят одинаково несвежую историю
    // и оба уходят обходить дюжину узлов. Второе открытие присоединяется
    // к первому, а не заводит вторую Попытку с теми же числами.
    //
    // Присоединяется, ОДНАКО, только пока состав тот же. Правка, пришедшая
    // после начала идущего обхода, в него не попала, и присоединившийся
    // получил бы Снимок без нового Кошелька за подписью «снят только что»;
    // поэтому правка посреди съёмки заводит вторую Попытку параллельно
    // первой. Цена — лишний обход дюжины узлов, и она названа: врущая сумма
    // дороже.
    const running = this.running.get(userId);
    if (running !== undefined && sameMark(running.mark, mark)) {
      return { kind: "attempt", attempt: await running.attempt };
    }

    // Отметка уезжает в Попытку прочитанной ДО состава — тем же значением,
    // которым сверялся готовый Снимок.
    const attempt = this.take(userId, mark).finally(() => {
      // Сверка по самому обещанию: если правка состава уже завела вторую
      // съёмку, окончание первой не должно выкидывать из карты чужую запись.
      // По отметке сверять нельзя — у двух записей она разная только потому,
      // что иначе вторая бы не завелась, и это совпадение, а не признак.
      if (this.running.get(userId)?.attempt === attempt) this.running.delete(userId);
    });
    this.running.set(userId, { mark, attempt });
    return { kind: "attempt", attempt: await attempt };
  }

  /**
   * Нынешняя отметка состава и отметка, с которой снят последний Снимок.
   *
   * Одним запросом, потому что это одно решение: сравниваются два ЗНАЧЕНИЯ
   * одной и той же колонки, и разъехаться им негде. Сравнивать метки времени
   * между собой — вот чего здесь нет намеренно: время правки ставится часами
   * процесса при UPDATE, а видимой правка становится только при COMMIT,
   * и съёмка, начатая внутри этого окна, читает состав БЕЗ правки, но
   * по часам выглядит начатой ПОСЛЕ неё. Сравнение значений этой щели
   * не имеет вовсе: прочитала старое значение — значит, читала и старый
   * состав.
   *
   * Правило серверное, а не признак «снять обязательно» от фронта: такой
   * признак пришлось бы не забыть в каждом месте, где состав правится,
   * а забыть его — молчаливая ошибка. Воркер и второй браузер получают
   * то же правило тем же вызовом.
   */
  private async marks(
    userId: string,
  ): Promise<{ mark: SourcesMark; latest: SourcesMark | undefined }> {
    const owner = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        sourcesChangedAt: true,
        // Тот же порядок, что и у `latestMoment`: речь про тот самый Снимок,
        // который порог и разрешил бы переиспользовать.
        snapshots: {
          orderBy: { takenAt: "desc" },
          take: 1,
          select: { attempt: { select: { sourcesChangedAt: true } } },
        },
      },
    });
    const snapshot = owner?.snapshots[0];
    return {
      mark: owner?.sourcesChangedAt ?? null,
      latest: snapshot === undefined ? undefined : snapshot.attempt.sourcesChangedAt,
    };
  }

  /**
   * Отметка состава приходит снаружи, когда съёмку заводит `takeIfStale`:
   * он прочитал её раньше и той же отметкой пометил съёмку в карте идущих.
   * Прочитать её здесь заново значило бы, что Попытка объявляет один состав,
   * а присоединение к ней проверяет другой.
   */
  async take(userId: string, mark?: SourcesMark): Promise<AttemptResult> {
    // Читается ПЕРЕД составом: правка, зафиксированная между двумя чтениями,
    // попадёт в состав, но не в отметку, и Попытка забракуется зря — лишний
    // обход. Обратный порядок ошибался бы в другую сторону: Снимок без правки
    // с отметкой правки, то есть тихо и в историю.
    const sourcesChangedAt = mark === undefined ? await this.currentMark(userId) : mark;
    const attempt = await this.prisma.attempt.create({
      data: { userId, sourcesChangedAt },
      select: { id: true },
    });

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

    const snapshotId = await this.persist(attempt.id, userId, snapshot, sourcesChangedAt);
    if (snapshotId === undefined) {
      // Снимок полон, но снят по составу, которого уже нет. Владельцу он
      // всё равно отдаётся — свежий Портфель без только что заведённого
      // Кошелька честнее вчерашней суммы, — а в историю не идёт.
      const outdated = outdatedSources();
      await this.recordFailure(attempt.id, outdated);
      return { attemptId: attempt.id, snapshot, stored: false, failures: outdated };
    }
    return { attemptId: attempt.id, snapshot, stored: true, snapshotId, failures: [] };
  }

  /** Нынешняя отметка состава Источников — для съёмки, заведённой не порогом. */
  private async currentMark(userId: string): Promise<SourcesMark> {
    const owner = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { sourcesChangedAt: true },
    });
    return owner?.sourcesChangedAt ?? null;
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
   * бы неотличим от полного и врал бы суммой; исход Попытки проставляется
   * здесь же, потому что Снимок без исхода — та же половина записи.
   *
   * Возвращает `undefined`, если состав Источников изменился, пока шла
   * съёмка: такой Снимок в историю не идёт. Он полон, но собран по составу,
   * которого уже нет, и потому не сравним с соседями по истории — планка та
   * же, что у неполного (ADR-0011). Дороже всего это стоило бы при неудаче
   * следующей Попытки: `GET /snapshots/latest` состав не сверяет вовсе,
   * и Портфель без только что заведённого Кошелька так и висел бы как
   * последнее известное состояние.
   *
   * Отметка перечитывается ВНУТРИ транзакции и с блокировкой строки
   * владельца: правка состава пишет туда же (`markSourcesChanged`), поэтому
   * блокировка выстраивает два события в очередь вместо гонки — иначе
   * правка, зафиксированная между сверкой и вставкой, оставила бы негодный
   * Снимок в истории молча. Цена — правка Списка ждёт записи Снимка;
   * это одна вставка на десяток строк, и владелец её не заметит.
   */
  private async persist(
    attemptId: string,
    userId: string,
    snapshot: Snapshot,
    mark: SourcesMark,
  ): Promise<string | undefined> {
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

    return this.prisma.$transaction(async (tx) => {
      // Голый SQL здесь ради одного слова — `FOR UPDATE`: у Prisma способа
      // взять строку под блокировку нет, а без неё сверка остаётся гонкой.
      const locked = await tx.$queryRaw<Array<{ sources_changed_at: Date | null }>>`
        SELECT sources_changed_at FROM users WHERE id = ${userId} FOR UPDATE
      `;
      // Владельца не стало, пока шла съёмка, — Снимку принадлежать некому,
      // и вставка всё равно упала бы на внешнем ключе. Отметка та же —
      // значит, состав тот же, и Снимок идёт в историю.
      const owner = locked[0];
      if (owner === undefined || !sameMark(owner.sources_changed_at, mark)) return undefined;

      const created = await tx.snapshot.create({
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

      await tx.attempt.update({
        where: { id: attemptId },
        data: { finishedAt: new Date(), outcome: "snapshot" },
      });
      return created.id;
    });
  }
}

/** Причина такой Попытки одной строкой — она же попадает в журнал. */
const SOURCES_CHANGED = "состав Источников изменился, пока шла съёмка";

/**
 * Разбор Попытки, чей Снимок собран по составу, которого уже нет.
 *
 * Одной записью, а не поимённым перечислением: назвать, ЧТО именно
 * изменилось, нечем — состав сверяется отметкой целиком, а хранить прежний
 * состав ради этой строки значило бы завести вторую историю рядом
 * с настоящей.
 */
const outdatedSources = (): AttemptFailure[] => [
  {
    kind: "composition",
    subject: "Источники",
    reason: `${SOURCES_CHANGED}: Снимок собран по составу, которого уже нет, и с соседями по истории не сравним`,
  },
];

/**
 * Один ли состав описывают две отметки. Сравниваются ЗНАЧЕНИЯ, а не порядок
 * во времени: «раньше — позже» отвечало бы на вопрос про часы, а спрашивают
 * про состав. Отметка двигается только вперёд и только правкой, поэтому
 * равенство значений и означает «между этими двумя чтениями правок не было».
 *
 * `null` равен только `null`: правок не было — это такое же состояние
 * состава, как и всякое другое.
 */
const sameMark = (left: SourcesMark, right: SourcesMark): boolean =>
  (left?.getTime() ?? null) === (right?.getTime() ?? null);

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

/**
 * Причина Попытки одной строкой — то, что читают в журнале первым.
 *
 * Названы все виды разбора, а не только два: причина, которой в этом списке
 * нет, оставляет `reason` пустым, и дыра в истории оказывается без
 * объяснения — ровно того, ради чего журнал и заведён.
 */
function summarize(failures: AttemptFailure[]): string {
  const parts: string[] = [];
  const named = (kind: AttemptFailure["kind"], prefix: string): void => {
    const picked = failures.filter((failure) => failure.kind === kind);
    if (picked.length > 0) {
      parts.push(`${prefix}: ${picked.map((failure) => failure.subject).join(", ")}`);
    }
  };

  named("source", "не ответили Источники");
  named("price", "не ответил источник цен");
  named("asset", "масштаб не влезает в историю у Активов");
  if (failures.some((failure) => failure.kind === "composition")) parts.push(SOURCES_CHANGED);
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
