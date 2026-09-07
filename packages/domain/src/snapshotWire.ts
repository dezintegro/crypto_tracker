import { toDecimalText, toMinorUnitsFromText } from "./decimal";
import type {
  AddressChange,
  AmountChange,
  AssetChange,
  Comparison,
  MeasurementEntry,
  MeasurementReason,
  SideCompleteness,
  SnapshotDiff,
  SourceChange,
  StabilityChange,
  ValueChange,
} from "./diff";
import type { PriceSourceFailure } from "./prices";
import type { Asset, Holding, PriceRef, Snapshot, SourceKind, Unavailable } from "./types";

/**
 * Снимок и Дифф по проводам — обе стороны.
 *
 * Причина отдельного слоя одна: количества в домене — `bigint`
 * в минимальных единицах (ADR-0003), а `JSON.stringify` на `bigint`
 * бросает исключение. Молчаливого приведения к числу с плавающей точкой
 * здесь быть не должно: восемнадцать знаков не помещаются в IEEE-754,
 * и остаток исказился бы ровно там, где его показывают владельцу.
 *
 * Поэтому количество едет точной десятичной строкой вместе с числом знаков,
 * и круговой проход `домен → провода → домен` обязан быть ТОЧНЫМ до последней
 * минимальной единицы.
 *
 * Стоимость и цена едут числами: они и в домене числа, потому что цена
 * известна с точностью источника, а не абсолютно.
 *
 * ─────────── Почему запись и разбор лежат вместе, в домене ───────────
 *
 * Пишет сервер, читает браузер, и правило у них обязано быть одно. Разбор,
 * живущий во фронте, — это второе правило: оно расходится с первым молча
 * и ровно в тот день, когда в Снимок добавили поле. Здесь расхождение
 * ломает СБОРКУ, и вот чем именно:
 *
 * 1. Разбор идёт в два шага. Первый (`wire*`) читает `unknown` и возвращает
 *    проводной тип — литералом с объявленным типом возврата, поэтому
 *    пропавшее поле и лишнее поле оба ошибка компилятора, а не сюрприз
 *    на экране. Второй (`*Of`) превращает проводной тип в доменный, зная
 *    типы обеих сторон целиком.
 * 2. Обязательное поле держится самим типом возврата. Необязательное —
 *    нет: литерал без него по-прежнему годится, поэтому поле проехало бы
 *    молча и потерялось на проводах. Ровно так однажды потерялся Базовый
 *    актив. Поэтому запись и разбор Актива и Холдинга — записей, где живут
 *    деньги и их толкование, — сверяются с `Named`: каждое поле обязано быть
 *    НАЗВАНО, даже если значение его пустое.
 * 3. Обещание касается перечисленных полей, а не всего домена: состав
 *    проводных записей — намеренный выбор. Адрес контракта у токена, скажем,
 *    не едет вовсе (см. wireAssetOf), и сторожить его компилятору незачем.
 *
 * Разбор при этом никому не верит: ответ может прийти от старого сервера,
 * из проксирующего кэша или вовсе не быть Снимком. Непонятое поле называется
 * поимённо и разбор прекращается — половина Портфеля хуже честного отказа.
 */

/** Количество: точная десятичная запись плюс масштаб, в котором оно считалось. */
export type WireAmount = {
  /** Точная десятичная запись, без потерь. */
  decimal: string;
  /** Число знаков Актива: с ним строка обратимо превращается в `bigint`. */
  decimals: number;
};

