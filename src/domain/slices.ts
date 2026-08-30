import type { Asset, Holding, Snapshot, SourceKind, Unavailable } from "./types";

/**
 * Разрезы Снимка: чистые функции `Snapshot → разрез`. Ни один из них не
 * обращается к сети и не досчитывает недостающее — всё, что нужно, уже лежит
 * в Снимке. Данные собираются один раз за обновление, дальше только
 * по-разному представляются.
 *
 * ─────────── Чем разрез складывает Активы ───────────
 *
 * Ключ Актива несёт в себе Источник ("hyperliquid:USDC", "lighter:USDC",
 * "ethereum:0xdac17...") — иначе нельзя: у спотового USDC на Hyperliquid
 * восемь знаков, а в Сетях шесть, и складывать такие bigint напрямую значит
 * ошибиться на два порядка. Разрез по Активу при этом обязан свести один
 * Актив из нескольких Источников в одну строку.
 *
 * Строка складывается по СТОИМОСТИ, а количества показываются по Источникам
 * в раскрытии. Причины, по которым это честнее приведения количеств к общему
 * числу знаков:
 *
 * 1. Стоимость выражена в Базовой валюте — единственной величине, общей
 *    для всех Источников и всех Активов сразу (CONTEXT.md, «Базовая валюта»).
 *    Складывать её можно всегда, и сумма строк равна сумме Портфеля.
 * 2. Общее число знаков привести можно (домножением bigint, без потери
 *    точности), но полученное количество было бы вымыслом: USDT на Ethereum,
 *    USD₮0 на Arbitrum и расписка Binance-Peg на BSC — это РАЗНЫЕ Активы
 *    с разными котировками, что записано в конфигурации разными
 *    идентификаторами цен. Единое «1000 USDT» утверждало бы их
 *    взаимозаменяемость, которой нет: мостовой USDT не погашается у Tether.
 * 3. Владельцу количество нужно для сверки с кошельком, а кошелёк показывает
 *    остаток по одной Сети. Раскрытие по Источникам отвечает на этот вопрос
 *    точнее, чем любое сведённое число.
 *
 * Ключ агрегации строки — symbol, и это не догадка по symbol в смысле
 * запрета из конфигурации: стабильность и цену по symbol по-прежнему никто
 * не выводит. Разные Активы в одну строку от этого не схлопываются — владелец
 * развёл их в конфигурации сам: нативный USDC, мостовой USDC.e и USDbC
 * записаны разными symbol именно затем, чтобы читаться раздельно. А если два
 * Актива с одним symbol всё же различны (USDT и USD₮0), стоимость всё равно
 * складывается верно — в отличие от количества, — и раскрытие показывает
 * их порознь, с ключами и Источниками.
 */

/**
 * Общая форма разреза. Полнота едет вместе с числами и не отделяется от них:
 * разрез неполного Снимка тоже неполный, и доля, посчитанная без не
 * ответившего Источника, не должна выглядеть как доля от всего Портфеля.
 *
 * Полнота — это `unavailableSources` (CONTEXT.md, «Полнота»). Рядом едет
 * `unpricedAssets` по той же причине: пока список непуст, и общая сумма,
 * и любая доля в разрезе занижены — и это видно.
 */
export type Slice<Row> = {
  rows: Row[];
  /** Сумма стоимостей Холдингов Снимка. Равна `Snapshot.totalValueUsd`. */
  totalValueUsd: number;
  unavailableSources: Unavailable[];
  unpricedAssets: string[];
};

/**
 * Насколько цена Стабильного актива должна отойти от доллара, чтобы это
 * считалось отвязкой. Два процента: обычный разброс котировок стабильных
 * Активов лежит в десятых долях процента, а отвязки, которые владельцу важно
 * заметить, уходят на проценты и десятки процентов.
 */
export const DEPEG_THRESHOLD = 0.02;

/** Стоимость Холдинга; Актив без цены стоимости не имеет и в сумму не входит. */
function valueOf(holding: Holding): number {
  return holding.valueUsd ?? 0;
}

function sumValue(holdings: Holding[]): number {
  return holdings.reduce((total, holding) => total + valueOf(holding), 0);
}

/** Доля от общей стоимости. Пустой Портфель даёт нули, а не NaN. */
function shareOf(valueUsd: number, totalValueUsd: number): number {
  return totalValueUsd === 0 ? 0 : valueUsd / totalValueUsd;
}

/**
 * Общая часть любого разреза. Сумма считается по тем же Холдингам, из которых
 * собраны строки, — поэтому строки всегда складываются в неё ровно, а не
 * приблизительно.
 */
function sliceOf<Row>(snapshot: Snapshot, rows: Row[]): Slice<Row> {
  return {
    rows,
    totalValueUsd: sumValue(snapshot.holdings),
    unavailableSources: snapshot.unavailableSources,
    unpricedAssets: snapshot.unpricedAssets,
  };
}

// ─────────── Разрез 1: стабильные против волатильных ───────────

