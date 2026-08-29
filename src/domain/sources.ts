import { decodeFunctionResult, encodeFunctionData, parseAbi } from "viem";
import { toMinorUnits, toMinorUnitsFromText } from "./decimal";
import type {
  Asset,
  Config,
  NetworkConfig,
  PriceRef,
  ReadContext,
  Reading,
  Source,
  TokenAsset,
} from "./types";
import { isTransportError } from "./types";

/** Канонический адрес Multicall3 — подтверждён во всех шести Сетях. */
const MULTICALL3 = "0xcA11bde05977b3631167028862bE2a173976CA11";

const erc20Abi = parseAbi(["function balanceOf(address owner) view returns (uint256)"]);

const multicall3Abi = parseAbi([
  "struct Call3 { address target; bool allowFailure; bytes callData; }",
  "struct Result { bool success; bytes returnData; }",
  "function aggregate3(Call3[] calls) payable returns (Result[] returnData)",
]);

async function rpc(
  network: NetworkConfig,
  method: string,
  params: unknown[],
  context: ReadContext,
): Promise<string> {
  const response = (await context.transport(network.rpcUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    signal: context.signal,
  })) as { result?: string; error?: { message?: string } };

  if (typeof response.result !== "string") {
    throw new Error(
      `Узел ${network.id} не ответил на ${method}: ${response.error?.message ?? "нет поля result"}`,
    );
  }
  return response.result;
}

/**
 * Балансы всех токенов Сети читаются одним мультиколлом: чтение попадает
 * в один блок, поэтому перевод между Сетями не может задвоиться в сумме.
 * Нативная монета читается отдельным eth_getBalance.
 */
async function readTokenAmounts(
  network: NetworkConfig,
  tokens: TokenAsset[],
  address: string,
  context: ReadContext,
): Promise<bigint[]> {
  const callData = encodeFunctionData({
    abi: erc20Abi,
    functionName: "balanceOf",
    args: [address as `0x${string}`],
  });

  const data = encodeFunctionData({
    abi: multicall3Abi,
    functionName: "aggregate3",
    args: [
      tokens.map((token) => ({
        target: token.contract as `0x${string}`,
        allowFailure: true,
        callData,
      })),
    ],
  });

  const raw = await rpc(network, "eth_call", [{ to: MULTICALL3, data }, "latest"], context);

  const results = decodeFunctionResult({
    abi: multicall3Abi,
    functionName: "aggregate3",
    data: raw as `0x${string}`,
  });

  return results.map((result, index) => {
    if (!result.success) {
      // Источник ответил, но Актив не прочитан. Молча считать это нулём нельзя:
      // сумма занизилась бы, а Снимок остался бы формально полным.
      throw new Error(`Не удалось прочитать ${tokens[index]!.symbol} в Сети ${network.id}`);
    }
    return decodeFunctionResult({
      abi: erc20Abi,
      functionName: "balanceOf",
      data: result.returnData,
    });
  });
}

function evmSource(network: NetworkConfig, address: string): Source {
  return {
    id: network.id,
    title: network.title,
    kind: "onchain",
    read: async (context): Promise<Reading[]> => {
      const readings: Reading[] = [];

      const nativeAmount = BigInt(await rpc(network, "eth_getBalance", [address, "latest"], context));
      readings.push({ asset: network.nativeAsset, amount: nativeAmount, address });

      if (network.tokens.length > 0) {
        const amounts = await readTokenAmounts(network, network.tokens, address, context);
        network.tokens.forEach((token, index) => {
          readings.push({ asset: token, amount: amounts[index]!, address });
        });
      }

      // Актив с нулевым остатком в Снимок не попадает.
      return readings.filter((reading) => reading.amount > 0n);
    },
  };
}

/**
 * Нативная монета Bitcoin. Токенов в этой Сети нет, поэтому список Активов
 * к её Источнику не применяется: Актив здесь ровно один.
 */
const bitcoin: Asset = {
  key: "coin:bitcoin",
  symbol: "BTC",
  decimals: 8,
  stable: false,
  price: { kind: "coin", id: "bitcoin" },
};