/**
 * Актив по проводам — доменный Актив целиком: ключ, подпись, масштаб,
 * стабильность, привязка, Базовый актив и котировка.
 *
 * Так решено ПОСЛЕ того, как отвергнута обратная развилка: слать ключ
 * с подписью, а остальное доставать из справочника по ключу уже в браузере.
 * Цена того решения оказалась не в байтах, а в деньгах на экране. Активов
 * вне справочника на живом счёте большинство — монеты биржи и записи
 * перп-дексов приходят списком, которого мы не знаем заранее, — и по ключу
 * из справочника про них не достаётся ничего. Стабильность и Базовый актив
 * у них ставятся по символу при съёмке, и восстановление по ключу их теряло:
 * USDT с биржи показывался волатильным, а формы одной монеты разъезжались
 * по разным строкам разреза (ADR-0007).
 *
 * Заодно уходит и справочник из браузерного бандла (спека этапа 3), и риск,
 * что устаревшая копия таблиц у клиента спорит со свежей у сервера: Снимок
 * самодостаточен, как того требует спека этапа 2, и интерпретацию Актива
 * объявляет тот, кто его прочитал.
 *
 * Названная цена — байты: котировка и Базовый актив едут в каждом Холдинге
 * каждого Снимка, десятки лишних байт на строку. Против таблиц справочника
 * в бандле это дёшево.
 *
 * Псевдоним, а не отдельная запись полей: у Актива нет ни одного `bigint`,
 * поэтому по проводам он едет как есть, без превращения. Отдельная копия
 * полей была бы вторым описанием той же формы, расходящимся с первым молча;
 * при псевдониме новое поле Актива ломает СБОРКУ в обоих шагах разбора.
 */
export type WireAsset = Asset;

export type WireHolding = {
  sourceId: string;
  sourceTitle: string;
  /**
   * Вид Источника — доменное перечисление, а не свободная строка. Расширить
   * его до `string` значило бы переложить проверку на клиента, который
   * с неизвестным видом всё равно ничего не сделает: разрезу нужно знать,
   * он-чейн это или биржа.
   */
  sourceKind: SourceKind;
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
  unavailableSources: Unavailable[];
  unpricedAssets: string[];
  venuePricedAssets: string[];
  priceFailures: PriceSourceFailure[];
};

/**
 * Полнота перечисления полей: каждое поле записи обязано быть НАЗВАНО, даже
 * когда значение его пустое. Обязательные поля сторожит сам тип записи,
 * а пропущенное необязательное ошибкой не считается — и новое поле Актива
 * молча не доехало бы до экрана. Ровно так однажды потерялся Базовый актив.
 */
type Named<Wire> = { [Field in keyof Required<Wire>]: Wire[Field] | undefined };

/**
 * Запись из перечисленных полей. Пустые поля снимаются: `undefined` по JSON
 * не едет, и ключ без значения отличал бы объект, прошедший провода, от того
 * же объекта до них — то есть ломал бы сравнение кругового прохода.
 *
 * Приведение здесь одно и оно честное: у `Wire` необязательны ровно те поля,
 * которые сняты, — снимать нечего больше.
 */
function named<Wire extends object>(fields: Named<Wire>): Wire {
  const present = Object.entries(fields as Record<string, unknown>).filter(
    ([, value]) => value !== undefined,
  );
  return Object.fromEntries(present) as Wire;
}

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
  return named<WireHolding>({
    sourceId: holding.sourceId,
    sourceTitle: holding.sourceTitle,
    sourceKind: holding.sourceKind,
    address: holding.address,
    wallet: holding.wallet,
    account: holding.account,
    asset: wireAssetOf(holding.asset),
    amount: wireAmount(holding.amount, holding.asset.decimals),
    priceUsd: holding.priceUsd,
    valueUsd: holding.valueUsd,
  });
}

/**
 * Актив на провода — поле за полем, а не целиком объектом. Токен несёт сверх
 * Актива адрес контракта и стандарт, и они уехали бы в каждом Холдинге, ничего
 * не сообщая экрану: контракт, участвующий в тождественности Актива, и так
 * едет внутри котировки.
 */
