import { decodeFunctionResult, encodeFunctionData, parseAbi } from "viem";
import { bybitKeySource } from "./bybit";
import {
  MANUAL_USD_ASSET,
  manualAssetOf,
  parseManualAmount,
  type ManualHolding,
} from "./manual";
import { tronAddressHex } from "./tronAddress";
import { toMinorUnitsFromText } from "./decimal";
import { withRetry, type Sleep } from "./retry";
import { associatedTokenAddress, decodeSolanaAddress } from "./solanaAddress";
import { tonRawAddress } from "./tonAddress";
import { addressIdentity, type Family } from "./watchlist";
import type {
  Asset,
  Config,
  NetworkConfig,
  PriceRef,
  ReadContext,
  Reading,
  SolanaTokenAsset,
  Source,
  SourceKind,
  TokenAsset,
  WatchedAddress,
} from "./types";
import { isTransportError } from "./types";

/** Канонический адрес Multicall3 — подтверждён eth_getCode во всех восьми Сетях списка. */
const MULTICALL3 = "0xcA11bde05977b3631167028862bE2a173976CA11";

const erc20Abi = parseAbi(["function balanceOf(address owner) view returns (uint256)"]);

const multicall3Abi = parseAbi([
  "struct Call3 { address target; bool allowFailure; bytes callData; }",
  "struct Result { bool success; bytes returnData; }",
  "function aggregate3(Call3[] calls) payable returns (Result[] returnData)",
  // Нативный остаток спрашивается у самого Multicall3, а не отдельным
  // eth_getBalance: так все Адреса Сети читаются одним запросом.
  "function getEthBalance(address addr) view returns (uint256 balance)",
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
 * Один остаток, который нужно прочитать: Актив на конкретном Адресе.
 * Контракта нет у нативной монеты — её остаток спрашивается у самого
 * Multicall3 методом getEthBalance.
 */
type EvmCall = { asset: Asset; entry: WatchedAddress; contract?: string };

/**
 * Что читать в Сети: по нативной монете и по каждому токену на КАЖДОМ Адресе.
 * Порядок — по Адресам, внутри Адреса нативная монета первой: так Холдинги
 * одного Кошелька в Снимке идут подряд.
 */
function evmCalls(network: NetworkConfig, addresses: WatchedAddress[]): EvmCall[] {
  return addresses.flatMap((entry) => [
    { asset: network.nativeAsset, entry },
    ...network.tokens.map((token) => ({ asset: token, entry, contract: token.contract })),
  ]);
}

/**
 * Все остатки Сети — одним мультиколлом: и нативные, и токенные, и по всем
 * Адресам сразу. Число запросов от числа Адресов не зависит, а чтение попадает
 * в один блок, поэтому перевод между Сетями — и между собственными Адресами
 * владельца внутри одной Сети — не может ни задвоиться в сумме, ни выпасть
 * из неё.
 *
 * Нативный остаток идёт через getEthBalance самого Multicall3, а не отдельным
 * eth_getBalance на каждый Адрес: иначе три Адреса в шести Сетях давали бы
 * восемнадцать лишних запросов, разнесённых по разным блокам.
 */
async function readEvmAmounts(
  network: NetworkConfig,
  calls: EvmCall[],
  context: ReadContext,
): Promise<bigint[]> {
  const data = encodeFunctionData({
    abi: multicall3Abi,
    functionName: "aggregate3",
    args: [
      calls.map((call) => ({
        target: (call.contract ?? MULTICALL3) as `0x${string}`,
        allowFailure: true,
        callData:
          call.contract === undefined
            ? encodeFunctionData({
                abi: multicall3Abi,
                functionName: "getEthBalance",
                args: [call.entry.address as `0x${string}`],
              })
            : encodeFunctionData({
                abi: erc20Abi,
                functionName: "balanceOf",
                args: [call.entry.address as `0x${string}`],
              }),
      })),
    ],
  });

  const raw = await rpc(network, "eth_call", [{ to: MULTICALL3, data }, "latest"], context);

  const results = decodeFunctionResult({
    abi: multicall3Abi,
    functionName: "aggregate3",
    data: raw as `0x${string}`,
  });

  // Короткий ответ означает, что часть остатков не прочитана. Разойдись длины —
  // остатки поехали бы не по тем Адресам, и сумма стала бы вымыслом.
  if (results.length !== calls.length) {
    throw new Error(
      `Узел ${network.id} отдал ${results.length} остатков вместо ${calls.length}`,
    );
  }

  return results.map((result, index) => {
    const call = calls[index]!;
    if (!result.success) {
      // Источник ответил, но Актив не прочитан. Молча считать это нулём нельзя:
      // сумма занизилась бы, а Снимок остался бы формально полным.
      throw new Error(
        `Не удалось прочитать ${call.asset.symbol} на Адресе ${call.entry.address} в Сети ${network.id}`,
      );
    }
    return call.contract === undefined
      ? decodeFunctionResult({
          abi: multicall3Abi,
          functionName: "getEthBalance",
          data: result.returnData,
        })
      : decodeFunctionResult({
          abi: erc20Abi,
          functionName: "balanceOf",
          data: result.returnData,
        });
  });
}

/**
 * Источник остаётся один на Сеть и читает все её Адреса сразу. Источник
 * на пару Сеть×Адрес плодил бы их в разы — шесть EVM-Сетей на три Адреса дали
 * бы восемнадцать Источников, — разрез по Источнику стал бы нечитаемым,
 * а недоступность одного узла давала бы три строки в Полноте вместо одной.
 */
function evmSource(network: NetworkConfig, addresses: WatchedAddress[]): Source {
  return {
    id: network.id,
    title: network.title,
    kind: "onchain",
    read: async (context): Promise<Reading[]> => {
      const calls = evmCalls(network, addresses);
      if (calls.length === 0) {
        return [];
      }

      const amounts = await readEvmAmounts(network, calls, context);

      return (
        calls
          .map((call, index) => ({
            asset: call.asset,
            amount: amounts[index]!,
            address: call.entry.address,
            wallet: call.entry.wallet,
          }))
          // Актив с нулевым остатком в Снимок не попадает. Пустой Адрес рядом
          // с непустым — успех с нулём Холдингов, а не недоступный Источник.
          .filter((reading) => reading.amount > 0n)
      );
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
  base: "BTC",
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
 * Отслеживаются те Адреса, которые владелец перечислил сам, — деривация
 * из xpub и обход производных адресов в объём не входят.
 *
 * Опечатка в Адресе даёт HTTP 400 и приходит сюда исключением, отчего
 * Источник попадает в число не ответивших. Выбор осознанный: прочитать Адрес
 * не удалось, и единственная честная альтернатива — выдать нечитаемый Адрес
 * за пустой, молча занизив сумму. Полнота говорит ровно то, что есть: этого
 * Источника в сумме нет, а причина видна в reason.
 */
async function bitcoinAmount(address: string, context: ReadContext): Promise<bigint> {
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
  return amount;
}

/**
 * Источник один на Сеть и читает все её Адреса: батча у blockstream нет,
 * поэтому запрос идёт на каждый Адрес по очереди, но недоступность узла
 * остаётся одной записью в Полноте, а не превращается в запись на Адрес.
 */
function bitcoinSource(addresses: WatchedAddress[]): Source {
  return {
    id: "bitcoin",
    title: SOURCE_TITLES.bitcoin,
    kind: "onchain",
    read: async (context): Promise<Reading[]> => {
      const readings: Reading[] = [];
      for (const entry of addresses) {
        const amount = await bitcoinAmount(entry.address, context);
        // Пустой Адрес — успех с нулём Холдингов, а не недоступный Источник.
        if (amount > 0n) {
          readings.push({ asset: bitcoin, amount, address: entry.address, wallet: entry.wallet });
        }
      }
      return readings;
    },
  };
}

// ─────────── Tron ───────────

const TRONGRID = "https://api.trongrid.io";

/**
 * Нативная монета Tron. Знаков шесть, а не восемнадцать «как у EVM-нативок»
 * и не восемь «как у BTC»: минимальная единица называется сун, и сверка
 * с независимым обозревателем на одном Адресе это подтверждает. Обе привычные
 * ошибки тихие — количество просто уезжает на порядки, и никто не падает.
 */
const trx: Asset = {
  key: "coin:tron",
  symbol: "TRX",
  decimals: 6,
  stable: false,
  base: "TRX",
  price: { kind: "coin", id: "tron" },
};

/**
 * Ритм запросов к TronGrid. Без ключа сервер отдаёт ровно один запрос
 * в секунду, а при превышении не просто отвечает 429, но и суспендирует
 * обслуживание на пять секунд. Источник делает по запросу на TRX и на каждый
 * Актив, поэтому без разноса во времени он гарантированно упирался бы в лимит.
 */
const TRON_MIN_INTERVAL_MS = 1100;

/** Срок суспензии, объявленный самим TronGrid в теле ответа 429, с запасом. */
const TRON_SUSPENSION_MS = 5500;

const TRON_RATE_LIMITED = 429;

/** Пропускает запросы не чаще лимита TronGrid, отодвигая следующий от предыдущего. */
type Paced = <T>(request: () => Promise<T>, sleep: Sleep) => Promise<T>;

/**
 * Состояние ритма живёт в Источнике, а не в отдельном чтении: повторная
 * попытка после 429 начинается с нового вызова read, и без общего состояния
 * она била бы в TronGrid прямо посреди суспензии — все попытки сгорали бы
 * за секунду, а Источник объявлялся бы недоступным на ровном месте.
 */
/** Сколько раз повторить один запрос к TronGrid, прежде чем считать его провальным. */
const TRON_ATTEMPTS = 3;

function tronPacer(): Paced {
  let nextAllowedAtMs = 0;

  const once = async <T>(request: () => Promise<T>, sleep: Sleep): Promise<T> => {
    const waitMs = nextAllowedAtMs - Date.now();
    if (waitMs > 0) {
      await sleep(waitMs);
    }
    try {
      const result = await request();
      nextAllowedAtMs = Date.now() + TRON_MIN_INTERVAL_MS;
      return result;
    } catch (cause) {
      // Лимит опознаётся по форме ошибки транспорта, а не по классу и не по телу:
      // заголовков ratelimit TronGrid не шлёт вовсе, а тело 429 — это {"Error": ...},
      // непохожее ни на один его обычный ответ.
      const suspended = isTransportError(cause) && cause.status === TRON_RATE_LIMITED;
      nextAllowedAtMs = Date.now() + (suspended ? TRON_SUSPENSION_MS : TRON_MIN_INTERVAL_MS);
      throw cause;
    }
  };

  // Повтор вокруг ОДНОГО запроса, а не вокруг всего чтения: перечитывать
  // десяток Адресов с секундной выдержкой заново значило бы удвоить время
  // и потерять Источник по общему сроку.
  return <T>(request: () => Promise<T>, sleep: Sleep): Promise<T> =>
    withRetry(() => once(request, sleep), {
      attempts: TRON_ATTEMPTS,
      baseDelayMs: TRON_MIN_INTERVAL_MS,
      sleep,
    });
}

/**
 * Целое число сун из поля ответа.
 *
 * Отсутствующее поле — ровно ноль и ничего больше: ключ balance пропадает
 * из объекта целиком, когда свободного TRX нет, и уронить из-за этого Источник
 * значило бы потерять весь TRC20 такого Адреса.
 *
 * Значение приходит некавыченным числом JSON, поэтому разбор ответа округляет
 * его раньше, чем код успевает что-то решить. Точный диапазон кончается
 * на 2^53 сун — около девяти миллиардов TRX; за этим потолком значение
 * не считается вовсе, а не проходит молча искажённым.
 */
function sun(value: unknown, field: string): bigint {
  if (value === undefined || value === null) {
    return 0n;
  }
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new Error(`TronGrid отдал ${field} не целым неотрицательным числом сун: ${String(value)}`);
  }
  return BigInt(value);
}

/** Сумма одноимённых полей по списку корзин: отсутствующий список — ноль. */
function sunOfList(list: unknown, field: string, name: string): bigint {
  if (list === undefined || list === null) {
    return 0n;
  }
  if (!Array.isArray(list)) {
    throw new Error(`TronGrid отдал ${name} не списком: ответ не похож на состояние Адреса`);
  }
  let total = 0n;
  for (const entry of list) {
    total += sun((entry as Record<string, unknown> | null)?.[field], `${name}.${field}`);
  }
  return total;
}

/** Корзина устаревшего стейка: одиночная у энергии и списком у пропускной способности. */
function sunOfFrozen(value: unknown, name: string): bigint {
  if (Array.isArray(value)) {
    return sunOfList(value, "frozen_balance", name);
  }
  if (value === undefined || value === null) {
    return 0n;
  }
  return sun((value as { frozen_balance?: unknown }).frozen_balance, `${name}.frozen_balance`);
}

type TronAccountResource = {
  delegated_frozenV2_balance_for_energy?: unknown;
  delegated_frozen_balance_for_energy?: unknown;
  frozen_balance_for_energy?: unknown;
};

type TronAccount = {
  balance?: unknown;
  frozenV2?: unknown;
  unfrozenV2?: unknown;
  frozen?: unknown;
  delegated_frozenV2_balance_for_bandwidth?: unknown;
  delegated_frozen_balance_for_bandwidth?: unknown;
  account_resource?: TronAccountResource;
};

/**
 * Весь TRX Адреса, а не только свободный остаток.
 *
 * Застейканный TRX (frozenV2), делегированный другому Адресу и расстейкиваемый
 * в ожидании срока (unfrozenV2) лежат в отдельных корзинах и в balance
 * не входят — проверено живым Адресом, где balance 291 тысяча TRX при одном
 * только делегированном стейке в 1.2 миллиона. Прочитать один balance значит
 * занизить сумму молча: это ровно тот случай, который ADR-0004 разобрал
 * на Lighter, и решается он так же — деньги принадлежат владельцу и лежат
 * в Источнике, значит это Холдинг.
 *
 * Устаревшие корзины стейка 1.0 считаются по той же схеме: новых таких
 * стейков не бывает, но старые на Адресе остаются и деньгами быть не перестали.
 *
 * acquired_delegated_* не считается сознательно: это чужой стейк,
 * делегированный владельцу, а не его средства.
 */
function tronTrxAmount(account: TronAccount): bigint {
  const resource = account.account_resource;
  return (
    sun(account.balance, "balance") +
    sunOfList(account.frozenV2, "amount", "frozenV2") +
    sunOfList(account.unfrozenV2, "unfreeze_amount", "unfrozenV2") +
    sun(
      account.delegated_frozenV2_balance_for_bandwidth,
      "delegated_frozenV2_balance_for_bandwidth",
    ) +
    sun(
      resource?.delegated_frozenV2_balance_for_energy,
      "account_resource.delegated_frozenV2_balance_for_energy",
    ) +
    sunOfFrozen(account.frozen, "frozen") +
    sunOfFrozen(resource?.frozen_balance_for_energy, "account_resource.frozen_balance_for_energy") +
    sun(account.delegated_frozen_balance_for_bandwidth, "delegated_frozen_balance_for_bandwidth") +
    sun(
      resource?.delegated_frozen_balance_for_energy,
      "account_resource.delegated_frozen_balance_for_energy",
    )
  );
}

/** Ответ triggerconstantcontract: неудача приходит со статусом 200 и без constant_result. */
type TronConstantCall = {
  result?: { result?: unknown; code?: unknown; message?: unknown };
  constant_result?: unknown;
};

/**
 * Остаток TRC20 — вызовом balanceOf на самом контракте, а не разбором массива
 * trc20 из состояния Адреса. Массива может не быть вовсе: Адрес без активации
 * отдаёт пустое состояние, но реальные TRC20 при этом держит, и чтение
 * из массива занизило бы сумму на весь остаток при формально полном Снимке.
 * Значения совпадают там, где массив есть, — сверено на двух Адресах.
 */
async function tronTokenAmount(
  ownerHex: string,
  token: TokenAsset,
  context: ReadContext,
  paced: Paced,
): Promise<bigint> {
  const contractHex = tronAddressHex(token.contract);

  const response = (await paced(
    () =>
      context.transport(`${TRONGRID}/wallet/triggerconstantcontract`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          owner_address: ownerHex,
          contract_address: contractHex,
          function_selector: "balanceOf(address)",
          // Двадцать байт Адреса без префикса 41, дополненные слева до тридцати двух.
          parameter: ownerHex.slice(2).padStart(64, "0"),
        }),
        signal: context.signal,
      }),
    context.sleep,
  )) as TronConstantCall;

  const word = Array.isArray(response.constant_result) ? response.constant_result[0] : undefined;
  // Неудачный вызов приходит успешным статусом и телом с кодом ошибки. Счесть
  // его нулевым остатком значило бы занизить сумму при формально полном Снимке —
  // а 429 посреди списка Активов выглядел бы точно так же.
  // Успешность вызова и длина слова проверяются отдельно: revert с текстовой
  // причиной и любой не-uint256 возврат приходят статусом 200 и превратились бы
  // в астрономический фантомный Холдинг вместо честного отказа Источника.
  if (response.result?.result !== true) {
    throw new Error(
      `TronGrid отклонил чтение ${token.symbol}: ${String(response.result?.code ?? "без кода")} ${String(response.result?.message ?? "")}`.trim(),
    );
  }
  if (typeof word !== "string" || !/^[0-9a-fA-F]{64}$/.test(word)) {
    throw new Error(
      `TronGrid отдал остаток ${token.symbol} не 256-битным словом: ${String(word).slice(0, 24)}`,
    );
  }
  // Целое из шестнадцатеричного слова: это уже минимальные единицы, и число
  // с плавающей точкой на пути количества запрещено (ADR-0003).
  return BigInt(`0x${word}`);
}

/**
 * Средства владельца в Tron: TRX плюс TRC20 фиксированного списка (ADR-0002).
 *
 * Состав Активов задаёт конфигурация, а не ответ узла. Массив trc20 отдаёт всё,
 * что когда-либо коснулось Адреса, — у проверенных Адресов там сотни и тысячи
 * записей, включая нарисованные для фишинга балансы со скопированными symbol.
 * Оценивать их по symbol значит подставлять чужую цену чужой монете.
 *
 * Источник один на Сеть и читает все её Адреса: у TronGrid нет ни батча,
 * ни мультиколла, поэтому Адреса обходятся по очереди общим ритмом запросов,
 * зато недоступность узла остаётся одной записью в Полноте.
 */
function tronSource(addresses: WatchedAddress[], tokens: TokenAsset[]): Source {
  // Ритм общий на все Адреса: лимит TronGrid считается по ключу, а не по Адресу.
  const paced = tronPacer();

  return {
    id: "tron",
    title: SOURCE_TITLES.tron,
    kind: "onchain",
    // Чтение с выдержкой в секунду между запросами при нескольких Адресах
    // длится десятки секунд. Внешний ретрай перечитывал бы его целиком
    // и выбивал Источник из общего срока сборки вместе со всеми Холдингами,
    // поэтому повтор делается внутри, вокруг одного запроса.
    retriesInternally: true,
    read: async (context): Promise<Reading[]> => {
      const readings: Reading[] = [];

      for (const entry of addresses) {
        // Опечатка в Адресе и форма 0x отсекаются до запроса: TronGrid отвечает
        // на 0x-форму успехом с пустым состоянием, и Снимок объявил бы себя
        // полным с нулём вместо всех средств владельца.
        const ownerHex = tronAddressHex(entry.address);

        const response = (await paced(
          () =>
            context.transport(`${TRONGRID}/v1/accounts/${ownerHex}`, { signal: context.signal }),
          context.sleep,
        )) as { data?: unknown };

        if (!Array.isArray(response.data)) {
          throw new Error("TronGrid не отдал состояние Адреса: в ответе нет data");
        }

        /**
         * Пустое состояние — это Адрес без активации, и TRX на нём ровно ноль:
         * приход TRX и есть активация. Но TRC20 такой Адрес держать может,
         * поэтому ответ на этом не заканчивается — иначе честный «успех с нулём»
         * занизил бы сумму на весь остаток TRC20.
         */
        const account = response.data[0] as TronAccount | undefined;
        const trxAmount = account === undefined ? 0n : tronTrxAmount(account);
        // Актив с нулевым остатком в Снимок не попадает.
        if (trxAmount > 0n) {
          readings.push({ asset: trx, amount: trxAmount, address: entry.address, wallet: entry.wallet });
        }

        for (const token of tokens) {
          const amount = await tronTokenAmount(ownerHex, token, context, paced);
          if (amount > 0n) {
            readings.push({ asset: token, amount, address: entry.address, wallet: entry.wallet });
          }
        }
      }

      return readings;
    },
  };
}

// ─────────── Solana ───────────

const SOLANA_RPC = "https://solana-rpc.publicnode.com";

/**
 * Предел publicnode: одиннадцать адресов в getMultipleAccounts уже дают
 * HTTP 403 «Request blocked». Это ограничение узла, а не Solana — штатный
 * предел равен ста.
 */
const SOLANA_MAX_ACCOUNTS = 10;

/**
 * Нативная монета Solana. Знаков девять, а не восемнадцать «как у EVM-нативок»
 * и не шесть «как у USDC»: минимальная единица называется лампорт. Обе привычные
 * ошибки тихие — количество просто уезжает на порядки, и никто не падает.
 *
 * Читается только остаток самого аккаунта. Делегированный SOL лежит
 * в отдельных stake-аккаунтах, найти которые без индексирующих методов нельзя
 * (getProgramAccounts публичный узел блокирует так же, как перечисление
 * токен-аккаунтов), — если у владельца есть стейк, эта часть в сумму не войдёт.
 */
const sol: Asset = {
  key: "coin:solana",
  symbol: "SOL",
  decimals: 9,
  stable: false,
  base: "SOL",
  price: { kind: "coin", id: "solana" },
};

type SolanaCall = { method: string; params: unknown[] };

type SolanaResponse = { id?: unknown; result?: unknown; error?: { message?: unknown } };

/**
 * Батч JSON-RPC массивом: узел отвечает на все вызовы разом и одним слотом,
 * поэтому нативный остаток и токен-аккаунты читаются на одном состоянии
 * чейна — как мультиколл в EVM.
 *
 * Ошибка приходит со статусом 200 и полем error в теле, а не отказом
 * транспорта: на опечатку в Адресе узел отвечает
 * {"error":{"code":-32602,"message":"Invalid param: Invalid"}} и HTTP 200.
 * Читалка обязана смотреть на error сама, иначе result окажется undefined
 * и нечитаемый Адрес молча превратится в ноль Холдингов при полном Снимке.
 */
async function solanaRpc(calls: SolanaCall[], context: ReadContext): Promise<unknown[]> {
  const response = await context.transport(SOLANA_RPC, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(calls.map((call, id) => ({ jsonrpc: "2.0", id, ...call }))),
    signal: context.signal,
  });

  // Отказ по батчу целиком приходит одиночным объектом без id — так узел
  // отвечает, например, на два getMultipleAccounts в одном батче.
  if (!Array.isArray(response)) {
    const message = (response as SolanaResponse | null)?.error?.message;
    throw new Error(
      `Узел Solana отклонил запрос: ${typeof message === "string" ? message : "ответ не является массивом"}`,
    );
  }

  // Порядок ответов в батче не гарантирован — связь идёт по id.
  const byId = new Map<unknown, SolanaResponse>();
  for (const entry of response as SolanaResponse[]) {
    byId.set(entry?.id, entry);
  }

  return calls.map((call, id) => {
    const entry = byId.get(id);
    if (entry === undefined) {
      throw new Error(`Узел Solana не ответил на ${call.method}`);
    }
    if (entry.error !== undefined && entry.error !== null) {
      throw new Error(
        `Узел Solana не ответил на ${call.method}: ${String(entry.error.message ?? "ошибка без описания")}`,
      );
    }
    if (typeof entry.result !== "object" || entry.result === null) {
      throw new Error(`Узел Solana не отдал result на ${call.method}`);
    }
    return entry.result;
  });
}