/** Суммы полученного и потраченного, как их отдаёт blockstream. */
type TxoStats = { funded_txo_sum?: unknown; spent_txo_sum?: unknown };

/**
 * Суммы приходят числами JSON и меряются в сатоши: весь выпуск Bitcoin —
 * это 2.1e15 сатоши, что лежит внутри точного диапазона IEEE-754, поэтому
 * разбор JSON их не искажает, а BigInt переводит целое без потерь (ADR-0003).
 * Отсутствующее или нецелое значение отсекается здесь: молча счесть его нулём
 * нельзя — сумма занизилась бы, а Снимок остался бы формально полным.
 */
function satoshi(stats: TxoStats | undefined, field: "funded_txo_sum" | "spent_txo_sum"): bigint {
  const value = stats?.[field];
  if (typeof value !== "number" || !Number.isSafeInteger(value)) {
    throw new Error(`Blockstream не отдал ${field}: ответ не похож на состояние Адреса`);
  }
  return BigInt(value);
}

/**
 * Остаток Адреса — разница полученного и потраченного: отдельного поля
 * с балансом узел не отдаёт. Неподтверждённые поступления (mempool) входят
 * в остаток: деньги уже пришли, и владелец их видит.
 *
 * Отслеживается ровно один Адрес — деривация из xpub и обход производных
 * адресов в объём не входят.
 *
 * Опечатка в Адресе даёт HTTP 400 и приходит сюда исключением, отчего
 * Источник попадает в число не ответивших. Выбор осознанный: прочитать Адрес
 * не удалось, и единственная честная альтернатива — выдать нечитаемый Адрес
 * за пустой, молча занизив сумму. Полнота говорит ровно то, что есть: этого
 * Источника в сумме нет, а причина видна в reason.
 */
function bitcoinSource(address: string): Source {
  return {
    id: "bitcoin",
    title: "Bitcoin",
    kind: "onchain",
    read: async (context): Promise<Reading[]> => {
      const stats = (await context.transport(
        `https://blockstream.info/api/address/${encodeURIComponent(address)}`,
        { signal: context.signal },
      )) as { chain_stats?: TxoStats; mempool_stats?: TxoStats };

      const amount =
        satoshi(stats.chain_stats, "funded_txo_sum") -
        satoshi(stats.chain_stats, "spent_txo_sum") +
        satoshi(stats.mempool_stats, "funded_txo_sum") -
        satoshi(stats.mempool_stats, "spent_txo_sum");

      // Разница неотрицательна по построению; отрицательная означала бы, что
      // ответ не о том, о чём мы спросили. Холдинг с минусом не показываем.
      if (amount < 0n) {
        throw new Error(`Blockstream отдал отрицательный остаток по Адресу ${address}`);
      }

      // Пустой Адрес — успех с нулём Холдингов, а не недоступный Источник.
      return amount > 0n ? [{ asset: bitcoin, amount, address }] : [];
    },
  };
}

/**
 * Сумма, вписанная руками, выражена сразу в Базовой валюте: минимальная
 * единица — цент, цена известна без запроса и равна единице. Ключ агрегации
 * общий на весь доллар — два ручных остатка в Снимке сложатся, а не разъедутся.
 */
const usdHolding: Asset = {
  key: "usd",
  symbol: "USD",
  decimals: 2,
  stable: true,
  price: { kind: "fixed", priceUsd: 1 },
};

/**
 * Bybit читается ручным вводом: приватные эндпоинты требуют HMAC-подписи
 * секретом, а подпись в браузере означает секрет в браузере (ADR-0001).
 * Поэтому Источник не обращается к transport ни разу — он только переносит
 * вписанное владельцем значение в Снимок. Ключи Bybit нигде не хранятся.
 */