function wireAssetOf(asset: Asset): WireAsset {
  return named<WireAsset>({
    key: asset.key,
    symbol: asset.symbol,
    decimals: asset.decimals,
    stable: asset.stable,
    pegged: asset.pegged,
    base: asset.base,
    price: asset.price,
  });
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
export type WireDiff = WireNoBaseline | WireComparison;

export type WireNoBaseline = { kind: "no-baseline"; at: string };

export type WireComparison = Omit<
  Comparison,
  "at" | "baselineAt" | "assets" | "enteredMeasurement" | "leftMeasurement"
> & {
  at: string;
  baselineAt: string;
  assets: WireAssetChange[];
  enteredMeasurement: WireMeasurementEntry[];
  leftMeasurement: WireMeasurementEntry[];
};

export type WireAssetChange = Omit<AssetChange, "amount"> & { amount: WireAmountChange };

export type WireMeasurementEntry = Omit<MeasurementEntry, "amount"> & { amount: WireAmountChange };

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

function wireMeasurementEntry(entry: MeasurementEntry): WireMeasurementEntry {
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

// ─────────── Разбор: провода → домен ───────────

/**
 * Ответ, который не разбирается. Названная ошибка с именем поля, а не
 * половина Портфеля: неполный Снимок, собранный из того, что удалось понять,
 * выглядит как деньги, которых нет.
 */
export class WireParseError extends Error {
  constructor(
    /** Путь до непонятого поля: «Снимок.holdings[3].amount.decimal». */
    readonly path: string,
    detail: string,
  ) {
    super(`Ответ сервера не разобран: ${path} — ${detail}`);
    this.name = "WireParseError";
  }
}

/** Ответ сервера — в доменный Снимок. Вход не проверен и доверия не имеет. */
export function fromWireSnapshot(raw: unknown): Snapshot {
  return snapshotOf(wireSnapshot(raw, "Снимок"));
}

/** Ответ сервера — в доменный Дифф. Разбор случая сохраняется (см. `WireDiff`). */
export function fromWireDiff(raw: unknown): SnapshotDiff {
  return diffOf(wireDiff(raw, "Дифф"));
}

// ─────────── Шаг второй: проводной тип → доменный ───────────

function snapshotOf(wire: WireSnapshot): Snapshot {
  return {
    at: new Date(wire.at),
    holdings: wire.holdings.map(holdingOf),
    totalValueUsd: wire.totalValueUsd,
    unavailableSources: wire.unavailableSources,
    unpricedAssets: wire.unpricedAssets,
    venuePricedAssets: wire.venuePricedAssets,
    priceFailures: wire.priceFailures,
  };
}

function holdingOf(wire: WireHolding): Holding {
  return {
    sourceId: wire.sourceId,
    sourceTitle: wire.sourceTitle,
    sourceKind: wire.sourceKind,
    address: wire.address,
    wallet: wire.wallet,
    account: wire.account,
    // Актив доехал целиком и толковать его нечем: справочник в браузер
    // не едет (см. WireAsset).
    asset: wire.asset,
    amount: amountOf(wire.amount),
    priceUsd: wire.priceUsd,
    valueUsd: wire.valueUsd,
  };
}

function diffOf(wire: WireDiff): SnapshotDiff {
  if (wire.kind === "no-baseline") {
    return { kind: "no-baseline", at: new Date(wire.at) };
  }

  return {
    ...wire,
    at: new Date(wire.at),
    baselineAt: new Date(wire.baselineAt),
    assets: wire.assets.map((asset) => ({ ...asset, amount: amountChangeOf(asset.amount) })),
    enteredMeasurement: wire.enteredMeasurement.map(measurementEntryOf),
    leftMeasurement: wire.leftMeasurement.map(measurementEntryOf),
  };
}

function measurementEntryOf(wire: WireMeasurementEntry): MeasurementEntry {
  return { ...wire, amount: amountChangeOf(wire.amount) };
}

/**
 * Количество обратно в минимальные единицы. Бросить здесь нечему: строка
 * и масштаб проверены первым шагом, а `toMinorUnitsFromText` разбирает
 * десятично, без плавающей точки на пути количества (ADR-0003).
 */
function amountOf(wire: WireAmount): bigint {
  return toMinorUnitsFromText(wire.decimal, wire.decimals);
}

function amountChangeOf(wire: WireAmountChange): AmountChange {
  return {
    decimals: wire.decimals,
    baseline: toMinorUnitsFromText(wire.baseline, wire.decimals),
    snapshot: toMinorUnitsFromText(wire.snapshot, wire.decimals),
    change: toMinorUnitsFromText(wire.change, wire.decimals),
  };
}

// ─────────── Шаг первый: unknown → проводной тип ───────────

function wireSnapshot(raw: unknown, path: string): WireSnapshot {
  const fields = object(raw, path);
  return {
    at: moment(fields.at, `${path}.at`),
    totalValueUsd: number(fields.totalValueUsd, `${path}.totalValueUsd`),
    holdings: each(fields.holdings, `${path}.holdings`, wireHolding),
    unavailableSources: each(fields.unavailableSources, `${path}.unavailableSources`, wireUnavailable),
    unpricedAssets: texts(fields.unpricedAssets, `${path}.unpricedAssets`),
    venuePricedAssets: texts(fields.venuePricedAssets, `${path}.venuePricedAssets`),
    priceFailures: each(fields.priceFailures, `${path}.priceFailures`, wirePriceFailure),
  };
}

function wireHolding(raw: unknown, path: string): WireHolding {
  const fields = object(raw, path);
  const asset = wireAsset(fields.asset, `${path}.asset`);
  const amount = wireAmountAt(fields.amount, `${path}.amount`);
  // Количество Холдинга лежит в минимальных единицах СВОЕГО Актива, и два
  // масштаба в одной записи означают, что прочитать его нельзя ни одним
  // из них: разойдясь на два порядка, остаток выглядел бы правдоподобно.
  if (asset.decimals !== amount.decimals) {
    throw new WireParseError(
      path,
      `масштаб количества (${amount.decimals}) не совпал с числом знаков Актива (${asset.decimals})`,
    );
  }
  return named<WireHolding>({
    sourceId: text(fields.sourceId, `${path}.sourceId`),
    sourceTitle: text(fields.sourceTitle, `${path}.sourceTitle`),
    sourceKind: oneOf(fields.sourceKind, `${path}.sourceKind`, SOURCE_KINDS),
    address: optionalText(fields.address, `${path}.address`),
    wallet: optionalText(fields.wallet, `${path}.wallet`),
    account: optionalText(fields.account, `${path}.account`),
    asset,
    amount,
    priceUsd: optionalNumber(fields.priceUsd, `${path}.priceUsd`),
    valueUsd: optionalNumber(fields.valueUsd, `${path}.valueUsd`),
  });
}

function wireAsset(raw: unknown, path: string): WireAsset {
  const fields = object(raw, path);
  return named<WireAsset>({
    key: text(fields.key, `${path}.key`),
    symbol: text(fields.symbol, `${path}.symbol`),
    decimals: scale(fields.decimals, `${path}.decimals`),
    stable: flag(fields.stable, `${path}.stable`),
    pegged: optionalFlag(fields.pegged, `${path}.pegged`),
    base: optionalText(fields.base, `${path}.base`),
    price: wirePrice(fields.price, `${path}.price`),
  });
}

/**
 * Котировка Актива. Разбирается по случаям, а не переписывается как есть:
 * у каждого случая свои поля, и «coin» без идентификатора — это Актив,
 * который в разрезе отождествится с чужим и покажет чужую цену.
 */
function wirePrice(raw: unknown, path: string): PriceRef {
  const fields = object(raw, path);
  const kind = oneOf(fields.kind, `${path}.kind`, PRICE_KINDS);
  switch (kind) {
    case "coin":
      return { kind, id: text(fields.id, `${path}.id`) };
    case "contract":
      return {
        kind,
        platform: text(fields.platform, `${path}.platform`),
        contract: text(fields.contract, `${path}.contract`),
      };
    case "fixed": {
      // Подпись площадки необязательна: цена бывает известна и без источника —
      // так у количества, уже выраженного в Базовой валюте.
      const venue = optionalText(fields.venue, `${path}.venue`);
      return {
        kind,
        priceUsd: number(fields.priceUsd, `${path}.priceUsd`),
        ...(venue === undefined ? {} : { venue }),
      };
    }
    case "unknown":
      return { kind };
  }
}

function wireAmountAt(raw: unknown, path: string): WireAmount {
  const fields = object(raw, path);
  const decimals = scale(fields.decimals, `${path}.decimals`);
  return { decimal: decimal(fields.decimal, decimals, `${path}.decimal`), decimals };
}

function wireUnavailable(raw: unknown, path: string): Unavailable {
  const fields = object(raw, path);
  return {
    sourceId: text(fields.sourceId, `${path}.sourceId`),
    title: text(fields.title, `${path}.title`),
    reason: text(fields.reason, `${path}.reason`),
  };
}

function wirePriceFailure(raw: unknown, path: string): PriceSourceFailure {
  const fields = object(raw, path);
  return {
    what: text(fields.what, `${path}.what`),
    reason: text(fields.reason, `${path}.reason`),
  };
}

function wireDiff(raw: unknown, path: string): WireDiff {
  const fields = object(raw, path);
  const kind = oneOf(fields.kind, `${path}.kind`, DIFF_KINDS);
  // Разбор случая — первое, что читается: «сравнить не с чем» и «не
  // изменилось» ответы разные, и нулей у первого нет вовсе.
  if (kind === "no-baseline") {
    return { kind, at: moment(fields.at, `${path}.at`) };
  }

  return {
    kind,
    at: moment(fields.at, `${path}.at`),
    baselineAt: moment(fields.baselineAt, `${path}.baselineAt`),
    spanMs: number(fields.spanMs, `${path}.spanMs`),
    total: wireValueChange(fields.total, `${path}.total`),
    assets: each(fields.assets, `${path}.assets`, wireAssetChange),
    enteredMeasurement: each(fields.enteredMeasurement, `${path}.enteredMeasurement`, wireMeasurementEntryAt),
    leftMeasurement: each(fields.leftMeasurement, `${path}.leftMeasurement`, wireMeasurementEntryAt),
    sources: each(fields.sources, `${path}.sources`, wireSourceChange),
    addresses: each(fields.addresses, `${path}.addresses`, wireAddressChange),
    stability: each(fields.stability, `${path}.stability`, wireStabilityChange),
    completeness: wireCompleteness(fields.completeness, `${path}.completeness`),
  };
}

function wireValueChange(raw: unknown, path: string): ValueChange {
  const fields = object(raw, path);
  return {
    baselineValueUsd: number(fields.baselineValueUsd, `${path}.baselineValueUsd`),
    snapshotValueUsd: number(fields.snapshotValueUsd, `${path}.snapshotValueUsd`),
    changeUsd: number(fields.changeUsd, `${path}.changeUsd`),
    byQuantityUsd: number(fields.byQuantityUsd, `${path}.byQuantityUsd`),
    byPriceUsd: number(fields.byPriceUsd, `${path}.byPriceUsd`),
    byBothUsd: number(fields.byBothUsd, `${path}.byBothUsd`),
    enteredMeasurementUsd: number(fields.enteredMeasurementUsd, `${path}.enteredMeasurementUsd`),
    leftMeasurementUsd: number(fields.leftMeasurementUsd, `${path}.leftMeasurementUsd`),
  };
}

function wireAssetChange(raw: unknown, path: string): WireAssetChange {
  const fields = object(raw, path);
  return {
    ...wireValueChange(raw, path),
    assetKey: text(fields.assetKey, `${path}.assetKey`),
    symbol: text(fields.symbol, `${path}.symbol`),
    stable: flag(fields.stable, `${path}.stable`),
    baselinePriceUsd: optionalNumber(fields.baselinePriceUsd, `${path}.baselinePriceUsd`),
    snapshotPriceUsd: optionalNumber(fields.snapshotPriceUsd, `${path}.snapshotPriceUsd`),
    amount: wireAmountChangeAt(fields.amount, `${path}.amount`),
  };
}

function wireMeasurementEntryAt(raw: unknown, path: string): WireMeasurementEntry {
  const fields = object(raw, path);
  return {
    assetKey: text(fields.assetKey, `${path}.assetKey`),
    symbol: text(fields.symbol, `${path}.symbol`),
    stable: flag(fields.stable, `${path}.stable`),
    valueUsd: number(fields.valueUsd, `${path}.valueUsd`),
    priceUsd: number(fields.priceUsd, `${path}.priceUsd`),
    reason: oneOf(fields.reason, `${path}.reason`, MEASUREMENT_REASONS),
    amount: wireAmountChangeAt(fields.amount, `${path}.amount`),
  };
}

function wireSourceChange(raw: unknown, path: string): SourceChange {
  const fields = object(raw, path);
  return {
    ...wireValueChange(raw, path),
    sourceId: text(fields.sourceId, `${path}.sourceId`),
    title: text(fields.title, `${path}.title`),
    kind: oneOf(fields.kind, `${path}.kind`, SOURCE_KINDS),
  };
}

function wireAddressChange(raw: unknown, path: string): AddressChange {
  const fields = object(raw, path);
  return {
    ...wireValueChange(raw, path),
    key: text(fields.key, `${path}.key`),
    address: optionalText(fields.address, `${path}.address`),
    wallet: optionalText(fields.wallet, `${path}.wallet`),
    title: text(fields.title, `${path}.title`),
  };
}

function wireStabilityChange(raw: unknown, path: string): StabilityChange {
  const fields = object(raw, path);
  return {
    ...wireValueChange(raw, path),
    group: oneOf(fields.group, `${path}.group`, STABILITY_GROUPS),
  };
}

function wireCompleteness(raw: unknown, path: string): Comparison["completeness"] {
  const fields = object(raw, path);
  return {
    baseline: wireSideCompleteness(fields.baseline, `${path}.baseline`),
    snapshot: wireSideCompleteness(fields.snapshot, `${path}.snapshot`),
  };
}

function wireSideCompleteness(raw: unknown, path: string): SideCompleteness {
  const fields = object(raw, path);
  return {
    unavailableSources: each(fields.unavailableSources, `${path}.unavailableSources`, wireUnavailable),
    priceFailures: each(fields.priceFailures, `${path}.priceFailures`, wirePriceFailure),
  };
}

function wireAmountChangeAt(raw: unknown, path: string): WireAmountChange {
  const fields = object(raw, path);
  const decimals = scale(fields.decimals, `${path}.decimals`);
  return {
    decimals,
    baseline: decimal(fields.baseline, decimals, `${path}.baseline`),
    snapshot: decimal(fields.snapshot, decimals, `${path}.snapshot`),
    change: decimal(fields.change, decimals, `${path}.change`),
  };
}

// ─────────── Перечисления ───────────

const SOURCE_KINDS = ["onchain", "perp-dex", "exchange"] as const satisfies readonly SourceKind[];
const MEASUREMENT_REASONS = ["absent", "unpriced"] as const satisfies readonly MeasurementReason[];
const STABILITY_GROUPS = ["stable", "volatile"] as const satisfies readonly StabilityChange["group"][];
const DIFF_KINDS = ["no-baseline", "diff"] as const satisfies readonly SnapshotDiff["kind"][];
const PRICE_KINDS = ["coin", "contract", "fixed", "unknown"] as const satisfies readonly PriceRef["kind"][];

/**
 * Полнота списка допустимых значений. `satisfies` выше ловит лишнее значение,
 * а это — пропущенное: новый вид Источника, забытый здесь, иначе отвергался бы
 * разбором молча и в рантайме, то есть у владельца на экране.
 */
type Covers<Union extends string, Listed extends string> = [Exclude<Union, Listed>] extends [never]
  ? true
  : never;

const _enumsCovered: [
  Covers<SourceKind, (typeof SOURCE_KINDS)[number]>,
  Covers<MeasurementReason, (typeof MEASUREMENT_REASONS)[number]>,
  Covers<StabilityChange["group"], (typeof STABILITY_GROUPS)[number]>,
  Covers<SnapshotDiff["kind"], (typeof DIFF_KINDS)[number]>,
  Covers<PriceRef["kind"], (typeof PRICE_KINDS)[number]>,
] = [true, true, true, true, true];
void _enumsCovered;

// ─────────── Чтение полей ───────────

function object(raw: unknown, path: string): Record<string, unknown> {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new WireParseError(path, `ожидался объект, пришло ${shown(raw)}`);
  }
  return raw as Record<string, unknown>;
}

/** Список однородных записей: путь до каждой несёт её номер. */
function each<Item>(raw: unknown, path: string, item: (raw: unknown, path: string) => Item): Item[] {
  if (!Array.isArray(raw)) {
    throw new WireParseError(path, `ожидался список, пришло ${shown(raw)}`);
  }
  return raw.map((entry, index) => item(entry, `${path}[${index}]`));
}

function texts(raw: unknown, path: string): string[] {
  return each(raw, path, text);
}

function text(raw: unknown, path: string): string {
  if (typeof raw !== "string") {
    throw new WireParseError(path, `ожидалась строка, пришло ${shown(raw)}`);
  }
  return raw;
}

function optionalText(raw: unknown, path: string): string | undefined {
  return raw === undefined ? undefined : text(raw, path);
}

/**
 * Число, годное для счёта. NaN и бесконечность отвергаются здесь, а не
 * всплывают в сумме Портфеля: «NaN $» на экране не говорит, где сломалось.
 */
function number(raw: unknown, path: string): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) {
    throw new WireParseError(path, `ожидалось число, пришло ${shown(raw)}`);
  }
  return raw;
}

