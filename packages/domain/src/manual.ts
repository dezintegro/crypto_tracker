import { toDecimalText, toMinorUnitsFromText } from "./decimal";
import type { Asset } from "./types";

/**
 * Ручные остатки — то, чего нет на Адресах из Списка: доллары в кассе или
 * активы на бирже, введённые владельцем руками. Живут в браузере рядом со
 * Списком (ADR-0015), а не в личной конфигурации сборки.
 *
 * Два вида записи:
 * - доллары: цена известна без запроса и равна единице, Базовая валюта —
 *   доллар, поэтому сумма не зависит от сети и лимитов источников цен;
 * - Актив из небольшого справочника: количество хранится точной десятичной
 *   строкой и оценивается тем же путём, что и остальные Холдинги.
 *
 * Произвольный тикер не принимается: symbol не задаёт котировку (ADR-0006),
 * а неизвестный тикер вёл бы к молча неверной сумме.
 */

/** Доллары ручного ввода: минимальная единица — цент, цена известна без запроса. */
export const MANUAL_USD_ASSET: Asset = {
  key: "usd",
  symbol: "USD",
  decimals: 2,
  stable: true,
  price: { kind: "fixed", priceUsd: 1 },
};

function manualAsset(
  key: string,
  symbol: string,
  decimals: number,
  stable: boolean,
  coin: string,
  base?: string,
): Asset {
  return {
    key,
    symbol,
    decimals,
    stable,
    ...(base === undefined ? {} : { base }),
    price: { kind: "coin", id: coin },
  };
}

const MANUAL_ASSET_CATALOG = {
  btc: {
    title: "Bitcoin",
    asset: manualAsset("coin:bitcoin", "BTC", 8, false, "bitcoin", "BTC"),
  },
  eth: {
    title: "Ethereum",
    asset: manualAsset("coin:ethereum", "ETH", 18, false, "ethereum", "ETH"),
  },
  usdt: {
    title: "Tether",
    asset: manualAsset("manual:usdt", "USDT", 6, true, "tether", "USDT"),
  },
  usdc: {
    title: "USD Coin",
    asset: manualAsset("manual:usdc", "USDC", 6, true, "usd-coin", "USDC"),
  },
  usde: {
    title: "Ethena USDe",
    asset: manualAsset("manual:usde", "USDe", 18, true, "ethena-usde", "USDe"),
  },
  sol: {
    title: "Solana",
    asset: manualAsset("coin:solana", "SOL", 9, false, "solana", "SOL"),
  },
  ton: {
    title: "Toncoin",
    asset: manualAsset("coin:the-open-network", "TON", 9, false, "the-open-network", "TON"),
  },
  bnb: {
    title: "BNB",
    asset: manualAsset("coin:binancecoin", "BNB", 18, false, "binancecoin", "BNB"),
  },
  trx: {
    title: "TRON",
    asset: manualAsset("coin:tron", "TRX", 6, false, "tron", "TRX"),
  },
  hype: {
    title: "Hyperliquid",
    asset: manualAsset("coin:hyperliquid", "HYPE", 18, false, "hyperliquid", "HYPE"),
  },
} as const;

export type ManualAssetId = keyof typeof MANUAL_ASSET_CATALOG;

export const MANUAL_ASSET_OPTIONS: ReadonlyArray<{
  id: ManualAssetId;
  title: string;
  symbol: string;
}> = (Object.keys(MANUAL_ASSET_CATALOG) as ManualAssetId[]).map((id) => ({
  id,
  title: MANUAL_ASSET_CATALOG[id].title,
  symbol: MANUAL_ASSET_CATALOG[id].asset.symbol,
}));

export function manualAssetOf(id: ManualAssetId): Asset {
  return MANUAL_ASSET_CATALOG[id].asset;
}

export function isManualAssetId(value: unknown): value is ManualAssetId {
  return typeof value === "string" && Object.prototype.hasOwnProperty.call(MANUAL_ASSET_CATALOG, value);
}