function bybitSource(holdingUsd: number): Source {
  return {
    id: "bybit",
    title: "Bybit",
    kind: "exchange",
    // Адреса у биржи нет, поэтому у Reading остаётся незаполненным address.
    read: async (): Promise<Reading[]> => {
      if (holdingUsd < 0) {
        throw new Error(`Остаток на Bybit не может быть отрицательным: ${holdingUsd}`);
      }
      // Дробнее цента Базовая валюта не бывает: лишние знаки округляются здесь.
      const amount = toMinorUnits(holdingUsd, usdHolding.decimals);

      // Нулевой остаток — успех с нулём Холдингов, а не недоступный Источник.
      return amount > 0n ? [{ asset: usdHolding, amount }] : [];
    },
  };
}

/**
 * Активы, объявленные привязанными к доллару. В Сетях эту привязку объявляет
 * конфигурация, но состав спота перп-декса заранее не известен: он приходит
 * ответом, а не списком, поэтому объявление живёт здесь. Это по-прежнему
 * заявленное назначение, а не наблюдаемое свойство цены.
 */
/**
 * Стабильность — заявленное назначение, задаваемое владельцем в конфигурации
 * (CONTEXT.md, «Стабильный актив»), а не догадка по symbol. Символы не уникальны:
 * в этом же файле мы отказались угадывать по ним идентификатор цены.
 */
/**
 * Нулевой остаток не должен требовать описания Актива: записи про деньги,
 * которых нет, встречаются при рассинхроне списков, и ронять из-за них
 * весь Источник значит потерять реальные Холдинги владельца.
 */
function isZeroText(value: unknown): boolean {
  return typeof value !== "string" || value.trim() === "" || /^-?0*(\.0*)?$/.test(value.trim());
}

function isDeclaredStable(declared: string[], symbol: string): boolean {
  return declared.includes(symbol);
}

// ─────────── Hyperliquid ───────────

const HYPERLIQUID_INFO = "https://api.hyperliquid.xyz/info";

/**
 * Идентификаторы монет CoinGecko для спотовых Активов Hyperliquid. Таблица
 * нужна потому, что symbol и идентификатор совпадают далеко не всегда,
 * а угаданный идентификатор — это молча подставленная чужая цена: у PURR
 * идентификатор purr-2, тогда как purr — другая монета, дешевле в тридцать
 * тысяч раз. Все значения проверены живыми запросами к CoinGecko.
 *
 * Актив, которого в таблице нет, попадает в Снимок с количеством и без
 * стоимости: он виден в unpricedAssets, и сумма занижена явно.
 */
const HYPERLIQUID_COIN_IDS: Record<string, string> = {
  USDC: "usd-coin",
  USDT0: "usdt0",
  USDH: "usdh-2",
  HYPE: "hyperliquid",
  PURR: "purr-2",
  UBTC: "unit-bitcoin",
  UETH: "unit-ethereum",
  USOL: "unit-solana",
};

/** Спотовый остаток, как его отдаёт Hyperliquid. */
type HyperliquidBalance = { coin?: unknown; token?: unknown; total?: unknown };

/** Описание Актива из spotMeta: связь с остатком идёт по index против token. */
type HyperliquidToken = { index?: unknown; weiDecimals?: unknown };

function hyperliquidInfo(request: Record<string, unknown>, context: ReadContext): Promise<unknown> {
  return context.transport(HYPERLIQUID_INFO, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(request),
    signal: context.signal,
  });
}

/**
 * Средства владельца на Hyperliquid по EVM-Адресу, без ключей: спотовые
 * остатки плюс equity перп-счёта. Обеспечение под позициями считается
 * Холдингом симметрично Lighter (ADR-0004); сами открытые позиции, плечо
 * и фандинг Холдингами не являются и не читаются.
 *
 * Ключ Актива несёт в себе Источник: у одного и того же USDC на Hyperliquid
 * восемь знаков, а в Сетях шесть, и складывать такие bigint напрямую нельзя.
 */