/**
 * Остаток аккаунта в лампортах.
 *
 * Значение приходит некавыченным числом JSON, поэтому разбор ответа округляет
 * его раньше, чем код успевает что-то решить. Точный диапазон кончается
 * на 2^53 лампортов — около девяти миллионов SOL; за этим потолком значение
 * не считается вовсе, а не проходит молча искажённым (ADR-0003).
 */
function solanaLamports(result: unknown): bigint {
  const value = (result as { value?: unknown }).value;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new Error(
      `Узел Solana отдал остаток SOL не целым неотрицательным числом лампортов: ${String(value)}`,
    );
  }
  return BigInt(value);
}

/**
 * Список аккаунтов из ответа getMultipleAccounts, ровно той же длины, что
 * и спрошенный список адресов.
 *
 * null внутри массива означает «токен-аккаунта нет» — это ноль Холдингов.
 * Короткий массив означает совсем другое: часть Активов не прочитана. Смешать
 * эти два случая значит выдать непрочитанный Актив за нулевой.
 */
function solanaAccounts(result: unknown, expected: number): unknown[] {
  const value = (result as { value?: unknown }).value;
  if (!Array.isArray(value) || value.length !== expected) {
    throw new Error(
      `Узел Solana отдал ${Array.isArray(value) ? String(value.length) : "не список"} записей вместо ${expected}`,
    );
  }
  return value;
}

