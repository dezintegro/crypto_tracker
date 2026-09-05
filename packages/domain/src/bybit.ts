import { toMinorUnitsFromText } from "./decimal";
import type { Asset, PriceRef, ReadContext, Reading, Source } from "./types";

/**
 * Bybit — Источник вида «биржа»: читается по ключу, Адреса у него нет вовсе.
 *
 * Значения берутся ОДНИМ запросом `asset-overview`, потому что другого пути
 * к деньгам в торговом боте не существует: эндпоинта «список моих ботов»
 * в V5 нет, а `detail` требует идентификатор бота, который взять неоткуда.
 * Заодно этот же ответ приносит все прочие счета — переводы, Earn, Launchpool,
 * TradFi, — то есть ровно то, что владелец видит в приложении биржи
 * (ADR-0010).
 */

/**
 * Известное приближение: `asset-overview` ОКРУГЛЯЕТ количества. Проверено
 * живым аккаунтом — по USDT четыре знака против восьми у `wallet-balance`,
 * по NIGHT шесть против восьми, а остаток из семи знаков приезжает нулём.
 * Точное целое количество (ADR-0003) для Bybit поэтому недостижимо в принципе:
 * источник сам неточен. Гарантия здесь ровно одна — система не добавляет
 * своей погрешности к чужой.
 */
const DEFAULT_HOST = "https://api.bybit.com";
const RECV_WINDOW = "5000";

/**
 * Рабочий масштаб количеств Bybit. Биржа отдаёт готовую десятичную строку,
 * и число знаков у неё своё на каждую монету; восемнадцати хватает любой
 * с запасом, а `decimals` в базу не уезжают (ADR-0003), так что этот масштаб
 * не заявление о монете, а внутренняя точность расчёта.
 */
const WORKING_DECIMALS = 18;

/**
 * Типы счетов, содержимое которых считается Холдингами, и их подписи
 * для глаз. Список закрытый намеренно: `equity` у разных счетов означает
 * разное — у займов это долг, у Alpha бывают доллары вместо монет, —
 * и посчитать незнакомый счёт наравне с остальными значило бы сложить
 * несравнимое. Незнакомый счёт с ненулёвым содержимым бракует Снимок,
 * а не пропадает молча.
 */
const COUNTED_ACCOUNTS: Record<string, string> = {
  UnifiedTradingAccount: "торговый",
  FundingAccount: "переводы",
  Earn: "Earn",
  TradingBot: "бот",
  Launchpool: "Launchpool",
  TradFi: "TradFi",
  CopyTrading: "копитрейдинг",
  MarginStakedSOL: "стейкинг SOL",
  Alpha: "Alpha",
};

/**
 * Базовые активы монет биржи: один USDC на Bybit — это ровно один USDC
 * при выводе, поэтому в разрезе по Активу он встаёт в одну строку
 * с он-чейновым (ADR-0007). Что биржа может встать — свойство расписки,
 * а не её номинала.
 */
const BASE_ASSETS: Record<string, string> = {
  USDT: "USDT",
  USDC: "USDC",
  BTC: "BTC",
  ETH: "ETH",
  SOL: "SOL",
};

/**
 * Идентификаторы цены. Объявляются поимённо и никогда не выводятся
 * из symbol: символы не уникальны, и совпадение по ним показало бы чужую
 * цену при полном Снимке. Монета без записи остаётся без цены — Полноту
 * это не ломает, и видна она отдельной строкой (тикет 06 научится
 * спрашивать её котировку у самой биржи).
 */
const COIN_IDS: Record<string, string> = {
  BTC: "bitcoin",
  ETH: "ethereum",
  SOL: "solana",
  USDT: "tether",
  USDC: "usd-coin",
};

export type BybitCredentials = {
  apiKey: string;
  apiSecret: string;
  /** Равноправное зеркало — `https://api.bytick.com`. */
  host?: string;
};