function optionalNumber(raw: unknown, path: string): number | undefined {
  return raw === undefined ? undefined : number(raw, path);
}

function flag(raw: unknown, path: string): boolean {
  if (typeof raw !== "boolean") {
    throw new WireParseError(path, `ожидалось да или нет, пришло ${shown(raw)}`);
  }
  return raw;
}

function optionalFlag(raw: unknown, path: string): boolean | undefined {
  return raw === undefined ? undefined : flag(raw, path);
}

/**
 * Потолок числа знаков. Восемнадцать — самый крупный масштаб, который
 * встречается у наших Активов (он же общий масштаб истории), и вдвое больше
 * взято с запасом на Актив с необычным числом знаков.
 *
 * Потолок нужен именно здесь, потому что масштаб — это не только число,
 * но и ДЛИНА: `toMinorUnitsFromText` дописывает количество нулями до масштаба,
 * и на миллиарде знаков разбор ложится RangeError о длине строки — ошибкой,
 * которая ничего не говорит о том, что пришёл негодный ответ.
 */
const MAX_DECIMALS = 36;

/** Число знаков Актива: целое, неотрицательное и не больше потолка. */
function scale(raw: unknown, path: string): number {
  const value = number(raw, path);
  if (!Number.isInteger(value) || value < 0 || value > MAX_DECIMALS) {
    throw new WireParseError(
      path,
      `число знаков должно быть целым от 0 до ${MAX_DECIMALS}, пришло ${value}`,
    );
  }
  return value;
}