function solanaAccountsCall(addresses: string[]): SolanaCall {
  // jsonParsed отдаёт tokenAmount.amount строкой минимальных единиц: base64
  // потребовал бы разбирать сырые 165 байт руками, а getTokenAccountBalance
  // публичный узел блокирует как индексирующий запрос.
  return { method: "getMultipleAccounts", params: [addresses, { encoding: "jsonParsed" }] };
}

type SolanaTokenAccount = {
  data?: {
    program?: unknown;
    parsed?: { type?: unknown; info?: Record<string, unknown> };
  };
};

/**
 * Остаток SPL-Актива по ответу его ассоциированного токен-аккаунта.
 *
 * Ответ самопроверяем: он несёт owner и mint, и сверка их с тем, что мы
 * спрашивали, ловит и опечатку в конфигурации, и ошибку вывода адреса. Без неё
 * неверно выведенный адрес, случайно попавший в чужой существующий
 * токен-аккаунт, влил бы в Портфель чужой остаток.
 */
function solanaTokenAmount(
  entry: unknown,
  owner: string,
  token: SolanaTokenAsset,
  ata: string,
): bigint {
  // Токен-аккаунта нет: владелец никогда не держал Актив либо счёт закрыт.
  // Это успех с нулём Холдингов, а не недоступность Источника.
  if (entry === null || entry === undefined) {
    return 0n;
  }

  const data = (entry as SolanaTokenAccount).data;
  const parsed = data?.parsed;
  const info = parsed?.info;
  if (info === undefined) {
    throw new Error(`Узел Solana отдал по адресу ${ata} аккаунт без разобранного содержимого`);
  }

  // Стандарт токена — это и второй seed вывода адреса, и программа-владелец
  // аккаунта. Расхождение означает, что прочитан не тот аккаунт.
  if (data?.program !== token.standard) {
    throw new Error(
      `Аккаунт ${ata} принадлежит программе ${String(data?.program)}, а Актив ${token.symbol} объявлен как ${token.standard}`,
    );
  }
  // Сам mint отвечает успехом с type «mint» и полем supply вместо tokenAmount:
  // код, берущий первое похожее на количество число, получил бы весь выпуск.
  if (parsed?.type !== "account") {
    throw new Error(
      `Адрес ${ata} — это не токен-аккаунт, а ${String(parsed?.type)}: в конфигурации Актива ${token.symbol} что-то не то`,
    );
  }
  if (info.owner !== owner) {
    throw new Error(
      `Токен-аккаунт ${ata} принадлежит Адресу ${String(info.owner)}, а не ${owner}`,
    );
  }
  if (info.mint !== token.contract) {
    throw new Error(
      `Токен-аккаунт ${ata} держит mint ${String(info.mint)}, а не ${token.contract}`,
    );
  }

  const tokenAmount = info.tokenAmount as { amount?: unknown; decimals?: unknown } | undefined;
  // Число знаков объявлено и на чейне: расхождение с конфигурацией — это
  // ровно та ошибка, при которой количество уезжает на порядки без сбоя.
  if (tokenAmount?.decimals !== token.decimals) {
    throw new Error(
      `У Актива ${token.symbol} на чейне ${String(tokenAmount?.decimals)} знаков, а в конфигурации ${token.decimals}`,
    );
  }
  // Берётся amount, а не uiAmount: uiAmount — число с плавающей точкой,
  // а плавающая точка на пути количества запрещена (ADR-0003).
  if (typeof tokenAmount.amount !== "string" || !/^\d+$/.test(tokenAmount.amount)) {
    throw new Error(`Узел Solana отдал остаток Актива ${token.symbol} не целым числом строкой`);
  }

  // Удержанная комиссия Token-2022 из вычета исключена намеренно: в исходнике
  // spl-token-2022 получателю кредитуется base.amount += amount - fee, а fee
  // кладётся ОТДЕЛЬНО в withheld_amount расширения. Величины непересекающиеся,
  // и вычитание занижало бы Холдинг ровно на накопленную комиссию.
  return BigInt(tokenAmount.amount);
}