export type ManualHolding =
  | { id: string; source: string; kind: "usd"; amount: string }
  | { id: string; source: string; kind: "asset"; asset: ManualAssetId; amount: string };

export type ManualHoldingDraft =
  | { source: string; kind: "usd"; amount: string }
  | { source: string; kind: "asset"; asset: ManualAssetId; amount: string };

export type NewManualHolding =
  | { ok: true; list: ManualHolding[]; entry: ManualHolding }
  | { ok: false; reason: string };

export type ParsedManualAmount =
  | { ok: true; amount: bigint }
  | { ok: false; reason: string };

/**
 * Разбор суммы ручного ввода в минимальные единицы Актива.
 *
 * В отличие от количеств из сети лишние знаки после запятой здесь не
 * отбрасываются молча: владелец вписал число сам, и «0,1234567 BTC»
 * при восьми знаках должно сказать об ошибке, а не тихо потерять цифры.
 * Запятая принимается как десятичный разделитель — так пишут в русской
 * раскладке; пробелы внутри суммы считаются разделителями тысяч.
 */
export function parseManualAmount(text: string, decimals: number): ParsedManualAmount {
  const normalized = text.trim().replace(/\s+/g, "").replace(",", ".");
  if (normalized === "") {
    return { ok: false, reason: "Сумма не вписана" };
  }
  if (!/^\d+(\.\d+)?$/.test(normalized)) {
    return { ok: false, reason: "Сумма — положительное число, например 3000 или 0.25" };
  }
  const fraction = normalized.split(".")[1] ?? "";
  if (fraction.length > decimals) {
    return { ok: false, reason: `Не больше ${decimals} знаков после запятой` };
  }
  const amount = toMinorUnitsFromText(normalized, decimals);
  if (amount <= 0n) {
    return { ok: false, reason: "Сумма должна быть больше нуля" };
  }
  return { ok: true, amount };
}

export function normalizeManualDraft(
  draft: ManualHoldingDraft,
): { ok: true; value: ManualHoldingDraft } | { ok: false; reason: string } {
  const source = draft.source.trim().replace(/\s+/g, " ");
  if (source === "") {
    return { ok: false, reason: "Укажите источник — например, «Bybit» или «Наличные»" };
  }
  if (source.length > 60) {
    return { ok: false, reason: "Название источника длиннее 60 символов" };
  }

  if (draft.kind === "usd") {
    const parsed = parseManualAmount(draft.amount, MANUAL_USD_ASSET.decimals);
    if (!parsed.ok) {
      return { ok: false, reason: parsed.reason };
    }
    return {
      ok: true,
      value: {
        source,
        kind: "usd",
        amount: toDecimalText(parsed.amount, MANUAL_USD_ASSET.decimals),
      },
    };
  }

  if (!isManualAssetId(draft.asset)) {
    return { ok: false, reason: "Такого Актива нет в справочнике ручного ввода" };
  }
  const asset = manualAssetOf(draft.asset);
  const parsed = parseManualAmount(draft.amount, asset.decimals);
  if (!parsed.ok) {
    return { ok: false, reason: parsed.reason };
  }
  return {
    ok: true,
    value: {
      source,
      kind: "asset",
      asset: draft.asset,
      amount: toDecimalText(parsed.amount, asset.decimals),
    },
  };
}

/** Один Источник и один Актив — то, что нельзя завести дважды. */
export function manualHoldingIdentity(
  entry: Pick<ManualHolding, "source" | "kind"> & { asset?: ManualAssetId },
): string {
  return `${entry.source.trim()}|${entry.kind}|${entry.kind === "asset" ? entry.asset ?? "" : ""}`;
}