/**
 * Количество: точная десятичная запись в объявленном масштабе.
 *
 * Знаков после запятой больше масштаба — отказ, а не тихое усечение.
 * `toMinorUnitsFromText` лишние знаки отбрасывает и правильно делает:
 * площадка вправе назвать больше знаков, чем есть у Актива. Но эту строку
 * писал `toDecimalText` РОВНО по объявленному масштабу, и лишний знак
 * означает, что записанное количество прочитать обратно нельзя. Усечение
 * занизило бы остаток владельца и выглядело бы убылью в Диффе.
 */
function decimal(raw: unknown, decimals: number, path: string): string {
  const value = text(raw, path);
  if (!/^-?\d+(?:\.\d+)?$/.test(value)) {
    throw new WireParseError(path, `количество не разбирается как десятичная дробь: ${value}`);
  }
  const fraction = value.split(".")[1] ?? "";
  if (fraction.length > decimals) {
    throw new WireParseError(
      path,
      `количество точнее объявленного масштаба (${fraction.length} знаков против ${decimals}): ${value}`,
    );
  }
  return value;
}

/**
 * Момент времени. Проверяется здесь, чтобы `new Date` на втором шаге уже
 * не мог дать Invalid Date: время, молча ставшее NaN, показывается как
 * «Invalid Date» рядом с суммой и не говорит, что случилось.
 */
