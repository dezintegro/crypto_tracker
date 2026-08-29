import { toDecimalNumber } from "./decimal";
import type { Config, Holding, NetworkConfig, Snapshot, Transport } from "./types";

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
};

async function readNativeAmount(
  network: NetworkConfig,
  address: string,
  transport: Transport,
): Promise<bigint> {
  const response = (await transport(network.rpcUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "eth_getBalance",
      params: [address, "latest"],
    }),
  })) as { result?: string };

  if (typeof response.result !== "string") {
    throw new Error(`Узел ${network.id} не вернул количество нативной монеты`);
  }
  return BigInt(response.result);
}

/**
 * Дозаполняет кэш цен одним обращением на все недостающие Активы.
 * Отсутствие цены не запоминается: иначе неудача источника цен замерла бы
 * в кэше на минуту и следующее обновление её бы не переспросило.
 */
async function fillPriceCache(
  coingeckoIds: string[],
  transport: Transport,
  cache: PriceCache,
  nowMs: number,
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
  const at = now();

  const amounts: { network: NetworkConfig; amount: bigint }[] = [];
  for (const network of config.networks) {
    amounts.push({ network, amount: await readNativeAmount(network, config.evmAddress, transport) });
  }

  await fillPriceCache(
    amounts.map(({ network }) => network.nativeAsset.coingeckoId),
    transport,
    priceCache,
    at.getTime(),
  );

  const holdings: Holding[] = amounts.map(({ network, amount }) => {
    const priceUsd = priceCache.get(network.nativeAsset.coingeckoId)?.priceUsd;
    return {
      sourceId: network.id,
      address: config.evmAddress,
      asset: network.nativeAsset,
      amount,
      priceUsd,
      valueUsd:
        priceUsd === undefined
          ? undefined
          : toDecimalNumber(amount, network.nativeAsset.decimals) * priceUsd,
    };
  });

  const totalValueUsd = holdings.reduce((total, holding) => total + (holding.valueUsd ?? 0), 0);

  return { at, holdings, totalValueUsd };
}
