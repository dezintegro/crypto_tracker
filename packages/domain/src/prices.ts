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

/**
 * Отказ источника цен: он не ответил вовсе — сбой, лимит, таймаут.
 * Это НЕ то же самое, что «ответил и такого Актива не знает»: первое означает,
 * что сумма занижена на неизвестную величину, и Снимок непригоден; второе —
 * что Актив честно виден без стоимости, и Снимок остаётся полным
 * (CONTEXT.md, «Полнота»).
 */
export type PriceSourceFailure = { what: string; reason: string };

/** Цена, которую нужно спрашивать у источника цен. */
type FetchedPriceRef = Extract<PriceRef, { kind: "coin" | "contract" }>;

/**
 * Ключ кэша не зависит от регистра записи контракта: один и тот же Актив,
 * записанный в конфигурации по-разному, не должен спрашиваться дважды.
 * Регистр — свойство записи, а не Актива: у EVM-адреса он контрольная сумма,
 * у base58 Tron — часть самой записи.
 */
export function priceKey(ref: FetchedPriceRef): string {
  return ref.kind === "coin"
    ? `coin:${ref.id}`
    : `contract:${ref.platform}:${ref.contract.toLowerCase()}`;
}

/**
 * Цена Актива на момент сборки Снимка. Срок проверяется ЗДЕСЬ, а не только
 * при дозаполнении кэша: кэш живёт всю сессию браузера, и если срок вышел,
 * а источник цен не ответил, старое число обязано перестать использоваться.
 *
 * Иначе получается худший из возможных ответов: при обвале Портфель замирает
 * на вчерашних ценах, Полнота чиста, и заниженная сумма выглядит полной.
 * Просроченная цена — это отсутствие цены, и Актив уходит в unpricedAssets.
 */
export function priceOf(cache: PriceCache, ref: PriceRef, nowMs: number): number | undefined {
  // Цена, известная без запроса, мимо кэша: спрашивать нечего и устаревать нечему.
  if (ref.kind === "fixed") {
    return ref.priceUsd;
  }
  // Неизвестная цена так и остаётся неизвестной: Актив уйдёт в unpricedAssets.
  if (ref.kind === "unknown") {
    return undefined;
  }
  const cached = cache.get(priceKey(ref));
  if (cached === undefined || nowMs - cached.fetchedAtMs >= PRICE_TTL_MS) {
    return undefined;
  }
  return cached.priceUsd;
}

/**
 * Годится ли ответ источника цен на роль цены. Ноль не годится: оценить
 * средства в ноль хуже, чем честно оставить их без стоимости — ноль вычел бы
 * Актив из суммы, не оставив следа в Полноте. То же с null, который JSON
 * отдаёт там, где тип обещает число: каст его не ловит, умножение на него
 * даёт ноль, а Стабильный актив вдобавок закричал бы об отвязке на сто
 * процентов. Та же проверка стоит на пути Lighter и по той же причине.
 */
function isUsablePrice(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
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
): Promise<PriceSourceFailure[]> {
  const failures: PriceSourceFailure[] = [];
  const missing = new Map<string, FetchedPriceRef>();
  for (const ref of refs) {
    // Цена, известная без запроса, и цена, которую спрашивать негде,
    // в запрос не попадают вовсе.
    if (ref.kind === "fixed" || ref.kind === "unknown") {
      continue;
    }
    const key = priceKey(ref);
    const cached = cache.get(key);
    if (cached === undefined || nowMs - cached.fetchedAtMs >= PRICE_TTL_MS) {
      missing.set(key, ref);
    }
  }
  if (missing.size === 0) {
    return failures;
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
        if (isUsablePrice(priceUsd)) {
          cache.set(priceKey({ kind: "coin", id }), { priceUsd, fetchedAtMs: nowMs });
        }
      }
    } catch (cause) {
      // Отказ запоминается, а не проглатывается: без него «сумма занижена
      // из-за сбоя» неотличима от «источник цен такого Актива не знает»,
      // а решается по этому различию — годится Снимок в историю или нет.
      failures.push({
        what: `цены монет (${coinIds.length})`,
        reason: cause instanceof Error ? cause.message : String(cause),
      });
    }
  }

  for (const [platform, contracts] of contractsByPlatform) {
    try {
      const response = (await fetchPrices(
        `https://api.coingecko.com/api/v3/simple/token_price/${platform}?contract_addresses=${contracts.join(",")}&vs_currencies=usd`,
      )) as Record<string, { usd?: number } | undefined>;
      // Ключ ответа приходит в регистре CoinGecko, а не в нашем: на EVM это
      // нижний регистр, а на Tron — исходный смешанный, даже если спросить
      // ловеркейсом. Прямое обращение по contract.toLowerCase() промахнулось бы,
      // цена молча не попала бы в кэш, и Актив уехал бы в unpricedAssets.
      const byContract = new Map(
        Object.entries(response).map(([key, value]) => [key.toLowerCase(), value]),
      );
      for (const contract of contracts) {
        const priceUsd = byContract.get(contract.toLowerCase())?.usd;
        if (isUsablePrice(priceUsd)) {
          cache.set(priceKey({ kind: "contract", platform, contract }), {
            priceUsd,
            fetchedAtMs: nowMs,
          });
        }
      }
    } catch (cause) {
      failures.push({
        what: `цены токенов ${platform} (${contracts.length})`,
        reason: cause instanceof Error ? cause.message : String(cause),
      });
    }
  }

  return failures;
}