/**
 * Средства владельца в Solana: SOL плюс SPL-Активы фиксированного списка
 * (ADR-0002).
 *
 * Перечисление токен-аккаунтов не используется: публичный узел блокирует его
 * вместе со всем классом индексирующих запросов, а при фиксированном списке
 * оно и не нужно — адрес токен-аккаунта выводится из Адреса владельца и mint.
 *
 * Лампорты самих токен-аккаунтов в сумму не идут: это рентный минимум аккаунта
 * (около 0.002 SOL на каждый), а не Холдинг владельца в SOL. Сложить их
 * с нативным остатком значило бы добавить фантомный SOL пропорционально числу
 * Активов в списке.
 *
 * Источник один на Сеть и читает все её Адреса: нативные остатки всех Адресов
 * едут одним батчем вместе с первой десяткой токен-аккаунтов, поэтому число
 * запросов растёт не с числом Адресов, а с числом токен-аккаунтов.
 */
function solanaSource(addresses: WatchedAddress[], tokens: SolanaTokenAsset[]): Source {
  return {
    id: "solana",
    title: SOURCE_TITLES.solana,
    kind: "onchain",
    read: async (context): Promise<Reading[]> => {
      // Опечатка отсекается до запроса: на неразбираемый Адрес узел отвечает
      // статусом 200 с ошибкой в теле, а не отказом транспорта.
      for (const entry of addresses) {
        decodeSolanaAddress(entry.address, "Адрес в Solana");
      }

      // Токен-аккаунты всех Адресов идут одним плоским списком: узел ограничивает
      // размер куска, а не число Адресов, и делить запросы по Адресам значило бы
      // платить лишним обращением за каждый.
      const wanted = addresses.flatMap((entry) =>
        tokens.map((token) => ({
          entry,
          token,
          ata: associatedTokenAddress(entry.address, token.contract, token.standard),
        })),
      );

      // Нативные остатки едут в одном батче с первой десяткой токен-аккаунтов:
      // все ответы приходят одним слотом.
      const head = wanted.slice(0, SOLANA_MAX_ACCOUNTS);
      const first = await solanaRpc(
        [
          ...addresses.map((entry) => ({ method: "getBalance", params: [entry.address] })),
          ...(head.length > 0 ? [solanaAccountsCall(head.map((item) => item.ata))] : []),
        ],
        context,
      );

      const entries: unknown[] =
        head.length > 0 ? solanaAccounts(first[addresses.length], head.length) : [];

      // Остальные десятки — отдельными запросами: узел разрешает ровно один
      // getMultipleAccounts на батч и не больше десяти адресов в нём. Отказ
      // любого куска роняет Источник целиком и сюда не перехватывается:
      // проглоченный, он молча вычел бы из суммы все Активы своего куска,
      // а Снимок остался бы формально полным.
      for (let from = SOLANA_MAX_ACCOUNTS; from < wanted.length; from += SOLANA_MAX_ACCOUNTS) {
        const chunk = wanted.slice(from, from + SOLANA_MAX_ACCOUNTS);
        const [accounts] = await solanaRpc(
          [solanaAccountsCall(chunk.map((item) => item.ata))],
          context,
        );
        entries.push(...solanaAccounts(accounts, chunk.length));
      }

      const readings: Reading[] = [];

      addresses.forEach((entry, index) => {
        const nativeAmount = solanaLamports(first[index]);
        // Актив с нулевым остатком в Снимок не попадает. Пустой Адрес отвечает
        // нулём при HTTP 200 — это успех, а не недоступный Источник.
        if (nativeAmount > 0n) {
          readings.push({ asset: sol, amount: nativeAmount, address: entry.address, wallet: entry.wallet });
        }
      });

      wanted.forEach((item, index) => {
        const amount = solanaTokenAmount(entries[index], item.entry.address, item.token, item.ata);
        if (amount > 0n) {
          readings.push({
            asset: item.token,
            amount,
            address: item.entry.address,
            wallet: item.entry.wallet,
          });
        }
      });

      return readings;
    },
  };
}

// ─────────── TON ───────────

const TONCENTER = "https://toncenter.com/api/v3";

/**
 * Выдержка между двумя запросами к toncenter. Без ключа он отдаёт ровно один
 * запрос в секунду, и второй запрос вплотную к первому получает 429.
 * С ключом (VITE_TONCENTER_API_KEY) лимит в десять раз выше, но секунда
 * на весь Источник дешевле, чем разбор двух разных путей.
 */
const TON_MIN_INTERVAL_MS = 1100;

/**
 * Нативная монета TON. Знаков девять, а не шесть «как у USDT на TON» и не
 * восемнадцать «как у EVM-нативок»: минимальная единица называется нанотон.
 * Подтверждено не памятью, а живым чейном: к стандартному переводу USDT
 * прикреплено 49737464 минимальных единиц — при девяти знаках это 0,0497 TON,
 * канонический forward-amount, а при шести получилось бы 49,7 TON на каждый
 * перевод. Обе привычные ошибки тихие: количество просто уезжает на порядки.
 *
 * Идентификатор цены — the-open-network, и он взят не по symbol: у CoinGecko
 * symbol этой монеты «gram», а идентификатора «toncoin» не существует вовсе.
 */
const ton: Asset = {
  key: "coin:the-open-network",
  symbol: "TON",
  decimals: 9,
  stable: false,
  base: "TON",
  price: { kind: "coin", id: "the-open-network" },
};

type TonAccountState = { address?: unknown; balance?: unknown };

type TonJettonWallet = { address?: unknown; balance?: unknown; owner?: unknown; jetton?: unknown };

/**
 * Целое число минимальных единиц из строки ответа toncenter.
 *
 * Оба остатка — и нативный, и jetton — приходят десятичной строкой, и это
 * главная причина брать toncenter, а не tonapi: у последнего нативный остаток
 * приходит некавыченным числом JSON, то есть уже округлённым разбором ответа
 * (ADR-0003). Разбор здесь строковый: Number и parseInt на пути количества
 * запрещены.
 */
function tonUnits(value: unknown, what: string): bigint {
  if (typeof value !== "string" || !/^\d+$/.test(value)) {
    throw new Error(`toncenter отдал ${what} не целым неотрицательным числом строкой: ${String(value)}`);
  }
  return BigInt(value);
}

/** Сырые адреса toncenter отдаёт в верхнем регистре — сравнение регистронезависимо. */
function sameTonAddress(left: unknown, right: string): boolean {
  return typeof left === "string" && left.toLowerCase() === right;
}

/**
 * Запрос к toncenter. Параметры — списком пар, а не объектом: и address,
 * и owner_address, и jetton_address повторяются, и именно на этом держится
 * пакетное чтение — иначе число запросов росло бы с числом Адресов
 * и Активов, и бесплатный лимит выбивал бы Источник целиком.
 */
async function tonGet(path: string, query: [string, string][], context: ReadContext) {
  const search = new URLSearchParams(query).toString();
  return context.transport(`${TONCENTER}/${path}?${search}`, { signal: context.signal });
}

/**
 * Сколько пар «владелец × Актив» просить за раз. Каждая пара даёт не больше
 * одного jetton-кошелька, поэтому limit равен числу пар точно — усечения
 * ответа, а с ним и молчаливо занижённой суммы, случиться не может.
 */
const TON_MAX_PAIRS = 200;

function chunked<T>(items: T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let at = 0; at < items.length; at += size) {
    chunks.push(items.slice(at, at + size));
  }
  return chunks;
}

/**
 * Нативный остаток Адреса.
 *
 * Пустой список accounts — это НЕ отказ и не отсутствие ответа: так toncenter
 * v3 отвечает про неинициализированный Адрес, то есть про ноль Холдингов
 * с HTTP 200. Отличие от v2 существенное и смешивать версии в одной читалке
 * нельзя: там тот же Адрес отдаёт "0" всегда, и код, переведённый с v2 на v3
 * без оглядки, читал бы balance у undefined.
 */
/**
 * Нативные остатки всех Адресов — ОДНИМ запросом: toncenter принимает
 * повторяющийся параметр address.
 *
 * Отсутствие Адреса в ответе — это НЕ отказ: так toncenter v3 отвечает
 * про неинициализированный Адрес, то есть про ноль Холдингов с HTTP 200.
 * Отличие от v2 существенное и смешивать версии в одной читалке нельзя:
 * там тот же Адрес отдаёт "0" всегда.
 */
async function tonNativeAmounts(
  raws: string[],
  context: ReadContext,
): Promise<Map<string, bigint>> {
  const amounts = new Map<string, bigint>();

  for (const chunk of chunked(raws, TON_MAX_PAIRS)) {
    const response = (await tonGet(
      "accountStates",
      chunk.map((raw) => ["address", raw] as [string, string]),
      context,
    )) as { accounts?: unknown };

    const accounts = response.accounts;
    if (!Array.isArray(accounts)) {
      throw new Error("toncenter отдал состояние Адреса в TON не списком");
    }

    for (const account of accounts as TonAccountState[]) {
      // Ответ самопроверяем: он несёт Адрес, о котором рассказывает.
      // Незапрошенный Адрес означает, что прочитано не то, что спрашивали,
      // а не что средств нет, — влить такой остаток в Портфель нельзя.
      const asked = chunk.find((raw) => sameTonAddress(account.address, raw));
      if (asked === undefined) {
        throw new Error(`toncenter отдал состояние Адреса ${String(account.address)}, о котором не спрашивали`);
      }
      amounts.set(asked, tonUnits(account.balance, "нативный остаток TON"));
    }
  }

  return amounts;
}

/**
 * Объявленное на чейне число знаков jetton-Актива, если toncenter его знает.
 *
 * Число знаков берётся из конфигурации, а сюда смотрят только чтобы поймать
 * расхождение: у USDT на TON их шесть, у самого TON девять, и оба Актива живут
 * в ОДНОМ Источнике — взять «знаки Сети» значит занизить USDT ровно в тысячу
 * раз без единой ошибки. Приходит значение то строкой, то числом, поэтому
 * принимаются обе записи, а неизвестное — пропускается: у неиндексированного
 * jetton'а метаданных нет вовсе, и ронять из-за этого Источник нечестно.
 */