function moment(raw: unknown, path: string): string {
  const value = text(raw, path);
  if (Number.isNaN(new Date(value).getTime())) {
    throw new WireParseError(path, `момент времени не разбирается: ${value}`);
  }
  return value;
}

function oneOf<Allowed extends string>(
  raw: unknown,
  path: string,
  allowed: readonly Allowed[],
): Allowed {
  const value = text(raw, path);
  if (!(allowed as readonly string[]).includes(value)) {
    throw new WireParseError(path, `неизвестное значение «${value}», ожидалось одно из: ${allowed.join(", ")}`);
  }
  return value as Allowed;
}

/**
 * Что пришло вместо ожидаемого. Содержимое объектов и списков не
 * разворачивается: в сообщение об ошибке не должен уезжать весь Портфель.
 */
function shown(raw: unknown): string {
  if (raw === undefined) return "ничего";
  if (raw === null) return "null";
  if (Array.isArray(raw)) return "список";
  if (typeof raw === "object") return "объект";
  // Строка показывается в кавычках: без них пробел и пустота неотличимы
  // от отсутствия значения.
  if (typeof raw === "string") return `string ${JSON.stringify(raw)}`;
  // Всё прочее — через String, а не через JSON.stringify: на `bigint`
  // тот бросает свой TypeError («Do not know how to serialize a BigInt»),
  // а функцию и symbol молча превращает в undefined. Разбор, споткнувшийся
  // о чужую ошибку в собственном сообщении, теряет то единственное, ради
  // чего он есть, — имя непонятого поля.
  return `${typeof raw} ${String(raw)}`;
}