function hyperliquidSource(address: string, stableSymbols: string[]): Source {
  return {
    id: "hyperliquid",
    title: "Hyperliquid",
    kind: "perp-dex",
    read: async (context): Promise<Reading[]> => {
      const readings: Reading[] = [];

      // Equity перп-счёта: сколько владелец заберёт, закрывшись сейчас.
      // Читается симметрично марже Lighter, иначе те же деньги, переведённые
      // со спота на перп-счёт, молча исчезли бы из суммы (ADR-0004).
      const perp = (await hyperliquidInfo(
        { type: "clearinghouseState", user: address },
        context,
      )) as { marginSummary?: { accountValue?: unknown } };

      const accountValue = perp.marginSummary?.accountValue;
      if (typeof accountValue !== "string") {
        throw new Error("Hyperliquid не отдал equity перп-счёта: в ответе нет marginSummary");
      }
      const perpAmount = toMinorUnitsFromText(accountValue, usdHolding.decimals);
      if (perpAmount > 0n) {
        readings.push({ asset: usdHolding, amount: perpAmount, address });
      }

      const state = (await hyperliquidInfo(
        { type: "spotClearinghouseState", user: address },
        context,
      )) as { balances?: unknown };

      // Ответ без balances — не пустой спот, а неопознанный ответ. Счесть его
      // нулём значило бы молча занизить сумму при формально полном Снимке.
      if (!Array.isArray(state.balances)) {
        throw new Error("Hyperliquid не отдал спотовые остатки: в ответе нет balances");
      }

      // Спота нет — успех, а не недоступный Источник: equity перп-счёта
      // уже прочитано, описания спотовых Активов не нужны, запрос не делается.
      if (state.balances.length === 0) {
        return readings;
      }

      const meta = (await hyperliquidInfo({ type: "spotMeta" }, context)) as { tokens?: unknown };
      if (!Array.isArray(meta.tokens)) {
        throw new Error("Hyperliquid не отдал описания Активов: в ответе нет tokens");
      }

      // Число знаков берётся из weiDecimals, а не из szDecimals: szDecimals —
      // это шаг размера в стакане, у HYPE он равен 2 против weiDecimals 8,
      // и количество разошлось бы на шесть порядков.
      const decimalsByToken = new Map<number, number>();
      for (const token of meta.tokens as HyperliquidToken[]) {
        if (typeof token.index === "number" && typeof token.weiDecimals === "number") {
          decimalsByToken.set(token.index, token.weiDecimals);
        }
      }

      for (const balance of state.balances as HyperliquidBalance[]) {
        const { coin, token, total } = balance;
        if (typeof coin !== "string" || typeof token !== "number" || typeof total !== "string") {
          throw new Error("Hyperliquid отдал спотовый остаток без coin, token или total");
        }

        // Нулевой остаток в Снимок всё равно не попадёт — описание не нужно.
        if (isZeroText(total)) {
          continue;
        }

        const decimals = decimalsByToken.get(token);
        // Без числа знаков количество не привести. Подставить привычные
        // восемнадцать или пропустить Актив — оба варианта тихо искажают сумму.
        if (decimals === undefined) {
          throw new Error(`Hyperliquid не отдал weiDecimals Актива ${coin}`);
        }

        const coinId = HYPERLIQUID_COIN_IDS[coin];
        readings.push({
          asset: {
            key: `hyperliquid:${coin}`,
            symbol: coin,
            decimals,
            stable: isDeclaredStable(stableSymbols, coin),
            price: coinId === undefined ? { kind: "unknown" } : { kind: "coin", id: coinId },
          },
          // total приходит в человеческих единицах, а не в минимальных.
          amount: toMinorUnitsFromText(total, decimals),
          address,
        });
      }

      // Актив с нулевым остатком в Снимок не попадает.
      return readings.filter((reading) => reading.amount > 0n);
    },
  };
}

// ─────────── Lighter ───────────

const LIGHTER_API = "https://mainnet.zklighter.elliot.ai/api/v1";

/** Код Lighter «аккаунта нет»: приходит со статусом 400, а не с двумястами. */
const LIGHTER_ACCOUNT_NOT_FOUND = 21100;

type LighterAsset = {
  asset_id?: unknown;
  balance?: unknown;
  locked_balance?: unknown;
  margin_balance?: unknown;
};

type LighterAccount = { assets?: unknown };