function tonDeclaredDecimals(metadata: unknown, master: string): number | undefined {
  if (typeof metadata !== "object" || metadata === null) {
    return undefined;
  }
  const entry = Object.entries(metadata as Record<string, unknown>).find(([key]) =>
    sameTonAddress(key, master),
  );
  const infos = (entry?.[1] as { token_info?: unknown } | undefined)?.token_info;
  if (!Array.isArray(infos)) {
    return undefined;
  }
  for (const info of infos as { type?: unknown; extra?: { decimals?: unknown } }[]) {
    if (info?.type !== "jetton_masters") {
      continue;
    }
    const declared = info.extra?.decimals;
    if (typeof declared === "number" && Number.isInteger(declared)) {
      return declared;
    }
    if (typeof declared === "string" && /^\d+$/.test(declared)) {
      return Number(declared);
    }
  }
  return undefined;
}

/** Ключ пары «владелец и мастер Актива» в пакетном ответе. */
const tonPairKey = (owner: string, master: string): string => `${owner}|${master}`;

/**
 * Остатки jetton-Активов на всех Адресах владельца — ОДНИМ запросом:
 * toncenter принимает повторяющиеся owner_address и jetton_address.
 *
 * Фильтр по мастерам ложится ровно на фиксированный список Активов (ADR-0002):
 * перечисление ВСЕХ jetton-кошельков владельца не используется. На живом
 * Адресе их сто семнадцать, среди них скам с подставными symbol, и состав
 * Снимка не должен зависеть от того, что кто-то прислал владельцу.
 *
 * Пустой список — это ноль Холдингов, а не недоступность Источника: у владельца
 * просто нет jetton-кошелька для этого Актива.
 */
async function tonJettonAmounts(
  raws: string[],
  tokens: TokenAsset[],
  context: ReadContext,
): Promise<Map<string, bigint>> {
  const amounts = new Map<string, bigint>();
  if (tokens.length === 0 || raws.length === 0) {
    return amounts;
  }

  // Мастер канонизируется так же, как Адрес владельца: EQ-запись и UQ-запись
  // одного мастера — это один и тот же адрес, и сверять ответ надо с сырым.
  const masters = tokens.map((token) => ({
    token,
    master: tonRawAddress(token.contract, `Адрес jetton-мастера Актива ${token.symbol}`),
  }));

  const perRequest = Math.max(1, Math.floor(TON_MAX_PAIRS / masters.length));

  for (const chunk of chunked(raws, perRequest)) {
    const query: [string, string][] = [
      ...chunk.map((raw) => ["owner_address", raw] as [string, string]),
      ...masters.map(({ master }) => ["jetton_address", master] as [string, string]),
      // Пар не больше, чем произведение, а каждая даёт не больше одного
      // кошелька: усечения ответа быть не может.
      ["limit", String(chunk.length * masters.length)],
    ];

    const response = (await tonGet("jetton/wallets", query, context)) as {
      jetton_wallets?: unknown;
      metadata?: unknown;
    };

    const wallets = response.jetton_wallets;
    if (!Array.isArray(wallets)) {
      throw new Error("toncenter отдал jetton-кошельки не списком");
    }

    // Число знаков берётся из конфигурации, а на чейн смотрят только чтобы
    // поймать расхождение: у USDT на TON их шесть, у самого TON девять,
    // и оба Актива живут в ОДНОМ Источнике.
    for (const { token, master } of masters) {
      const declared = tonDeclaredDecimals(response.metadata, master);
      if (declared !== undefined && declared !== token.decimals) {
        throw new Error(
          `У Актива ${token.symbol} на чейне ${declared} знаков, а в конфигурации ${token.decimals}`,
        );
      }
    }

    for (const wallet of wallets as TonJettonWallet[]) {
      // Ответ самопроверяем: кошелёк несёт и владельца, и мастера. Без сверки
      // ошибка фильтра влила бы в Портфель чужой остаток или чужой Актив,
      // а при нескольких Адресах — записала бы средства не тому Адресу.
      const owner = chunk.find((raw) => sameTonAddress(wallet.owner, raw));
      if (owner === undefined) {
        throw new Error(
          `toncenter отдал jetton-кошелёк владельца ${String(wallet.owner)}, о котором не спрашивали`,
        );
      }
      const found = masters.find(({ master }) => sameTonAddress(wallet.jetton, master));
      if (found === undefined) {
        throw new Error(
          `toncenter отдал jetton-кошелёк Актива ${String(wallet.jetton)}, о котором не спрашивали`,
        );
      }

      const key = tonPairKey(owner, found.master);
      const amount = tonUnits(wallet.balance, `остаток Актива ${found.token.symbol}`);
      amounts.set(key, (amounts.get(key) ?? 0n) + amount);
    }
  }

  return amounts;
}

/**
 * Средства владельца в TON: нативный TON плюс jetton-Активы фиксированного
 * списка (ADR-0002).
 *
 * Читается toncenter v3 и только он. Длинный путь через runGetMethod
 * (get_wallet_address у мастера, затем get_wallet_data у выведенного кошелька)
 * проверен живьём и даёт то же число, но требует собирать BOC аргумента
 * руками, возвращает остаток шестнадцатеричной строкой и, главное, докладывает
 * о любой беде контракта статусом 200 с "ok":true — про владельца без
 * jetton-кошелька он отвечает exit_code -13 и кладёт в stack постороннее
 * число 0x17b02, которое наивное чтение превратило бы в выдуманный Холдинг
 * 0,097026 USDT. Здесь ничего этого нет: остатки приходят десятичными
 * строками, отсутствие кошелька — пустым списком, а хост уже одобрен ADR-0001.
 *
 * tonapi.io отвергнут по двум причинам: нативный остаток он отдаёт
 * некавыченным числом JSON (ADR-0003), а «у владельца нет этого jetton'а»
 * (404) и «лимит исчерпан» (429) у него неотличимы по телу — только по статусу.
 *
 * Запросов РОВНО ДВА независимо от числа Адресов и числа Активов: toncenter
 * принимает повторяющиеся address, owner_address и jetton_address. Так было
 * не всегда — сперва запрос шёл на каждый Актив каждого Адреса, и добавление
 * двух жетонов утроило их число, после чего бесплатный лимит стал выбивать
 * Источник целиком. Ключ (VITE_TONCENTER_API_KEY) поднимает лимит с одного
 * запроса в секунду до десяти, но пакетное чтение нужно и с ключом: оно
 * снимает зависимость числа запросов от размера Портфеля.
 *
 * Источник один на Сеть и читает все её Адреса сразу: недоступность
 * toncenter остаётся одной записью в Полноте, а не превращается в запись
 * на Адрес.
 */
function tonSource(addresses: WatchedAddress[], tokens: TokenAsset[]): Source {
  return {
    id: "ton",
    title: SOURCE_TITLES.ton,
    kind: "onchain",
    read: async (context): Promise<Reading[]> => {
      // Опечатка отсекается до запроса: на неразбираемый Адрес toncenter
      // отвечает 422. Сырая форма нужна для обращения к узлу, а в Холдинг
      // едет запись владельца: в разрезе по Адресу он должен узнать ту же
      // строку, что вписал сам и видит в своём кошельке. Повторы одного
      // Адреса разными записями отсеяны раньше, в listSources.
      const raws = addresses.map((entry) => ({
        entry,
        raw: tonRawAddress(entry.address, "Адрес в TON"),
      }));

      const natives = await tonNativeAmounts(
        raws.map(({ raw }) => raw),
        context,
      );
      // Выдержка между двумя запросами: без ключа toncenter отдаёт ровно один
      // запрос в секунду, и второй запрос вплотную к первому получает 429.
      if (tokens.length > 0) {
        await context.sleep(TON_MIN_INTERVAL_MS);
      }
      const jettons = await tonJettonAmounts(
        raws.map(({ raw }) => raw),
        tokens,
        context,
      );

      const readings: Reading[] = [];
      for (const { entry, raw } of raws) {
        // Актив с нулевым остатком в Снимок не попадает. Пустой Адрес — это
        // успех с нулём Холдингов, а не недоступный Источник.
        const nativeAmount = natives.get(raw) ?? 0n;
        if (nativeAmount > 0n) {
          readings.push({
            asset: ton,
            amount: nativeAmount,
            address: entry.address,
            wallet: entry.wallet,
          });
        }

        for (const token of tokens) {
          const master = tonRawAddress(token.contract, `Адрес jetton-мастера Актива ${token.symbol}`);
          const amount = jettons.get(tonPairKey(raw, master)) ?? 0n;
          if (amount > 0n) {
            readings.push({ asset: token, amount, address: entry.address, wallet: entry.wallet });
          }
        }
      }

      return readings;
    },
  };
}

/**
 * Ручные остатки одного Источника — одной записью Источника, как и Сеть:
 * иначе два Актива на одной бирже дали бы две строки в разрезе по Источнику.
 * Сеть не спрашивается вовсе, поэтому ни один запрос из-за ручного остатка
 * не выполняется; цена Актива, если он задан, оценивается общим путём.
 */
function manualSource(title: string, entries: ManualHolding[]): Source {
  return {
    id: `manual:${title}`,
    title,
    kind: "manual",
    retriesInternally: true,
    read: async (): Promise<Reading[]> => {
      return entries.map((entry) => {
        if (entry.kind === "usd") {
          const parsed = parseManualAmount(entry.amount, MANUAL_USD_ASSET.decimals);
          if (!parsed.ok) {
            throw new Error(`Ручной остаток «${title}»: ${parsed.reason}`);
          }
          return { asset: MANUAL_USD_ASSET, amount: parsed.amount };
        }
        const asset = manualAssetOf(entry.asset);
        const parsed = parseManualAmount(entry.amount, asset.decimals);
        if (!parsed.ok) {
          throw new Error(`Ручной остаток «${title}»: ${parsed.reason}`);
        }
        return { asset, amount: parsed.amount };
      });
    },
  };
}

