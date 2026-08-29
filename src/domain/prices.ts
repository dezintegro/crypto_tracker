import type { PriceRef } from "./types";

/** Как выполнить один запрос цен: обёртка позволяет повторять попытки. */
export type PriceFetch = (url: string) => Promise<unknown>;

/** Цена Актива живёт минуту: обновление экрана не должно бить в источник цен заново. */
const PRICE_TTL_MS = 60_000;

type CachedPrice = { priceUsd: number; fetchedAtMs: number };

/** Кэш цен переживает отдельную сборку Снимка, поэтому создаётся снаружи. */
export type PriceCache = Map<string, CachedPrice>;

export function createPriceCache(): PriceCache {
  return new Map();
}

/** CoinGecko отвечает адресами в нижнем регистре — ключ должен совпадать. */
export function priceKey(ref: PriceRef): string {
  return ref.kind === "coin"
    ? `coin:${ref.id}`
    : `contract:${ref.platform}:${ref.contract.toLowerCase()}`;
}

export function priceOf(cache: PriceCache, ref: PriceRef): number | undefined {
  return cache.get(priceKey(ref))?.priceUsd;
}

/**
 * Дозаполняет кэш батчем: один запрос на все нативные монеты и по одному
 * на каждую Сеть со списком адресов контрактов.
 *
 * Отсутствие цены не запоминается: иначе неудача источника цен замерла бы
 * в кэше на минуту и следующее обновление её бы не переспросило.
 */
export async function fillPriceCache(
  refs: PriceRef[],
  fetchPrices: PriceFetch,
  cache: PriceCache,
  nowMs: number,
): Promise<void> {
  const missing = new Map<string, PriceRef>();
  for (const ref of refs) {
    const key = priceKey(ref);
    const cached = cache.get(key);
    if (cached === undefined || nowMs - cached.fetchedAtMs >= PRICE_TTL_MS) {
      missing.set(key, ref);
    }
  }
  if (missing.size === 0) {
    return;
  }

  const coinIds: string[] = [];
  const contractsByPlatform = new Map<string, string[]>();
  for (const ref of missing.values()) {
    if (ref.kind === "coin") {
      coinIds.push(ref.id);
    } else {
      const list = contractsByPlatform.get(ref.platform) ?? [];
      list.push(ref.contract);
      contractsByPlatform.set(ref.platform, list);
    }
  }

  // Запросы идут по одному и независимо: отказ по одной Сети не должен
  // лишать цен остальные, а параллельный залп упирается в лимиты CoinGecko.
  if (coinIds.length > 0) {
    try {
      const response = (await fetchPrices(
        `https://api.coingecko.com/api/v3/simple/price?ids=${coinIds.join(",")}&vs_currencies=usd`,
      )) as Record<string, { usd?: number } | undefined>;
      for (const id of coinIds) {
        const priceUsd = response[id]?.usd;
        if (priceUsd !== undefined) {
          cache.set(priceKey({ kind: "coin", id }), { priceUsd, fetchedAtMs: nowMs });
        }
      }
    } catch {
      // Отсутствие цены видно по Снимку: Актив попадёт в unpricedAssets.
    }
  }

  for (const [platform, contracts] of contractsByPlatform) {
    try {
      const response = (await fetchPrices(
        `https://api.coingecko.com/api/v3/simple/token_price/${platform}?contract_addresses=${contracts.join(",")}&vs_currencies=usd`,
      )) as Record<string, { usd?: number } | undefined>;
      for (const contract of contracts) {
        const priceUsd = response[contract.toLowerCase()]?.usd;
        if (priceUsd !== undefined) {
          cache.set(priceKey({ kind: "contract", platform, contract }), {
            priceUsd,
            fetchedAtMs: nowMs,
          });
        }
      }
    } catch {
      // То же: молчаливого занижения не происходит, Активы уйдут в unpricedAssets.
    }
  }
}