type LighterAssetDetail = {
  asset_id?: unknown;
  symbol?: unknown;
  decimals?: unknown;
  index_price?: unknown;
};

/** Описание Актива Lighter: число знаков и котировка, обе из одного ответа. */
type LighterDetail = { symbol: string; decimals: number; price: PriceRef };

function lighterErrorCode(body: unknown): unknown {
  return typeof body === "object" && body !== null ? (body as { code?: unknown }).code : undefined;
}

/**
 * Аккаунты Адреса. Берётся эндпоинт account: accountsByL1Address отвечает
 * на тот же Адрес, но без assets, а без них видно только маржу.
 *
 * undefined означает, что аккаунта на Lighter нет вовсе: этот случай Lighter
 * отдаёт статусом 400 с кодом 21100 в теле, и это успех с нулём Холдингов,
 * а не недоступный Источник — средств просто нет.
 */
async function lighterAccounts(
  address: string,
  context: ReadContext,
): Promise<LighterAccount[] | undefined> {
  let response: unknown;
  try {
    response = await context.transport(
      `${LIGHTER_API}/account?by=l1_address&value=${encodeURIComponent(address)}`,
      { signal: context.signal },
    );
  } catch (cause) {
    if (isTransportError(cause) && lighterErrorCode(cause.body) === LIGHTER_ACCOUNT_NOT_FOUND) {
      return undefined;
    }
    throw cause;
  }

  const accounts = (response as { accounts?: unknown }).accounts;
  if (!Array.isArray(accounts)) {
    throw new Error("Lighter не отдал список аккаунтов Адреса");
  }
  return accounts as LighterAccount[];
}

/** Число знаков и цена Активов Lighter: публичный эндпоинт, ключей не требует. */
async function lighterDetails(context: ReadContext): Promise<Map<number, LighterDetail>> {
  const response = (await context.transport(`${LIGHTER_API}/assetDetails`, {
    signal: context.signal,
  })) as { asset_details?: unknown };

  if (!Array.isArray(response.asset_details)) {
    throw new Error("Lighter не отдал описания Активов: в ответе нет asset_details");
  }

  const details = new Map<number, LighterDetail>();
  for (const detail of response.asset_details as LighterAssetDetail[]) {
    if (
      typeof detail.asset_id !== "number" ||
      typeof detail.symbol !== "string" ||
      typeof detail.decimals !== "number"
    ) {
      continue;
    }
    // Number здесь про цену, а не про количество: запрет ADR-0003 на плавающую
    // точку касается пути количества, а цена и так число. Нечитаемая котировка
    // оставляет Актив без стоимости, а не с выдуманной.
    const priceUsd = typeof detail.index_price === "string" ? Number(detail.index_price) : NaN;
    details.set(detail.asset_id, {
      symbol: detail.symbol,
      decimals: detail.decimals,
      // Пустая строка и "0.000000" дают Number 0, который проходит isFinite.
      // Оценить сто долларов в ноль хуже, чем честно оставить без стоимости.
      price: Number.isFinite(priceUsd) && priceUsd > 0 ? { kind: "fixed", priceUsd } : { kind: "unknown" },
    });
  }
  return details;
}

/** Строковое поле остатка. Отсутствие поля — не ноль, а неразобранный ответ. */
function lighterField(value: unknown, decimals: number, symbol: string): bigint {
  if (typeof value !== "string") {
    throw new Error(`Lighter отдал остаток Актива ${symbol} без одной из частей`);
  }
  return toMinorUnitsFromText(value, decimals);
}

/**
 * Спот Lighter по EVM-Адресу владельца, без ключей.
 *
 * Количество складывается по assets, а не по collateral, total_asset_value
 * и available_balance: те три поля показывают только маржинальную часть,
 * и на живом аккаунте честная сумма расходится с ними в разы.
 *
 * Количество Актива — свободный остаток плюс заблокированный плюс маржинальный:
 * маржа лежит на Источнике и принадлежит владельцу. Сами позиции — плечо,
 * нереализованный PnL и фандинг — не читаются и в Снимок не входят.
 */