function manualSources(holdings: ManualHolding[]): Source[] {
  const groups = new Map<string, ManualHolding[]>();
  for (const entry of holdings) {
    const list = groups.get(entry.source) ?? [];
    list.push(entry);
    groups.set(entry.source, list);
  }
  return [...groups].map(([title, entries]) => manualSource(title, entries));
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
 * Актив, которого в таблице нет, оценивается по котировке самого
 * Hyperliquid — см. hyperliquidSpotPrices. Без пары к USDC он попадает
 * в Снимок с количеством и без стоимости: виден в unpricedAssets, и сумма
 * занижена явно.
 */
const HYPERLIQUID_COIN_IDS: Record<string, string> = {
  USDC: "usd-coin",
  USDT0: "usdt0",
  // Регистр входной: Hyperliquid называет Ethena USDe символом USDE.
  // Актив живёт в споте под индексом 235; строки не было, хотя обе соседние
  // таблицы про то же семейство его знают, — Актив уходил без цены.
  USDE: "ethena-usde",
  USDH: "usdh-2",
  HYPE: "hyperliquid",
  PURR: "purr-2",
  UBTC: "unit-bitcoin",
  UETH: "unit-ethereum",
  USOL: "unit-solana",
};

/**
 * Базовые активы для Активов перп-дексов: одна единица записи слева равна
 * одной единице записи справа (см. Asset.base). Нужна затем, чтобы USDC
 * на Hyperliquid и Lighter встал в одну строку разреза с он-чейновым USDC,
 * а USDT0 — с USDT: без объявления перп-дексная запись отвалилась бы
 * в собственную строку, хотя это тот же номинал.
 *
 * Регистр значащий, как и в stableSymbols: Hyperliquid называет Ethena USDe
 * символом USDE, и справа стоит именно справочный символ, а не входной.
 *
 * Таблица намеренно неполная. Актива, которого здесь нет, Базовый актив
 * не получает и остаётся собственной строкой — ровно так, как было до
 * появления группировки. Записать сюда UBTC, UETH и USOL можно будет только
 * после живой сверки обеспечения Unit: догадка «U — значит один к одному»
 * тихо сложила бы в одну строку разные деньги.
 */
const PERP_BASE_ASSETS: Record<string, string> = {
  USDC: "USDC",
  USDT: "USDT",
  USDT0: "USDT",
  USDE: "USDe",
  USDH: "USDH",
  // Маржа Lighter Robinhood. Свой номинал (эмитент Paxos), с USDC не сливается:
  // «один к одному» между разными стейблами — догадка, а не факт.
  USDG: "USDG",
};

/** Спотовый остаток, как его отдаёт Hyperliquid. */
type HyperliquidBalance = { coin?: unknown; token?: unknown; total?: unknown };

/** Описание Актива из spotMeta: связь с остатком идёт по index против token. */
type HyperliquidToken = { index?: unknown; name?: unknown; weiDecimals?: unknown };

/** Символ и число знаков спотового Актива — обе части приходят из spotMeta. */
type HyperliquidSpotToken = { name: string; decimals: number };

function hyperliquidInfo(request: Record<string, unknown>, context: ReadContext): Promise<unknown> {
  return context.transport(HYPERLIQUID_INFO, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(request),
    signal: context.signal,
  });
}

/**
 * Число знаков спотовых Активов. Ответ общий на все Адреса и запрашивается
 * не больше одного раза за чтение: описания Активов от Адреса не зависят.
 */
async function hyperliquidTokens(context: ReadContext): Promise<Map<number, HyperliquidSpotToken>> {
  const meta = (await hyperliquidInfo({ type: "spotMeta" }, context)) as { tokens?: unknown };
  if (!Array.isArray(meta.tokens)) {
    throw new Error("Hyperliquid не отдал описания Активов: в ответе нет tokens");
  }

  // Число знаков берётся из weiDecimals, а не из szDecimals: szDecimals —
  // это шаг размера в стакане, у HYPE он равен 2 против weiDecimals 8,
  // и количество разошлось бы на шесть порядков.
  const tokens = new Map<number, HyperliquidSpotToken>();
  for (const token of meta.tokens as HyperliquidToken[]) {
    if (
      typeof token.index === "number" &&
      typeof token.name === "string" &&
      typeof token.weiDecimals === "number"
    ) {
      tokens.set(token.index, { name: token.name, decimals: token.weiDecimals });
    }
  }
  return tokens;
}

/** Спотовая пара из spotMetaAndAssetCtxs: какие два Актива и как она названа. */
type HyperliquidPair = { tokens?: unknown; name?: unknown; isCanonical?: unknown };

/** Котировка пары. Приходит строкой; у неликвидной пары бывает null. */
type HyperliquidPairContext = { coin?: unknown; markPx?: unknown; midPx?: unknown };

/** Индекс USDC в споте Hyperliquid: единственная котировальная валюта, которую здесь принимают за доллар. */
const HYPERLIQUID_USDC_INDEX = 0;

/**
 * Котировки спотовых Активов от самого Hyperliquid, по индексу Актива.
 * Нужны тем Активам, которых нет в таблице CoinGecko: пыль от раздач
 * и свежие листинги торгуются на площадке, и её цена — не догадка по symbol,
 * а котировка того места, где Актив лежит. Симметрично индексной цене
 * Lighter: цена в USDC принимается за цену в долларе.
 *
 * Берётся только пара к USDC: пара к другому Активу дала бы цену в чужих
 * единицах. Из двух пар к USDC предпочитается каноническая. Контексты пар
 * сопоставляются с парами ПО ИМЕНИ, а не по позиции: живой ответ отдаёт
 * контекстов вдвое больше, чем пар, и по позиции совпадает лишь пятая часть.
 *
 * Нулевая или пустая котировка ценой не считается — по той же причине,
 * что и в источнике цен: ноль вычел бы Актив из суммы без следа в Полноте.
 */
async function hyperliquidSpotPrices(context: ReadContext): Promise<Map<number, number>> {
  const response = (await hyperliquidInfo({ type: "spotMetaAndAssetCtxs" }, context)) as unknown;
  if (!Array.isArray(response) || response.length < 2) {
    throw new Error("Hyperliquid не отдал котировки спота: ответ не пара meta и contexts");
  }
  const meta = response[0] as { universe?: unknown };
  const contexts = response[1] as unknown;
  if (!Array.isArray(meta.universe) || !Array.isArray(contexts)) {
    throw new Error("Hyperliquid не отдал котировки спота: нет universe или contexts");
  }

  const priceByPair = new Map<string, number>();
  for (const item of contexts as HyperliquidPairContext[]) {
    const price = usablePriceText(item.markPx) ?? usablePriceText(item.midPx);
    if (typeof item.coin === "string" && price !== undefined) {
      priceByPair.set(item.coin, price);
    }
  }

  const prices = new Map<number, number>();
  const canonical = new Set<number>();
  for (const pair of meta.universe as HyperliquidPair[]) {
    if (!Array.isArray(pair.tokens) || typeof pair.name !== "string") {
      continue;
    }
    const [base, quote] = pair.tokens as unknown[];
    if (typeof base !== "number" || quote !== HYPERLIQUID_USDC_INDEX) {
      continue;
    }
    const price = priceByPair.get(pair.name);
    if (price === undefined || canonical.has(base)) {
      continue;
    }
    prices.set(base, price);
    if (pair.isCanonical === true) {
      canonical.add(base);
    }
  }
  return prices;
}

/** Котировка из строки, если она конечна и больше нуля. */
function usablePriceText(value: unknown): number | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  const price = Number(value);
  return Number.isFinite(price) && price > 0 ? price : undefined;
}

/**
 * Актив, которым обеспечен перп-счёт. Спрашивается у площадки, а не берётся
 * за USDC: `meta` отдаёт `collateralToken` — ИНДЕКС спотового Актива, — и у
 * главного перп-декса это 0, то есть USDC, а у дексов HIP-3 бывает другой.
 * У Felix, например, обеспечение в USDH. Захардкоженный USDC показал бы там
 * чужой Актив по чужой цене и не упал бы при этом.
 *
 * Ключ отдельный от спотового: леджеры спота и перпов разные, и один Адрес
 * приезжает из них двумя записями — ровно как две карточки на дашборде
 * Hyperliquid. Базовый актив у них общий, поэтому в разрезе они складываются.
 *
 * Число знаков — weiDecimals того же Актива в споте: equity приходит
 * десятичной строкой, и на меньшем числе дробная часть срезалась бы молча.
 */
async function hyperliquidCollateral(
  context: ReadContext,
  tokens: Map<number, HyperliquidSpotToken>,
  stableSymbols: string[],
): Promise<Asset> {
  const meta = (await hyperliquidInfo({ type: "meta" }, context)) as {
    collateralToken?: unknown;
  };
  const index = meta.collateralToken;
  if (typeof index !== "number") {
    throw new Error("Hyperliquid не отдал Актив обеспечения перп-счёта: в meta нет collateralToken");
  }

  const token = tokens.get(index);
  // Неопознанный индекс — это неизвестный Актив, а не повод подставить USDC:
  // подстановка показала бы чужой Актив по чужой цене при полном Снимке.
  if (token === undefined) {
    throw new Error(`Hyperliquid не отдал описание Актива обеспечения с индексом ${index}`);
  }

  const coinId = HYPERLIQUID_COIN_IDS[token.name];
  const base = PERP_BASE_ASSETS[token.name];
  return {
    key: `hyperliquid:perp:${token.name}`,
    symbol: token.name,
    decimals: token.decimals,
    stable: isDeclaredStable(stableSymbols, token.name),
    ...(base === undefined ? {} : { base }),
    price: coinId === undefined ? { kind: "unknown" } : { kind: "coin", id: coinId },
  };
}

/**
 * Средства владельца на Hyperliquid по EVM-Адресам, без ключей: спотовые
 * остатки плюс equity перп-счёта. Обеспечение под позициями считается
 * Холдингом симметрично Lighter (ADR-0004); сами открытые позиции, плечо
 * и фандинг Холдингами не являются и не читаются.
 *
 * Адреса берутся те, которые владелец указал для перп-дексов, а если
 * не указал — все EVM-Адреса: счёт здесь обычно привязан к одному Адресу,
 * поэтому явное указание экономит запросы, а перебор остаётся безопасным
 * умолчанием. Адрес без счёта отвечает нулём Холдингов, а не отказом.
 *
 * Ключ Актива несёт в себе Источник: у одного и того же USDC на Hyperliquid
 * восемь знаков, а в Сетях шесть, и складывать такие bigint напрямую нельзя.
 */