export type StabilityGroup = "stable" | "volatile";

export type StabilityRow = {
  group: StabilityGroup;
  title: string;
  valueUsd: number;
  /** Доля от общей стоимости Портфеля: 0.25 — это четверть. */
  share: number;
};

/** Расхождение объявленной стабильности с фактической котировкой. */
export type Depeg = {
  assetKey: string;
  symbol: string;
  priceUsd: number;
  /** Отклонение от доллара в долях: 0.13 — это тринадцать процентов. */
  deviation: number;
  /** Сколько средств владельца лежит в отвязавшемся Активе. */
  valueUsd: number;
  /**
   * Где лежит именно этот Актив. Без Источников предупреждение неразличимо:
   * в конфигурации восемь разных Активов с symbol «USDT», и строка
   * «USDT по 0,60 $» читалась бы как «весь мой USDT просел».
   */
  sourceTitles: string[];
};

export type StabilitySlice = Slice<StabilityRow> & {
  /**
   * Предупреждения об отвязке. Отвязавшийся Актив остаётся в стабильной
   * категории: перенос его к волатильным сделал бы разбивку несопоставимой
   * ровно в тот момент, когда она важнее всего.
   */
  depegged: Depeg[];
};

/**
 * Доли средств под рыночным риском и без него. Обе строки присутствуют
 * всегда, даже нулевые: исчезающая категория ломает сравнение двух Снимков
 * между собой.
 *
 * Стабильность берётся из объявления владельца (`asset.stable`), а не из цены.
 * Цена только порождает предупреждение.
 */
export function byStability(snapshot: Snapshot, depegThreshold = DEPEG_THRESHOLD): StabilitySlice {
  const stable = snapshot.holdings.filter((holding) => holding.asset.stable);
  const volatile = snapshot.holdings.filter((holding) => !holding.asset.stable);
  const totalValueUsd = sumValue(snapshot.holdings);

  const row = (group: StabilityGroup, title: string, holdings: Holding[]): StabilityRow => {
    const valueUsd = sumValue(holdings);
    return { group, title, valueUsd, share: shareOf(valueUsd, totalValueUsd) };
  };

  // Отвязка ищется по Активу, а не по Холдингу: один и тот же Актив,
  // лежащий в трёх Источниках, — это одно предупреждение, а не три.
  const depegged = new Map<string, Depeg>();
  for (const holding of stable) {
    const priceUsd = holding.priceUsd;
    // Актив без цены на отвязку не проверить: его не с чем сравнивать.
    // Он уже виден в unpricedAssets, и молча объявлять его привязанным нельзя.
    if (priceUsd === undefined) {
      continue;
    }
    const deviation = Math.abs(priceUsd - 1);
    if (deviation < depegThreshold) {
      continue;
    }
    const known = depegged.get(holding.asset.key);
    depegged.set(holding.asset.key, {
      assetKey: holding.asset.key,
      symbol: holding.asset.symbol,
      priceUsd,
      deviation,
      valueUsd: (known?.valueUsd ?? 0) + valueOf(holding),
      sourceTitles: [...new Set([...(known?.sourceTitles ?? []), holding.sourceTitle])],
    });
  }

  return {
    ...sliceOf(snapshot, [
      row("stable", "Стабильные", stable),
      row("volatile", "Волатильные", volatile),
    ]),
    depegged: [...depegged.values()].sort((a, b) => b.valueUsd - a.valueUsd),
  };
}

// ─────────── Разрез 2: по виду Источника ───────────

export type SourceKindRow = {
  kind: SourceKind;
  title: string;
  valueUsd: number;
  share: number;
};

/** Вид Источника — термин домена, поэтому названия здесь дословные. */
const SOURCE_KIND_TITLES: Record<SourceKind, string> = {
  onchain: "Он-чейн",
  "perp-dex": "Перп-декс",
  exchange: "Биржа",
};

/** Порядок фиксирован, а не выведен из стоимости: разрезы должны сравниваться. */
const SOURCE_KIND_ORDER: SourceKind[] = ["onchain", "perp-dex", "exchange"];

/**
 * Сколько средств под собственными ключами владельца, а сколько на чужих
 * площадках. Вид, в котором средств нет вовсе, строкой не заводится.
 */
export function bySourceKind(snapshot: Snapshot): Slice<SourceKindRow> {
  const totalValueUsd = sumValue(snapshot.holdings);

  const rows: SourceKindRow[] = [];
  for (const kind of SOURCE_KIND_ORDER) {
    const holdings = snapshot.holdings.filter((holding) => holding.sourceKind === kind);
    if (holdings.length === 0) {
      continue;
    }
    const valueUsd = sumValue(holdings);
    rows.push({
      kind,
      title: SOURCE_KIND_TITLES[kind],
      valueUsd,
      share: shareOf(valueUsd, totalValueUsd),
    });
  }

  return sliceOf(snapshot, rows);
}

// ─────────── Разрез 3: по Источнику ───────────

