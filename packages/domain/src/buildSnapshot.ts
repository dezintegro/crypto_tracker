import { toDecimalNumber } from "./decimal";
import { createPriceCache, fillPriceCache, priceOf, type PriceCache } from "./prices";
import { realSleep, withDeadline, withRetry, type Sleep } from "./retry";
import { listSources } from "./sources";
import type { Config, Holding, Reading, Snapshot, Source, Transport, Unavailable } from "./types";

export { createPriceCache, type PriceCache } from "./prices";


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
      // Пауза приходит Источнику той же, что и ретраям: ритм запросов —
      // часть способа чтения, и тест не должен платить за него ожиданием.
      withRetry(() => source.read({ transport, signal, sleep: retry.sleep }), {
        ...retry,
        // Источник с собственным ретраем перечитывать целиком нельзя:
        // у читающего Адреса по очереди с выдержкой второй заход удваивает
        // время и выбивает его из общего срока вместе со всеми Холдингами.
        attempts: source.retriesInternally === true ? 1 : retry.attempts,
      }),
      signal,
    );
    return { ok: true, source, readings };
  } catch (cause) {
    return { ok: false, source, reason: cause instanceof Error ? cause.message : String(cause) };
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
    // Источники опрашиваются одновременно: они независимы, а последовательный
    // обход складывал бы их задержки — у Tron собственный ритм в один запрос
    // в секунду, и он один съедал бы заметную часть общего срока.
    // readSource никогда не отклоняется, поэтому Promise.all здесь безопасен.
    const results: SourceResult[] = await Promise.all(
      listSources(config).map((source) => readSource(source, transport, controller.signal, retry)),
    );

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

    // Недоступность источника цен не делает Источники недоступными:
    // Холдинги остаются в Снимке с количеством и без стоимости.
    const priceFailures = await fillPriceCache(
      read.map(({ reading }) => reading.asset.price),
      (url) => withRetry(() => transport(url, { signal: controller.signal }), retry),
      priceCache,
      at.getTime(),
    );

    const holdings: Holding[] = read.map(({ source, reading }) => {
      const priceUsd = priceOf(priceCache, reading.asset.price, at.getTime());
      return {
        sourceId: source.id,
        sourceTitle: source.title,
        sourceKind: source.kind,
        address: reading.address,
        // Ярлык Кошелька едет с Холдингом, чтобы разрез мог подписать Адрес,
        // не заглядывая в конфигурацию. В подсчёт он не входит.
        wallet: reading.wallet,
        // Счёт внутри Источника — такая же подпись для глаз, как и Кошелёк.
        account: reading.account,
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

    const unpricedAssets = [
      ...new Set(
        holdings.filter((holding) => holding.valueUsd === undefined).map((h) => h.asset.symbol),
      ),
    ];

    // Оценённые площадкой считаются по объявлению Актива, а не по факту
    // наличия стоимости: Актив, чью котировку площадка не отдала, попадает
    // в unpricedAssets и повторяться во втором списке не должен.
    const venuePricedAssets = [
      ...new Set(
        holdings
          .filter(
            (holding) =>
              holding.valueUsd !== undefined &&
              holding.asset.price.kind === "fixed" &&
              holding.asset.price.venue !== undefined,
          )
          .map((holding) => holding.asset.symbol),
      ),
    ];

    return {
      at,
      holdings,
      totalValueUsd,
      unavailableSources,
      unpricedAssets,
      venuePricedAssets,
      priceFailures,
    };
  } finally {
    clearTimeout(deadline);
  }
}