function hyperliquidSource(addresses: WatchedAddress[], stableSymbols: string[]): Source {
  return {
    id: "hyperliquid",
    title: SOURCE_TITLES.hyperliquid,
    kind: "perp-dex",
    read: async (context): Promise<Reading[]> => {
      const readings: Reading[] = [];
      // Описания Активов, Актив обеспечения и котировки спота общие на все
      // Адреса: запрашиваются лениво и однажды. Котировки — только когда
      // встретился Актив вне таблицы CoinGecko.
      let tokens: Map<number, HyperliquidSpotToken> | undefined;
      let collateral: Asset | undefined;
      let spotPrices: Map<number, number> | undefined;

      for (const entry of addresses) {
        const address = entry.address;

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
        if (!isZeroText(accountValue)) {
          collateral ??= await hyperliquidCollateral(
            context,
            (tokens ??= await hyperliquidTokens(context)),
            stableSymbols,
          );
          const perpAmount = toMinorUnitsFromText(accountValue, collateral.decimals);
          if (perpAmount > 0n) {
            readings.push({
              asset: collateral,
              amount: perpAmount,
              address,
              wallet: entry.wallet,
              account: "перп",
            });
          }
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
          continue;
        }

        tokens ??= await hyperliquidTokens(context);

        for (const balance of state.balances as HyperliquidBalance[]) {
          const { coin, token, total } = balance;
          if (typeof coin !== "string" || typeof token !== "number" || typeof total !== "string") {
            throw new Error("Hyperliquid отдал спотовый остаток без coin, token или total");
          }

          // Нулевой остаток в Снимок всё равно не попадёт — описание не нужно.
          if (isZeroText(total)) {
            continue;
          }

          const decimals = tokens.get(token)?.decimals;
          // Без числа знаков количество не привести. Подставить привычные
          // восемнадцать или пропустить Актив — оба варианта тихо искажают сумму.
          if (decimals === undefined) {
            throw new Error(`Hyperliquid не отдал weiDecimals Актива ${coin}`);
          }

          const coinId = HYPERLIQUID_COIN_IDS[coin];
          let price: PriceRef = { kind: "unknown" };
          if (coinId !== undefined) {
            price = { kind: "coin", id: coinId };
          } else {
            // Неудача с котировками — не отказ Источника: остатки прочитаны,
            // а Актив без цены виден в unpricedAssets, как и при отказе
            // источника цен.
            try {
              spotPrices ??= await hyperliquidSpotPrices(context);
            } catch {
              spotPrices ??= new Map();
            }
            const priceUsd = spotPrices.get(token);
            if (priceUsd !== undefined) {
              price = { kind: "fixed", priceUsd, venue: "Hyperliquid" };
            }
          }

          const base = PERP_BASE_ASSETS[coin];
          readings.push({
            asset: {
              key: `hyperliquid:${coin}`,
              symbol: coin,
              decimals,
              stable: isDeclaredStable(stableSymbols, coin),
              ...(base === undefined ? {} : { base }),
              price,
            },
            // total приходит в человеческих единицах, а не в минимальных.
            amount: toMinorUnitsFromText(total, decimals),
            address,
            wallet: entry.wallet,
            account: "спот",
          });
        }
      }

      // Актив с нулевым остатком в Снимок не попадает.
      return readings.filter((reading) => reading.amount > 0n);
    },
  };
}

// ─────────── Lighter ───────────

/**
 * Деплой Lighter. Код у деплоев общий, а биржи разные: свои аккаунты, свои
 * номера Активов и своя маржа. Поэтому деплой — параметр одного Источника,
 * а не копия: формат ответа меняется у обоих сразу и чинится в одном месте.
 */
type LighterDeployment = { id: "lighter" | "lighter-rh"; title: string; api: string };

const LIGHTER: LighterDeployment = {
  id: "lighter",
  title: "Lighter",
  api: "https://mainnet.zklighter.elliot.ai/api/v1",
};

/**
 * Lighter для Robinhood Chain: перпы Robinhood Wallet. Формат API тот же,
 * маржа — USDG, залогом бывают токенизированные акции (проверено живыми
 * запросами 2026-11-19).
 */
const LIGHTER_ROBINHOOD: LighterDeployment = {
  id: "lighter-rh",
  title: "Lighter Robinhood",
  api: "https://api.rh.lighter.xyz/api/v1",
};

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
  deployment: LighterDeployment,
  address: string,
  context: ReadContext,
): Promise<LighterAccount[] | undefined> {
  let response: unknown;
  try {
    response = await context.transport(
      `${deployment.api}/account?by=l1_address&value=${encodeURIComponent(address)}`,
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
    throw new Error(`${deployment.title} не отдал список аккаунтов Адреса`);
  }
  return accounts as LighterAccount[];
}

/** Число знаков и цена Активов Lighter: публичный эндпоинт, ключей не требует. */
async function lighterDetails(
  deployment: LighterDeployment,
  context: ReadContext,
): Promise<Map<number, LighterDetail>> {
  const response = (await context.transport(`${deployment.api}/assetDetails`, {
    signal: context.signal,
  })) as { asset_details?: unknown };

  if (!Array.isArray(response.asset_details)) {
    throw new Error(`${deployment.title} не отдал описания Активов: в ответе нет asset_details`);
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
      price:
        Number.isFinite(priceUsd) && priceUsd > 0
          ? { kind: "fixed", priceUsd, venue: deployment.title }
          : { kind: "unknown" },
    });
  }
  return details;
}

/** Строковое поле остатка. Отсутствие поля — не ноль, а неразобранный ответ. */
function lighterField(
  deployment: LighterDeployment,
  value: unknown,
  decimals: number,
  symbol: string,
): bigint {
  if (typeof value !== "string") {
    throw new Error(`${deployment.title} отдал остаток Актива ${symbol} без одной из частей`);
  }
  return toMinorUnitsFromText(value, decimals);
}

/**
 * Спот Lighter по EVM-Адресам владельца, без ключей.
 *
 * Количество складывается по assets, а не по collateral, total_asset_value
 * и available_balance: те три поля показывают только маржинальную часть,
 * и на живом аккаунте честная сумма расходится с ними в разы.
 *
 * Количество Актива — свободный остаток плюс заблокированный плюс маржинальный:
 * маржа лежит на Источнике и принадлежит владельцу. Сами позиции — плечо,
 * нереализованный PnL и фандинг — не читаются и в Снимок не входят.
 *
 * Адреса берутся те, которые владелец указал для перп-дексов, а если
 * не указал — все EVM-Адреса. Остатки складываются в пределах ОДНОГО Адреса:
 * общая копилка на все Адреса потеряла бы, где лежат деньги.
 */
function lighterSource(
  deployment: LighterDeployment,
  addresses: WatchedAddress[],
  stableSymbols: string[],
): Source {
  return {
    id: deployment.id,
    title: deployment.title,
    kind: "perp-dex",
    read: async (context): Promise<Reading[]> => {
      const readings: Reading[] = [];
      // Описания Активов общие на все Адреса: запрашиваются лениво и однажды.
      let details: Map<number, LighterDetail> | undefined;

      for (const entry of addresses) {
        const accounts = await lighterAccounts(deployment, entry.address, context);
        // Адреса нет на Lighter — успех с нулём Холдингов. Описания Активов
        // при этом не нужны, и второй запрос не выполняется.
        if (accounts === undefined) {
          continue;
        }

        const known = (details ??= await lighterDetails(deployment, context));

        // Один L1-Адрес отвечает нескольким аккаунтам: мастер плюс субаккаунты,
        // у каждого свои остатки. Взять accounts[0] значило бы занизить сумму
        // на все субаккаунты сразу.
        const amounts = new Map<number, bigint>();
        for (const account of accounts) {
          if (!Array.isArray(account.assets)) {
            throw new Error(`${deployment.title} отдал аккаунт без списка Активов`);
          }
          for (const asset of account.assets as LighterAsset[]) {
            const id = asset.asset_id;
            if (typeof id !== "number") {
              throw new Error(`${deployment.title} отдал остаток без asset_id`);
            }
            // Барьер до проверки на нуль, а не после: isZeroText считает
            // нулём любое не-строковое значение, и без него смена
            // сериализации на числа JSON молча убрала бы из суммы весь
            // остаток при формально полном Снимке. У Hyperliquid такой
            // барьер стоит на том же месте и по той же причине.
            for (const part of [asset.balance, asset.locked_balance, asset.margin_balance]) {
              if (typeof part !== "string") {
                throw new Error(`${deployment.title} отдал остаток Актива ${id} не строкой`);
              }
            }
            // Нулевая запись в Снимок всё равно не попадёт — описание не нужно.
            if (
              isZeroText(asset.balance) &&
              isZeroText(asset.locked_balance) &&
              isZeroText(asset.margin_balance)
            ) {
              continue;
            }

            const detail = known.get(id);
            // Без числа знаков количество не привести, а пропуск Актива занизил бы
            // сумму молча — при формально полном Снимке.
            if (detail === undefined) {
              throw new Error(`${deployment.title} не отдал описание Актива с asset_id ${id}`);
            }
            const amount =
              lighterField(deployment, asset.balance, detail.decimals, detail.symbol) +
              lighterField(deployment, asset.locked_balance, detail.decimals, detail.symbol) +
              lighterField(deployment, asset.margin_balance, detail.decimals, detail.symbol);
            amounts.set(id, (amounts.get(id) ?? 0n) + amount);
          }
        }

        for (const [id, amount] of amounts) {
          // Актив с нулевым остатком в Снимок не попадает.
          if (amount <= 0n) {
            continue;
          }
          const detail = known.get(id)!;
          const base = PERP_BASE_ASSETS[detail.symbol];
          readings.push({
            asset: {
              // Ключ несёт Источник: число знаков одного и того же Актива
              // на Lighter и в Сетях разное, складывать bigint напрямую нельзя.
              // Деплой в ключе по той же причине: NVDA на двух биржах Lighter —
              // разные деньги с разными номерами Активов.
              key: `${deployment.id}:${detail.symbol}`,
              symbol: detail.symbol,
              decimals: detail.decimals,
              stable: isDeclaredStable(stableSymbols, detail.symbol),
              ...(base === undefined ? {} : { base }),
              price: detail.price,
            },
            amount,
            address: entry.address,
            wallet: entry.wallet,
          });
        }
      }

      return readings;
    },
  };
}