export type SourceRow = {
  sourceId: string;
  title: string;
  kind: SourceKind;
  valueUsd: number;
  share: number;
};

/**
 * Стоимость каждого Источника — тем ли ответом, которого ждёшь после перевода.
 * Источник, ответивший нулём Холдингов, строкой не заводится: показывать
 * нечего. Источник, не ответивший вовсе, лежит в Полноте разреза.
 */
export function bySource(snapshot: Snapshot): Slice<SourceRow> {
  const totalValueUsd = sumValue(snapshot.holdings);

  const rows = new Map<string, SourceRow>();
  for (const holding of snapshot.holdings) {
    const known = rows.get(holding.sourceId);
    const valueUsd = (known?.valueUsd ?? 0) + valueOf(holding);
    rows.set(holding.sourceId, {
      sourceId: holding.sourceId,
      title: holding.sourceTitle,
      kind: holding.sourceKind,
      valueUsd,
      share: shareOf(valueUsd, totalValueUsd),
    });
  }

  return sliceOf(snapshot, [...rows.values()].sort(byValueDesc));
}

// ─────────── Разрез 4: по Активу ───────────

/**
 * Экономическая тождественность Актива: два Актива — один и тот же, если
 * оцениваются по одной котировке. Именно это сводит USDC из шести Сетей
 * в одну строку и одновременно НЕ даёт схлопнуть Активы, которые владелец
 * развёл в конфигурации: у мостового USDC.e своя котировка, а у расписки
 * Binance-Peg на BSC — своя, отличная от эмиссии Tether.
 *
 * Symbol для этого не годится: у восьми разных Активов конфигурации
 * symbol одинаковый — «USDT».
 */
function assetIdentity(asset: Asset): string {
  switch (asset.price.kind) {
    case "coin":
      return `coin:${asset.price.id}`;
    case "contract":
      return `contract:${asset.price.platform}:${asset.price.contract.toLowerCase()}`;
    case "fixed":
      return `fixed:${asset.price.priceUsd}`;
    default:
      // Актив без известной котировки не с чем отождествлять — остаётся собой.
      return `asset:${asset.key}`;
  }
}

/** Одно место Актива: тот же Холдинг, увиденный из строки разреза. */
export type AssetPlace = {
  sourceId: string;
  sourceTitle: string;
  sourceKind: SourceKind;
  address?: string;
  /** Ключ несёт Источник: количества из разных Источников не складываются. */
  assetKey: string;
  /** Целое число в минимальных единицах Актива (ADR-0003). */
  amount: bigint;
  decimals: number;
  priceUsd: number | undefined;
  valueUsd: number | undefined;
};

export type AssetRow = {
  /** Тождественность строки: symbol не уникален, ключом его брать нельзя. */
  identity: string;
  symbol: string;
  stable: boolean;
  /** Складывается по стоимости: она в Базовой валюте и общая для всех мест. */
  valueUsd: number;
  share: number;
  /** Хоть один Холдинг строки остался без цены, поэтому её стоимость занижена. */
  hasUnpriced: boolean;
  places: AssetPlace[];
};

/**
 * Один Актив из нескольких Источников — одной строкой, с раскрытием, где он
 * лежит. Количества в строку не сводятся (почему — в заголовке файла):
 * складывается стоимость, а количества показываются по местам.
 */
export function byAsset(snapshot: Snapshot): Slice<AssetRow> {
  const totalValueUsd = sumValue(snapshot.holdings);

  const rows = new Map<string, AssetRow>();
  for (const holding of snapshot.holdings) {
    const place: AssetPlace = {
      sourceId: holding.sourceId,
      sourceTitle: holding.sourceTitle,
      sourceKind: holding.sourceKind,
      ...(holding.address === undefined ? {} : { address: holding.address }),
      assetKey: holding.asset.key,
      amount: holding.amount,
      decimals: holding.asset.decimals,
      priceUsd: holding.priceUsd,
      valueUsd: holding.valueUsd,
    };

    const identity = assetIdentity(holding.asset);
    const known = rows.get(identity);
    const valueUsd = (known?.valueUsd ?? 0) + valueOf(holding);
    rows.set(identity, {
      identity,
      symbol: holding.asset.symbol,
      // Стабильность объявлена владельцем на Активе; если объявления
      // разошлись внутри одного symbol, строка честнее считается стабильной,
      // только когда стабильны все её места.
      stable: (known?.stable ?? true) && holding.asset.stable,
      valueUsd,
      share: shareOf(valueUsd, totalValueUsd),
      hasUnpriced: (known?.hasUnpriced ?? false) || holding.valueUsd === undefined,
      places: [...(known?.places ?? []), place],
    });
  }

  for (const row of rows.values()) {
    row.places.sort((a, b) => (b.valueUsd ?? 0) - (a.valueUsd ?? 0));
  }

  return sliceOf(snapshot, [...rows.values()].sort(byValueDesc));
}

function byValueDesc(a: { valueUsd: number }, b: { valueUsd: number }): number {
  return b.valueUsd - a.valueUsd;
}
