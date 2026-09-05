import { toDecimalText } from "@crypto-tracker/domain/decimal";
import type { AmountChange, Comparison, SnapshotDiff, ValueChange } from "@crypto-tracker/domain/diff";
import type { Holding, Snapshot } from "@crypto-tracker/domain/types";

/**
 * Снимок и Дифф по проводам.
 *
 * Причина отдельного слоя одна: количества в домене — `bigint`
 * в минимальных единицах (ADR-0003), а `JSON.stringify` на `bigint`
 * бросает исключение. Молчаливого приведения к числу с плавающей точкой
 * здесь быть не должно: восемнадцать знаков не помещаются в IEEE-754,
 * и остаток исказился бы ровно там, где его показывают владельцу.
 *
 * Поэтому количество едет точной десятичной строкой вместе с числом знаков.
 * Клиент восстанавливает `bigint` обратным преобразованием (`toDecimalText`
 * ↔ `toMinorUnitsFromText`) — той же парой функций домена, без второго
 * правила разбора.
 *
 * Стоимость и цена едут числами: они и в домене числа, потому что цена
 * известна с точностью источника, а не абсолютно.
 */

/** Количество: точная десятичная запись плюс масштаб, в котором оно считалось. */
export type WireAmount = {
  /** Точная десятичная запись, без потерь. */
  decimal: string;
  /** Число знаков Актива: с ним строка обратимо превращается в `bigint`. */
  decimals: number;
};

export type WireAsset = {
  key: string;
  symbol: string;
  decimals: number;
  stable: boolean;
};

export type WireHolding = {
  sourceId: string;
  sourceTitle: string;
  sourceKind: string;
  address?: string;
  wallet?: string;
  account?: string;
  asset: WireAsset;
  amount: WireAmount;
  priceUsd?: number;
  valueUsd?: number;
};

/**
 * Снимок самодостаточен: несёт время, состав и всё, чего в нём не хватает.
 * Клиент, показавший сумму без Полноты, показал бы просадку не ответившего
 * Источника как убыль владельца.
 */
export type WireSnapshot = {
  /** ISO-8601. Время едет вместе с числами и от них не отделяется. */
  at: string;
  totalValueUsd: number;
  holdings: WireHolding[];
  unavailableSources: { sourceId: string; title: string; reason: string }[];
  unpricedAssets: string[];
  venuePricedAssets: string[];
  priceFailures: { what: string; reason: string }[];
};

export function toWireSnapshot(snapshot: Snapshot): WireSnapshot {
  return {
    at: snapshot.at.toISOString(),
    totalValueUsd: snapshot.totalValueUsd,
    holdings: snapshot.holdings.map(toWireHolding),
    unavailableSources: snapshot.unavailableSources.map((source) => ({
      sourceId: source.sourceId,
      title: source.title,
      reason: source.reason,
    })),
    unpricedAssets: snapshot.unpricedAssets,
    venuePricedAssets: snapshot.venuePricedAssets,
    priceFailures: snapshot.priceFailures.map((failure) => ({
      what: failure.what,
      reason: failure.reason,
    })),
  };
}

function toWireHolding(holding: Holding): WireHolding {
  return {
    sourceId: holding.sourceId,
    sourceTitle: holding.sourceTitle,
    sourceKind: holding.sourceKind,
    ...(holding.address === undefined ? {} : { address: holding.address }),
    ...(holding.wallet === undefined ? {} : { wallet: holding.wallet }),
    ...(holding.account === undefined ? {} : { account: holding.account }),
    asset: {
      key: holding.asset.key,
      symbol: holding.asset.symbol,
      decimals: holding.asset.decimals,
      stable: holding.asset.stable,
    },
    amount: wireAmount(holding.amount, holding.asset.decimals),
    ...(holding.priceUsd === undefined ? {} : { priceUsd: holding.priceUsd }),
    ...(holding.valueUsd === undefined ? {} : { valueUsd: holding.valueUsd }),
  };
}

function wireAmount(amount: bigint, decimals: number): WireAmount {
  return { decimal: toDecimalText(amount, decimals), decimals };
}

// ─────────── Дифф ───────────

export type WireAmountChange = {
  decimals: number;
  baseline: string;
  snapshot: string;
  change: string;
};

/** Разбор случая сохраняется и по проводам: «сравнить не с чем» — не нули. */
export type WireDiff =
  | { kind: "no-baseline"; at: string }
  | (Omit<Comparison, "at" | "baselineAt" | "assets" | "enteredMeasurement" | "leftMeasurement"> & {
      at: string;
      baselineAt: string;
      assets: (Omit<Comparison["assets"][number], "amount"> & { amount: WireAmountChange })[];
      enteredMeasurement: WireMeasurementEntry[];
      leftMeasurement: WireMeasurementEntry[];
    });

export type WireMeasurementEntry = Omit<
  Comparison["enteredMeasurement"][number],
  "amount"
> & { amount: WireAmountChange };

export function toWireDiff(diff: SnapshotDiff): WireDiff {
  if (diff.kind === "no-baseline") {
    return { kind: "no-baseline", at: diff.at.toISOString() };
  }

  return {
    ...diff,
    at: diff.at.toISOString(),
    baselineAt: diff.baselineAt.toISOString(),
    assets: diff.assets.map((asset) => ({ ...asset, amount: wireAmountChange(asset.amount) })),
    enteredMeasurement: diff.enteredMeasurement.map(wireMeasurementEntry),
    leftMeasurement: diff.leftMeasurement.map(wireMeasurementEntry),
  };
}

function wireMeasurementEntry(
  entry: Comparison["enteredMeasurement"][number],
): WireMeasurementEntry {
  return { ...entry, amount: wireAmountChange(entry.amount) };
}

function wireAmountChange(amount: AmountChange): WireAmountChange {
  return {
    decimals: amount.decimals,
    baseline: toDecimalText(amount.baseline, amount.decimals),
    snapshot: toDecimalText(amount.snapshot, amount.decimals),
    change: toDecimalText(amount.change, amount.decimals),
  };
}

/**
 * Проверка на этапе типов: денежная часть Диффа едет как есть, числами.
 * Появится в ней `bigint` — сборка сломается здесь, а не в рантайме
 * на `JSON.stringify`.
 */
type MoneyIsPlainNumbers = ValueChange extends Record<string, number> ? true : never;
const _moneyIsPlainNumbers: MoneyIsPlainNumbers = true;
void _moneyIsPlainNumbers;