/**
 * Адреса, по которым читаются перп-дексы: указанные владельцем явно, а если
 * он их не указал — все EVM-Адреса.
 *
 * Явный список — это выбор среди объявленных EVM-Адресов, поэтому ярлык
 * Кошелька здесь не переобъявляется, а берётся у одноимённого Адреса: иначе
 * один и тот же Кошелёк назывался бы в конфигурации дважды и мог бы разъехаться.
 * Регистр записи EVM-адреса незначащий — он контрольная сумма, а не часть
 * Адреса, поэтому сверка регистронезависима.
 */
/**
 * Повторённый Адрес удвоил бы деньги при формально полном Снимке: до появления
 * списков этот класс ошибки был невозможен по типу, а списки его создали.
 * Тождественность своя в каждом семействе: у EVM регистр — это контрольная
 * сумма, а один TON-Адрес пишется тремя разными строками.
 */
function dedupeAddresses(entries: WatchedAddress[], family: Family): WatchedAddress[] {
  const seen = new Set<string>();
  const unique: WatchedAddress[] = [];
  for (const entry of entries) {
    // Тождественность берётся ТА ЖЕ, которой Список отбивает повтор при
    // заведении. Своя копия правила здесь однажды уже разъехалась: сравнение
    // сырых строк пропускало один Адрес Tron в двух записях, base58 и hex,
    // и деньги считались дважды при чистой Полноте.
    const key = addressIdentity(family, entry.address);
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    unique.push(entry);
  }
  return unique;
}

/**
 * Источник, объявленный владельцем, но опрашивать который не о ком.
 * Молча выбросить его нельзя: средства на нём просто исчезли бы из суммы
 * при пустой Полноте. Поэтому он честно попадает в число не ответивших.
 */
function misconfiguredSource(id: string, title: string, kind: SourceKind, reason: string): Source {
  return {
    id,
    title,
    kind,
    retriesInternally: true,
    read: () => Promise.reject(new Error(reason)),
  };
}

function perpDexAddresses(config: Config): WatchedAddress[] {
  const declared = config.perpDexes?.addresses;
  // Дедупликация нужна ОБЕИМ веткам. Эта — рабочая по умолчанию: явный
  // список появляется, только когда владелец отметил хоть один Адрес галкой.
  if (declared === undefined) {
    return dedupeAddresses(config.evmAddresses, "evm");
  }
  return dedupeAddresses(
    declared.map((address) => {
    const known = config.evmAddresses.find(
      (entry) => entry.address.toLowerCase() === address.toLowerCase(),
    );
    // Адрес, не объявленный среди EVM-Адресов, всё равно читается: счёт
    // на перп-дексе бывает привязан к Адресу, на котором он-чейн ничего
    // не лежит. Ярлыка Кошелька у такого Адреса просто нет.
      return known ?? { address };
    }),
    "evm",
  );
}

/**
 * Разворачивает конфигурацию в список Источников. Подсчёт Портфеля —
 * это обход этого списка: новый вид Источника добавляется сюда и не
 * трогает существующие.
 *
 * Число Источников не зависит от числа Адресов: Источник остаётся один
 * на Сеть и читает все её Адреса сразу. Поэтому недоступность узла даёт одну
 * запись в Полноте на Сеть, а не по одной на Адрес, и разрез по Источнику
 * не растёт в разы от того, что владелец завёл ещё один Кошелёк.
 */
/**
 * Названия Источников, не зависящих от конфигурации. Таблицей, а не литералами
 * по месту: подпись Источника нужна и там, где сам Источник не собирается, —
 * при чтении истории, — и расходиться эти два написания не должны.
 *
 * Сетей здесь нет: их названия живут в справочнике Активов вместе с узлами.
 */
export const SOURCE_TITLES = {
  bitcoin: "Bitcoin",
  tron: "Tron",
  solana: "Solana",
  ton: "TON",
  bybit: "Bybit",
  hyperliquid: "Hyperliquid",
  lighter: LIGHTER.title,
  "lighter-rh": LIGHTER_ROBINHOOD.title,
} as const satisfies Record<string, string>;

/**
 * Названия ВСЕХ Источников, которые приложение знает, включая выключенные
 * у этого владельца. Отличается от `listSources` тем, что ничего не требует:
 * ни Адресов, ни ключей площадок. Чтение истории подписывает ими Холдинги
 * и ради подписи не расшифровывает секрет биржи.
 */
export function sourceTitles(config: Config): Map<string, string> {
  const titles = new Map<string, string>(Object.entries(SOURCE_TITLES));
  for (const network of config.networks) titles.set(network.id, network.title);
  return titles;
}

export function listSources(config: Config): Source[] {
  // Пустой список Адресов означает выключенное семейство: EVM-Сети не
  // спрашиваются вовсе и Полнота от этого не страдает. Один Адрес объявлен
  // однократно и читается во всех включённых Сетях.
  const sources: Source[] =
    config.evmAddresses.length === 0
      ? []
      : config.networks
          .filter((network) => network.enabled !== false)
          .map((network) => evmSource(network, dedupeAddresses(config.evmAddresses, "evm")));

  // Пустой список Адресов означает выключенный Источник: его нет в списке вовсе,
  // поэтому blockstream не спрашивается и Полнота от этого не страдает.
  const bitcoinAddresses = config.bitcoinAddresses ?? [];
  if (bitcoinAddresses.length > 0) {
    sources.push(bitcoinSource(dedupeAddresses(bitcoinAddresses, "bitcoin")));
  }

  // Пустой список Адресов означает выключенный Источник: TronGrid не
  // спрашивается вовсе и Полнота от этого не страдает. Адреса здесь свои:
  // Tron не EVM-Сеть, и EVM-Адреса ей не подходят.
  const tronAddresses = config.tronAddresses ?? [];
  if (tronAddresses.length > 0) {
    sources.push(tronSource(dedupeAddresses(tronAddresses, "tron"), config.tronTokens ?? []));
  }

  // Пустой список Адресов означает выключенный Источник: узел Solana не
  // спрашивается вовсе и Полнота от этого не страдает. Адреса здесь свои:
  // Solana не EVM-Сеть, и EVM-Адреса ей не подходят.
  const solanaAddresses = config.solanaAddresses ?? [];
  if (solanaAddresses.length > 0) {
    sources.push(solanaSource(dedupeAddresses(solanaAddresses, "solana"), config.solanaTokens ?? []));
  }

  // Пустой список Адресов означает выключенный Источник: toncenter не
  // спрашивается вовсе и Полнота от этого не страдает. Адреса здесь свои:
  // TON не EVM-Сеть, и EVM-Адреса ей не подходят.
  const tonAddresses = config.tonAddresses ?? [];
  if (tonAddresses.length > 0) {
    sources.push(tonSource(dedupeAddresses(tonAddresses, "ton"), config.tonTokens ?? []));
  }

  // Ручные остатки живут в браузере (ADR-0015) и приходят сюда из него:
  // их Источники ничего не спрашивают в сети.
  sources.push(...manualSources(config.manualHoldings ?? []));

  // Адреса у биржи нет вовсе — это не он-чейн Источник, и списки Адресов
  // его не касаются. Ключ Bybit включает настоящую интеграцию, а не ручной
  // ввод: без ключа и без ручных остатков Источника нет вовсе, поэтому он
  // не может оказаться и среди не ответивших.
  if (config.bybit !== undefined) {
    sources.push(bybitKeySource(config.bybit, config.stableSymbols ?? []));
  }

  // Перп-дексы читаются по EVM-Адресам и без ключей. Невключённого
  // Источника нет в списке вовсе. Нет ни одного EVM-Адреса и явного списка
  // в файле — спрашивать не о ком, как и Сетям: Источников нет, Полнота цела.
  // А вот явный, но опустевший список Адресов молча пропасть не должен:
  // Источник честно попадает в число не ответивших, иначе средства на нём
  // исчезли бы из суммы при пустой Полноте.
  const perpAddresses = perpDexAddresses(config);
  if (perpAddresses.length === 0 && config.perpDexes?.addresses === undefined) {
    return sources;
  }
  const noPerpAddresses =
    "Источник включён в конфигурации, но не задан ни один EVM-Адрес для него";
  if (config.perpDexes?.hyperliquid === true) {
    sources.push(
      perpAddresses.length > 0
        ? hyperliquidSource(perpAddresses, config.stableSymbols ?? [])
        : misconfiguredSource("hyperliquid", SOURCE_TITLES.hyperliquid, "perp-dex", noPerpAddresses),
    );
  }
  if (config.perpDexes?.lighter === true) {
    sources.push(
      perpAddresses.length > 0
        ? lighterSource(LIGHTER, perpAddresses, config.stableSymbols ?? [])
        : misconfiguredSource("lighter", SOURCE_TITLES.lighter, "perp-dex", noPerpAddresses),
    );
  }
  if (config.perpDexes?.["lighter-rh"] === true) {
    sources.push(
      perpAddresses.length > 0
        ? lighterSource(LIGHTER_ROBINHOOD, perpAddresses, config.stableSymbols ?? [])
        : misconfiguredSource(
            "lighter-rh",
            SOURCE_TITLES["lighter-rh"],
            "perp-dex",
            noPerpAddresses,
          ),
    );
  }

  return sources;
}