export function addManualHolding(
  holdings: ManualHolding[],
  draft: ManualHoldingDraft,
  id: string,
): NewManualHolding {
  if (id.trim() === "") {
    return { ok: false, reason: "Не удалось получить идентификатор ручного остатка" };
  }
  const checked = normalizeManualDraft(draft);
  if (!checked.ok) {
    return checked;
  }
  const entry: ManualHolding =
    checked.value.kind === "usd"
      ? { id, ...checked.value }
      : { id, ...checked.value };
  const identity = manualHoldingIdentity(entry);
  if (holdings.some((existing) => manualHoldingIdentity(existing) === identity)) {
    return { ok: false, reason: "Такой ручной остаток уже есть — уберите старый или измените сумму" };
  }
  return { ok: true, list: [...holdings, entry], entry };
}

export function removeManualHolding(holdings: ManualHolding[], id: string): ManualHolding[] {
  return holdings.filter((entry) => entry.id !== id);
}

/**
 * Слияние ручных остатков из ссылки с текущими: совпадение по источнику
 * и Активу заменяет сумму, новый источник/Актив прибавляется. Идентификатор
 * существующей записи сохраняется, чтобы не дёргать ключи строк в интерфейсе.
 */
export function mergeManualHoldings(
  into: ManualHolding[],
  from: ManualHolding[],
): { list: ManualHolding[]; added: number; replaced: number; replacedEntries: ManualHolding[] } {
  const list = [...into];
  let added = 0;
  let replaced = 0;
  const replacedEntries: ManualHolding[] = [];

  for (const incoming of from) {
    const identity = manualHoldingIdentity(incoming);
    const index = list.findIndex((existing) => manualHoldingIdentity(existing) === identity);
    if (index === -1) {
      list.push(incoming);
      added += 1;
    } else {
      const existing = list[index]!;
      list[index] = { ...incoming, id: existing.id };
      replaced += 1;
      replacedEntries.push(incoming);
    }
  }

  return { list, added, replaced, replacedEntries };
}

/** Какие записи ссылки заменят уже имеющиеся — для окна подтверждения. */
export function manualReplacements(
  current: ManualHolding[],
  incoming: ManualHolding[],
): ManualHolding[] {
  const identities = new Set(current.map((entry) => manualHoldingIdentity(entry)));
  return incoming.filter((entry) => identities.has(manualHoldingIdentity(entry)));
}

/**
 * Разбор записей из хранилища или ссылки. Нечитаемые записи не пропадают
 * молча: они возвращаются списком dropped.
 */
export function decodeManualHoldings(
  value: unknown,
): { list: ManualHolding[]; dropped: string[] } | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }
  const list: ManualHolding[] = [];
  const dropped: string[] = [];

  for (const item of value) {
    if (typeof item !== "object" || item === null || Array.isArray(item)) {
      dropped.push(describeManualDropped(item));
      continue;
    }
    const fields = item as Record<string, unknown>;
    const id = typeof fields["id"] === "string" ? fields["id"].trim() : "";
    const source = typeof fields["source"] === "string" ? fields["source"] : "";
    const amount = typeof fields["amount"] === "string" ? fields["amount"] : "";
    let draft: ManualHoldingDraft | undefined;
    if (fields["kind"] === "usd") {
      draft = { source, kind: "usd", amount };
    } else if (fields["kind"] === "asset" && isManualAssetId(fields["asset"])) {
      draft = { source, kind: "asset", asset: fields["asset"], amount };
    }
    if (id === "" || draft === undefined) {
      dropped.push(describeManualDropped(item));
      continue;
    }
    const checked = normalizeManualDraft(draft);
    if (!checked.ok) {
      dropped.push(describeManualDropped(item));
      continue;
    }
    const entry: ManualHolding =
      checked.value.kind === "usd"
        ? { id, ...checked.value }
        : { id, ...checked.value };
    list.push(entry);
  }

  return { list, dropped };
}

function describeManualDropped(item: unknown): string {
  return JSON.stringify(item) ?? String(item);
}

export function manualHoldingAmountText(entry: ManualHolding): string {
  if (entry.kind === "usd") {
    return `${entry.amount} $`;
  }
  return `${entry.amount} ${manualAssetOf(entry.asset).symbol}`;
}