/** Части подписываемой строки, ровно те, что уйдут в заголовки и в URL. */
export type BybitSignInput = {
  timestamp: string;
  apiKey: string;
  recvWindow: string;
  /**
   * Для GET — строка запроса ровно как она уйдёт в URL, без ведущего `?`;
   * для POST — тело JSON строкой. Порядок параметров в ней ОБЯЗАН совпадать
   * с порядком в URL, иначе биржа отвергнет подпись.
   */
  payload: string;
};

/**
 * Подписываемая строка: `timestamp + apiKey + recvWindow + payload`,
 * без разделителей. Вынесена отдельно, потому что её форму нужно уметь
 * проверить в тесте независимо от секрета — именно её сверяет биржа.
 */
export function bybitSignString(input: BybitSignInput): string {
  return `${input.timestamp}${input.apiKey}${input.recvWindow}${input.payload}`;
}

/**
 * HMAC-SHA256 подписываемой строки, hex в НИЖНЕМ регистре.
 *
 * Считается через WebCrypto, а не через `node:crypto`: домен один на фронт
 * и на сервер, и импорт узлового модуля сломал бы сборку браузера. WebCrypto
 * есть в обоих окружениях и даёт тот же результат.
 */
export async function bybitSignature(secret: string, input: BybitSignInput): Promise<string> {
  const encoder = new TextEncoder();
  const key = await globalThis.crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signed = await globalThis.crypto.subtle.sign("HMAC", key, encoder.encode(bybitSignString(input)));
  return [...new Uint8Array(signed)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

/**
 * Ошибка, которую Bybit доносит телом при HTTP 200: `retCode` != 0. Текст
 * биржи объясняет причину лучше, чем «что-то пошло не так»: расхождение
 * часов, отозванный ключ и отказ в правах приезжают именно так.
 */
export class BybitError extends Error {
  constructor(
    readonly retCode: number,
    readonly retMsg: string,
  ) {
    super(`Bybit ответил ошибкой ${retCode}: ${retMsg}`);
    this.name = "BybitError";
  }
}

/**
 * Подписанный GET. `params` задаёт порядок раз и навсегда: одна и та же
 * строка идёт и в подпись, и в URL, поэтому разойтись им негде.
 */
export async function bybitSignedGet(
  path: string,
  params: ReadonlyArray<[string, string]>,
  credentials: BybitCredentials,
  context: ReadContext,
): Promise<unknown> {
  const queryString = params.map(([key, value]) => `${key}=${value}`).join("&");
  const timestamp = Date.now().toString();
  const signature = await bybitSignature(credentials.apiSecret, {
    timestamp,
    apiKey: credentials.apiKey,
    recvWindow: RECV_WINDOW,
    payload: queryString,
  });

  const host = credentials.host ?? DEFAULT_HOST;
  const url = queryString === "" ? `${host}${path}` : `${host}${path}?${queryString}`;
  const response = await context.transport(url, {
    method: "GET",
    headers: {
      "X-BAPI-API-KEY": credentials.apiKey,
      "X-BAPI-TIMESTAMP": timestamp,
      "X-BAPI-SIGN": signature,
      "X-BAPI-RECV-WINDOW": RECV_WINDOW,
    },
    signal: context.signal,
  });
  return unwrap(response);
}

function unwrap(response: unknown): unknown {
  if (typeof response !== "object" || response === null) {
    throw new Error("Bybit вернул не объект");
  }
  const envelope = response as { retCode?: unknown; retMsg?: unknown; result?: unknown };
  const retCode = typeof envelope.retCode === "number" ? envelope.retCode : Number.NaN;
  if (retCode !== 0) {
    const retMsg = typeof envelope.retMsg === "string" ? envelope.retMsg : "без текста";
    throw new BybitError(Number.isNaN(retCode) ? -1 : retCode, retMsg);
  }
  return envelope.result;
}

/** Строка обзора счетов: монета и её количество. */
type CoinRow = { coin?: unknown; equity?: unknown; extMap?: unknown };

type AccountRow = { accountType?: unknown; coinDetail?: unknown; categories?: unknown };

type CategoryRow = { category?: unknown; coinDetail?: unknown };

/** Ноль в любой десятичной записи: «0», «», «0.00000000». */
function isZeroText(text: string): boolean {
  return /^-?0*(\.0*)?$/.test(text.trim());
}

function readEquity(row: CoinRow, where: string): { coin: string; equity: string } | undefined {
  const coin = row.coin;
  if (typeof coin !== "string" || coin === "") {
    throw new Error(`Bybit отдал строку без названия монеты в счёте ${where}`);
  }

  const equity = row.equity;
  if (typeof equity !== "string") {
    throw new Error(`Bybit отдал ${coin} в счёте ${where} без количества`);
  }

  // Поле equity обычно означает КОЛИЧЕСТВО монеты, но не всегда: у Alpha
  // с категорией farm приезжают доллары, и это помечено в extMap. Прочитать
  // доллары как монеты значило бы превратить сто долларов в сто монет,
  // поэтому такая строка бракует Снимок, а не толкуется наугад.
  const unit = readEquityUnit(row.extMap);
  if (unit !== undefined && unit !== coin) {
    throw new Error(
      `Bybit отдал ${coin} в счёте ${where} в единицах ${unit}, а не в самой монете: ` +
        `система не умеет это считать`,
    );
  }

  // Ноль проверяется ПЕРВЫМ, и знак у него значения не имеет: «-0» приезжает
  // обычным артефактом округления, и объявить его заёмом значило бы забраковать
  // Снимок целиком из-за пустой строки счёта.
  if (isZeroText(equity)) return undefined;

  // Отрицательное количество означает заём: Портфель посчитан неверно,
  // и правильный ответ — сказать об этом, а не пропустить строку молча.
  if (equity.trim().startsWith("-")) {
    throw new Error(
      `На Bybit отрицательный остаток ${coin} в счёте ${where}: это заём, ` +
        `а считать заёмные средства система не умеет`,
    );
  }

  return { coin, equity };
}

function readEquityUnit(extMap: unknown): string | undefined {
  if (typeof extMap !== "object" || extMap === null) return undefined;
  const unit = (extMap as { equityUnit?: unknown }).equityUnit;
  return typeof unit === "string" && unit !== "" ? unit : undefined;
}

/**
 * Монета биржи как Актив. Справочник обогащает, но не пропускает: монета
 * без записи получает тот же ключ и остаётся Активом, а не выпадает.
 *
 * Цена берётся у CoinGecko, если идентификатор объявлен, и у самой биржи,
 * если нет. Второе — не запасной путь, а основной: на живом аккаунте почти
 * ни одной монеты в справочнике нет, и без котировок площадки биржа приехала
 * бы в Снимок практически целиком без стоимости (ADR-0012).
 */
function bybitAsset(coin: string, stableSymbols: string[], venuePrices: Map<string, number>): Asset {
  const base = BASE_ASSETS[coin];
  const coinId = COIN_IDS[coin];
  const venuePrice = venuePrices.get(coin);

  let price: PriceRef = { kind: "unknown" };
  if (coinId !== undefined) {
    price = { kind: "coin", id: coinId };
  } else if (venuePrice !== undefined) {
    price = { kind: "fixed", priceUsd: venuePrice, venue: "Bybit" };
  }

  return {
    // Ключ выводится механически и не меняется, когда монету впишут
    // в справочник: он и внешний ключ всей истории тоже.
    key: `bybit:${coin}`,
    symbol: coin,
    decimals: WORKING_DECIMALS,
    stable: stableSymbols.includes(coin),
    ...(base === undefined ? {} : { base }),
    price,
  };
}

/**
 * Котировки спота Bybit к USDT. Берутся ОДНИМ запросом на весь рынок,
 * а не по монете: незнакомых монет на живом аккаунте два десятка, и запрос
 * на каждую упёрся бы в лимиты ради того же самого ответа.
 *
 * Приближение названо вслух: пара котируется к USDT, а не к доллару. Разница
 * обычно в сотых долях процента, но в отвязку USDT она станет настоящей.
 *
 * Эндпоинт публичный, подписи не требует.
 */
async function bybitSpotPrices(
  credentials: BybitCredentials,
  context: ReadContext,
): Promise<Map<string, number>> {
  const host = credentials.host ?? DEFAULT_HOST;
  const response = await context.transport(`${host}/v5/market/tickers?category=spot`, {
    method: "GET",
    signal: context.signal,
  });

  const list = (unwrap(response) as { list?: unknown }).list;
  const prices = new Map<string, number>();
  if (!Array.isArray(list)) return prices;

  for (const raw of list) {
    const row = raw as { symbol?: unknown; lastPrice?: unknown };
    if (typeof row.symbol !== "string" || typeof row.lastPrice !== "string") continue;
    if (!row.symbol.endsWith("USDT")) continue;

    const coin = row.symbol.slice(0, -"USDT".length);
    const priceUsd = Number(row.lastPrice);
    // Ноль и нечитаемое не годятся: оценить средства в ноль хуже, чем честно
    // оставить их без стоимости — ноль вычел бы Актив из суммы бесследно.
    if (coin !== "" && Number.isFinite(priceUsd) && priceUsd > 0) {
      prices.set(coin, priceUsd);
    }
  }
  return prices;
}

/**
 * Растяжка на открытые позиции и заём. `equity` торгового счёта включает
 * нереализованный PnL и заёмные средства, и вычесть их системе нечем.
 * Пока их нет — считать equity верно (ADR-0010); как только появятся,
 * Снимок бракуется с названной причиной, а не тихо завышается.
 *
 * Значения при этом НЕ сверяются: `asset-overview` округляет количества
 * (по USDT четыре знака против восьми у `wallet-balance`), и сверка
 * срабатывала бы всегда.
 */
async function assertNoOpenPositions(
  credentials: BybitCredentials,
  context: ReadContext,
): Promise<void> {
  const result = await bybitSignedGet(
    "/v5/account/wallet-balance",
    [["accountType", "UNIFIED"]],
    credentials,
    context,
  );

  const accounts = (result as { list?: unknown }).list;
  if (!Array.isArray(accounts)) {
    throw new Error("Bybit не отдал состав торгового счёта");
  }

  for (const account of accounts) {
    const coins = (account as { coin?: unknown }).coin;
    if (!Array.isArray(coins)) continue;
    for (const row of coins) {
      const coin = (row as { coin?: unknown }).coin;
      const name = typeof coin === "string" ? coin : "монеты";
      assertZero(row, "unrealisedPnl", name, "открыта позиция с нереализованным PnL");
      assertZero(row, "spotBorrow", name, "взяты заёмные средства");
    }
  }
}

/**
 * Растяжка не сработала бы молча, поэтому проверка обязана падать в сторону
 * отказа, а не пропуска. Поля нет вовсе — проверять нечего: у счёта его может
 * не быть. Но значение, которое есть и которое непонятно, — это не ноль:
 * пропустив его, Снимок оказался бы завышен на нереализованный PnL при
 * ЧИСТОЙ Полноте, то есть соврал бы, ничем этого не выдав.
 */
function assertZero(row: unknown, field: string, coin: string, what: string): void {
  const value = (row as Record<string, unknown>)[field];
  if (value === undefined || value === null) return;
  if (typeof value === "string" && isZeroText(value)) return;
  // Число Bybit присылать не обязан, но если пришлёт — ноль остаётся нулём.
  if (typeof value === "number" && value === 0) return;
  throw new Error(
    `На Bybit по ${coin} ${what} (${field}=${JSON.stringify(value)}): система не умеет ` +
      `вычесть это из остатка, и Снимок с таким счётом был бы завышен`,
  );
}

/**
 * Средства владельца на Bybit. Один Источник, а не четыре: способ чтения
 * у всех счетов один — ключ, — а частично посчитанная биржа дала бы просадку,
 * происхождение которой не восстановить. Поэтому не ответил любой из двух
 * запросов — недоступен весь Источник.
 */
export function bybitKeySource(credentials: BybitCredentials, stableSymbols: string[]): Source {
  return {
    id: "bybit",
    title: "Bybit",
    kind: "exchange",
    // Адреса у биржи нет, поэтому у Reading остаётся незаполненным address.
    read: async (context): Promise<Reading[]> => {
      await assertNoOpenPositions(credentials, context);

      const result = await bybitSignedGet("/v5/asset/asset-overview", [], credentials, context);
      const accounts = (result as { list?: unknown }).list;
      if (!Array.isArray(accounts)) {
        throw new Error("Bybit не отдал обзор счетов");
      }

      const readings: Reading[] = [];
      // Котировки спрашиваются лениво и однажды: если все монеты объявлены
      // в справочнике, лишний запрос не нужен вовсе.
      let venuePrices: Map<string, number> | undefined;
      const pricesFor = async (coin: string): Promise<Map<string, number>> => {
        if (COIN_IDS[coin] !== undefined) return new Map();
        if (venuePrices === undefined) {
          try {
            venuePrices = await bybitSpotPrices(credentials, context);
          } catch {
            // Отказ котировок — не отказ Источника: остатки прочитаны,
            // а Актив без цены честно виден в unpricedAssets.
            venuePrices = new Map();
          }
        }
        return venuePrices;
      };

      for (const raw of accounts) {
        const account = raw as AccountRow;
        const type = account.accountType;
        if (typeof type !== "string") {
          throw new Error("Bybit отдал счёт без названия типа");
        }

        for (const { row, category } of accountRows(account)) {
          const value = readEquity(row, category === undefined ? type : `${type} · ${category}`);
          if (value === undefined) continue;

          // Незнакомый тип счёта роняет Снимок только если в нём что-то есть:
          // пустой счёт, которого мы не считаем, ничего не занижает.
          const title = COUNTED_ACCOUNTS[type];
          if (title === undefined) {
            throw new Error(
              `На Bybit есть средства в счёте ${type}, который система не считает ` +
                `(${value.coin}): сумма Портфеля без них была бы занижена молча`,
            );
          }

          readings.push({
            asset: bybitAsset(value.coin, stableSymbols, await pricesFor(value.coin)),
            amount: toMinorUnitsFromText(value.equity, WORKING_DECIMALS),
            account: category === undefined ? title : `${title} · ${category}`,
          });
        }
      }

      return readings;
    },
  };
}

/**
 * Строки счёта: они лежат либо прямо в `coinDetail`, либо разложены
 * по категориям — у бота это вид бота, у Earn вид вклада. Категория едет
 * подписью счёта: без неё две строки одной монеты из разных категорий
 * в раскрытии неотличимы.
 */
function* accountRows(account: AccountRow): Generator<{ row: CoinRow; category?: string }> {
  const direct = account.coinDetail;
  if (Array.isArray(direct)) {
    for (const row of direct) yield { row: row as CoinRow };
  }

  const categories = account.categories;
  if (Array.isArray(categories)) {
    for (const raw of categories) {
      const category = raw as CategoryRow;
      const name = typeof category.category === "string" ? category.category : undefined;
      const rows = category.coinDetail;
      if (!Array.isArray(rows)) continue;
      for (const row of rows) {
        yield name === undefined ? { row: row as CoinRow } : { row: row as CoinRow, category: name };
      }
    }
  }
}