function lighterSource(address: string, stableSymbols: string[]): Source {
  return {
    id: "lighter",
    title: "Lighter",
    kind: "perp-dex",
    read: async (context): Promise<Reading[]> => {
      const accounts = await lighterAccounts(address, context);
      // Адреса нет на Lighter — успех с нулём Холдингов. Описания Активов
      // при этом не нужны, и второй запрос не выполняется.
      if (accounts === undefined) {
        return [];
      }

      const details = await lighterDetails(context);

      // Один L1-Адрес отвечает нескольким аккаунтам: мастер плюс субаккаунты,
      // у каждого свои остатки. Взять accounts[0] значило бы занизить сумму
      // на все субаккаунты сразу.
      const amounts = new Map<number, bigint>();
      for (const account of accounts) {
        if (!Array.isArray(account.assets)) {
          throw new Error("Lighter отдал аккаунт без списка Активов");
        }
        for (const asset of account.assets as LighterAsset[]) {
          const id = asset.asset_id;
          if (typeof id !== "number") {
            throw new Error("Lighter отдал остаток без asset_id");
          }
          // Нулевая запись в Снимок всё равно не попадёт — описание не нужно.
          if (
            isZeroText(asset.balance) &&
            isZeroText(asset.locked_balance) &&
            isZeroText(asset.margin_balance)
          ) {
            continue;
          }

          const detail = details.get(id);
          // Без числа знаков количество не привести, а пропуск Актива занизил бы
          // сумму молча — при формально полном Снимке.
          if (detail === undefined) {
            throw new Error(`Lighter не отдал описание Актива с asset_id ${id}`);
          }
          const amount =
            lighterField(asset.balance, detail.decimals, detail.symbol) +
            lighterField(asset.locked_balance, detail.decimals, detail.symbol) +
            lighterField(asset.margin_balance, detail.decimals, detail.symbol);
          amounts.set(id, (amounts.get(id) ?? 0n) + amount);
        }
      }

      const readings: Reading[] = [];
      for (const [id, amount] of amounts) {
        // Актив с нулевым остатком в Снимок не попадает.
        if (amount <= 0n) {
          continue;
        }
        const detail = details.get(id)!;
        readings.push({
          asset: {
            // Ключ несёт Источник: число знаков одного и того же Актива
            // на Lighter и в Сетях разное, складывать bigint напрямую нельзя.
            key: `lighter:${detail.symbol}`,
            symbol: detail.symbol,
            decimals: detail.decimals,
            stable: isDeclaredStable(stableSymbols, detail.symbol),
            price: detail.price,
          },
          amount,
          address,
        });
      }
      return readings;
    },
  };
}

/**
 * Разворачивает конфигурацию в список Источников. Подсчёт Портфеля —
 * это обход этого списка: новый вид Источника добавляется сюда и не
 * трогает существующие.
 */
export function listSources(config: Config): Source[] {
  const sources: Source[] = config.networks
    .filter((network) => network.enabled !== false)
    .map((network) => evmSource(network, config.evmAddress));

  // Незаданный Адрес означает выключенный Источник: его нет в списке вовсе,
  // поэтому blockstream не спрашивается и Полнота от этого не страдает.
  if (config.bitcoinAddress !== undefined) {
    sources.push(bitcoinSource(config.bitcoinAddress));
  }

  // Незаданный остаток означает выключенный Источник: его нет в списке вовсе,
  // поэтому он не может оказаться и в числе не ответивших.
  if (config.bybitHoldingUsd !== undefined) {
    sources.push(bybitSource(config.bybitHoldingUsd));
  }

  // Оба перп-декса читаются по тому же EVM-Адресу и без ключей. Невключённого
  // Источника нет в списке вовсе, поэтому он не может оказаться и в числе
  // не ответивших.
  if (config.perpDexes?.hyperliquid === true) {
    sources.push(hyperliquidSource(config.evmAddress, config.stableSymbols ?? []));
  }
  if (config.perpDexes?.lighter === true) {
    sources.push(lighterSource(config.evmAddress, config.stableSymbols ?? []));
  }

  return sources;
}
