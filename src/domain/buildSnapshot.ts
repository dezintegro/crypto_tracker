import { toDecimalNumber } from "./decimal";
import { realSleep, withDeadline, withRetry, type Sleep } from "./retry";
import { listSources } from "./sources";
import type { Config, Holding, Reading, Snapshot, Source, Transport, Unavailable } from "./types";

/** Цена Актива живёт минуту: обновление экрана не должно бить в источник цен заново. */
const PRICE_TTL_MS = 60_000;

type CachedPrice = { priceUsd: number; fetchedAtMs: number };

/** Кэш цен переживает отдельную сборку Снимка, поэтому создаётся снаружи. */
export type PriceCache = Map<string, CachedPrice>;

export function createPriceCache(): PriceCache {
  return new Map();
}

export type BuildSnapshotOptions = {
  now?: () => Date;
  priceCache?: PriceCache;
  /** Сколько раз пробовать Источник, прежде чем счесть его недоступным. */
  attempts?: number;
  baseDelayMs?: number;
  sleep?: Sleep;
  /** Общий предельный срок на всю сборку. */
  deadlineMs?: number;
};

type SourceResult =
  | { ok: true; source: Source; readings: Reading[] }
  | { ok: false; source: Source; reason: string };

async function readSource(
  source: Source,
  transport: Transport,
  signal: AbortSignal,
  retry: { attempts: number; baseDelayMs: number; sleep: Sleep },
): Promise<SourceResult> {
  try {
    const readings = await withDeadline(
      withRetry(() => source.read({ transport, signal }), retry),
      signal,
    );
    return { ok: true, source, readings };
  } catch (cause) {
    return { ok: false, source, reason: cause instanceof Error ? cause.message : String(cause) };
  }
}

async function fillPriceCache(
  coingeckoIds: string[],
  transport: Transport,
  cache: PriceCache,
  nowMs: number,
  signal: AbortSignal,
): Promise<void> {
  const missing = [...new Set(coingeckoIds)].filter((id) => {
    const cached = cache.get(id);
    return cached === undefined || nowMs - cached.fetchedAtMs >= PRICE_TTL_MS;
  });
  if (missing.length === 0) {
    return;
  }

  const response = (await transport(
    `https://api.coingecko.com/api/v3/simple/price?ids=${missing.join(",")}&vs_currencies=usd`,
    { signal },
  )) as Record<string, { usd?: number } | undefined>;

  for (const id of missing) {
    const priceUsd = response[id]?.usd;
    if (priceUsd !== undefined) {
      cache.set(id, { priceUsd, fetchedAtMs: nowMs });
    }
  }
}

export async function buildSnapshot(
  config: Config,
  transport: Transport,
  options: BuildSnapshotOptions = {},
): Promise<Snapshot> {
  const now = options.now ?? (() => new Date());
  const priceCache = options.priceCache ?? createPriceCache();
  const retry = {
    attempts: options.attempts ?? 3,
    baseDelayMs: options.baseDelayMs ?? 250,
    sleep: options.sleep ?? realSleep,
  };
  const at = now();

  const controller = new AbortController();
  const deadline = setTimeout(() => controller.abort(), options.deadlineMs ?? 20_000);

  try {
    const results: SourceResult[] = [];
    for (const source of listSources(config)) {
      results.push(await readSource(source, transport, controller.signal, retry));
    }

    const unavailableSources: Unavailable[] = results
      .filter((result) => !result.ok)
      .map((result) => ({
        sourceId: result.source.id,
        title: result.source.title,
        reason: result.ok ? "" : result.reason,
      }));

    const read = results.flatMap((result) =>
      result.ok ? result.readings.map((reading) => ({ source: result.source, reading })) : [],
    );

    // Цены запрашиваются одним обращением на все прочитанные Активы.
    try {
      await fillPriceCache(
        read.map(({ reading }) => reading.asset.coingeckoId),
        transport,
        priceCache,
        at.getTime(),
        controller.signal,
      );
    } catch {
      // Недоступность источника цен не делает Источники недоступными:
      // Холдинги остаются в Снимке с количеством и без стоимости.
    }

    const holdings: Holding[] = read.map(({ source, reading }) => {
      const priceUsd = priceCache.get(reading.asset.coingeckoId)?.priceUsd;
      return {
        sourceId: source.id,
        sourceKind: source.kind,
        address: reading.address,
        asset: reading.asset,
        amount: reading.amount,
        priceUsd,
        valueUsd:
          priceUsd === undefined
            ? undefined
            : toDecimalNumber(reading.amount, reading.asset.decimals) * priceUsd,
      };
    });

    const totalValueUsd = holdings.reduce((total, holding) => total + (holding.valueUsd ?? 0), 0);

    return { at, holdings, totalValueUsd, unavailableSources };
  } finally {
    clearTimeout(deadline);
  }
}
