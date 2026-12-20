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

// ─────────── Общее: место Холдинга внутри строки разреза ───────────

/**
 * Одно место: тот же Холдинг, увиденный из строки разреза. Общая часть всех
 * раскрытий — по Источнику, по Активу и по Адресу, — потому что вопрос
 * у них один и тот же: из чего строка набралась. Три одинаковых записи
 * разъехались бы при первом же новом поле.
 *
 * Место всегда несёт Адрес: гранулярность нужна в каждом разрезе, а не только
 * во вкладке «По Адресу» — иначе владелец с холодным и торговым Кошельком
 * в одной Сети видит их слипшимися в одну строку.
 */
export type AssetPlace = {
  sourceId: string;
  sourceTitle: string;
  sourceKind: SourceKind;
  /** У биржи Адреса нет: пустая строка вместо него была бы неправдой. */
  address?: string;
  /**
   * Ярлык Кошелька этого Адреса, если владелец его дал: раскрытие подписывает
   * Адреса им, а не шестнадцатеричными цифрами. Берётся из Холдинга —
   * заглядывать за ним в конфигурацию значило бы досчитывать разрез.
   */
  wallet?: string;
  /**
   * Счёт внутри Источника: «спот», «перп». У Hyperliquid это два разных
   * леджера, и без подписи две строки раскрытия на одном Адресе с одним
   * символом были бы неотличимы.
   */
  account?: string;
  /** Ключ несёт Источник: количества из разных Источников не складываются. */
  assetKey: string;
  symbol: string;
  /** Целое число в минимальных единицах Актива (ADR-0003). */
  amount: bigint;
  decimals: number;
  priceUsd: number | undefined;
  valueUsd: number | undefined;
};

function placeOf(holding: Holding): AssetPlace {
  return {
    sourceId: holding.sourceId,
    sourceTitle: holding.sourceTitle,
    sourceKind: holding.sourceKind,
    ...(holding.address === undefined ? {} : { address: holding.address }),
    ...(holding.wallet === undefined ? {} : { wallet: holding.wallet }),
    ...(holding.account === undefined ? {} : { account: holding.account }),
    assetKey: holding.asset.key,
    symbol: holding.asset.symbol,
    amount: holding.amount,
    decimals: holding.asset.decimals,
    priceUsd: holding.priceUsd,
    valueUsd: holding.valueUsd,
  };
}

/** Места раскрытия: сперва самые дорогие — раскрытие отвечает на «где основное». */
function byPlaceValueDesc(a: AssetPlace, b: AssetPlace): number {
  return (b.valueUsd ?? 0) - (a.valueUsd ?? 0);
}

/**
 * Экономическая тождественность Актива: два Актива — один и тот же, если
 * оцениваются по одной котировке. Именно это сводит USDC из шести Сетей
 * в одну строку и одновременно НЕ даёт схлопнуть Активы, которые владелец
 * развёл в конфигурации: у мостового USDC.e своя котировка, а у расписки
 * Binance-Peg на BSC — своя, отличная от эмиссии Tether.
 *
 * Symbol для этого не годится: у восьми разных Активов конфигурации
 * symbol одинаковый — «USDT».
 *
 * Отождествляет только КОТИРОВКА, а не цена. Число — не котировка: доллар
 * обеспечения перп-счёта и USDC на Lighter оба стоят единицу, но это разные
 * Активы, и сведённая строка называлась бы символом того, кто прочитался
 * последним, утверждая «233 USDC» там, где двести из них — вовсе не USDC.
 * Поэтому Актив с ценой-числом отождествляется собственным ключом, который
 * уже несёт в себе Источник.
 */
function assetIdentity(asset: Asset): string {
  switch (asset.price.kind) {
    case "coin":
      return `coin:${asset.price.id}`;
    case "contract":
      return `contract:${asset.price.platform}:${asset.price.contract.toLowerCase()}`;
    default:
      // Актив с ценой-числом и Актив без цены отождествлять не с чем:
      // каждый остаётся собой. Общий доллар ручного ввода сводится по ключу
      // «usd», один на все такие остатки, — это по-прежнему одна строка.
      return `asset:${asset.key}`;
  }
}

/**
 * Ключ группы строки: Базовый актив, если он объявлен, иначе сам Актив.
 *
 * Базовый актив — заявление про номинал: одна единица формы равна одной
 * единице Базового актива (см. Asset.base). Именно поэтому в заголовке
 * группы можно сложить КОЛИЧЕСТВО, а не только стоимость: 11,9 SOL плюс
 * 7,66 WSOL — это ровно 19,56 SOL, а не приблизительно.
 *
 * Котировки при этом не смешиваются: каждая форма остаётся своей строкой
 * внутри группы со своей ценой, и просадка мостовой эмиссии видна.
 */
function assetGroupKey(asset: Asset): string {
  return asset.base === undefined ? assetIdentity(asset) : `base:${asset.base}`;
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
    // Актив, который и не обязан стоить доллар, на отвязку не проверяется:
    // у него её нет. В стабильной доле он при этом остаётся — это
    // долларовые средства владельца.
    if (holding.asset.pegged === false) {
      continue;
    }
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
  manual: "Вручную",
};

/** Порядок фиксирован, а не выведен из стоимости: разрезы должны сравниваться. */
const SOURCE_KIND_ORDER: SourceKind[] = ["onchain", "perp-dex", "exchange", "manual"];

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
  /**
   * Из чего Источник набрался: Актив, Адрес и количество на нём. Один
   * Источник читает все Адреса Сети сразу, поэтому без раскрытия холодный
   * и торговый Кошелёк в одной Сети слипались бы в одну строку.
   */
  places: AssetPlace[];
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
      places: [...(known?.places ?? []), placeOf(holding)],
    });
  }

  for (const row of rows.values()) {
    row.places.sort(byPlaceValueDesc);
  }

  return sliceOf(snapshot, [...rows.values()].sort(byValueDesc));
}

// ─────────── Разрез 4: по Активу ───────────

/**
 * Одна форма Базового актива внутри строки: нативная монета, её обёртка либо
 * мостовая расписка. У формы СВОЯ котировка — тем она и отдельна.
 */
export type AssetForm = {
  /** Тождественность формы: symbol не уникален, ключом его брать нельзя. */
  identity: string;
  symbol: string;
  stable: boolean;
  valueUsd: number;
  /** Доля от общей стоимости Портфеля, а не от строки. */
  share: number;
  hasUnpriced: boolean;
  places: AssetPlace[];
};

export type AssetRow = {
  /** Ключ строки: Базовый актив либо тождественность единственной формы. */
  identity: string;
  /** Символ Базового актива, если он объявлен, иначе символ самой формы. */
  symbol: string;
  stable: boolean;
  /** Складывается по стоимости: она в Базовой валюте и общая для всех мест. */
  valueUsd: number;
  share: number;
  /** Хоть один Холдинг строки остался без цены, поэтому её стоимость занижена. */
  hasUnpriced: boolean;
  /**
   * Формы, из которых строка набралась, по убыванию стоимости. Одна форма —
   * обычный случай: у большинства Активов обёрток нет.
   */
  forms: AssetForm[];
  /** Все места строки разом, по убыванию стоимости: из них считается количество. */
  places: AssetPlace[];
};

/**
 * Один Актив из нескольких Источников — одной строкой, с раскрытием, где он
 * лежит. Количества в строку не сводятся (почему — в заголовке файла):
 * складывается стоимость, а количества показываются по местам.
 */
export function byAsset(snapshot: Snapshot): Slice<AssetRow> {
  const totalValueUsd = sumValue(snapshot.holdings);

  // Формы собираются по котировке, строки — по Базовому активу. Два уровня,
  // а не один: сложить количество можно только внутри Базового актива,
  // а сравнивать котировки нужно между формами.
  const forms = new Map<string, AssetForm>();
  const groupOf = new Map<string, string>();
  const symbols = new Map<string, string>();

  for (const holding of snapshot.holdings) {
    const identity = assetIdentity(holding.asset);
    const known = forms.get(identity);
    const valueUsd = (known?.valueUsd ?? 0) + valueOf(holding);
    forms.set(identity, {
      identity,
      symbol: holding.asset.symbol,
      // Стабильность объявлена владельцем на Активе; если объявления
      // разошлись внутри одного symbol, форма честнее считается стабильной,
      // только когда стабильны все её места.
      stable: (known?.stable ?? true) && holding.asset.stable,
      valueUsd,
      share: shareOf(valueUsd, totalValueUsd),
      hasUnpriced: (known?.hasUnpriced ?? false) || holding.valueUsd === undefined,
      places: [...(known?.places ?? []), placeOf(holding)],
    });

    const group = assetGroupKey(holding.asset);
    groupOf.set(identity, group);
    // Символ группы — Базовый актив, а не форма: иначе заголовок назывался бы
    // символом того, кто прочитался последним.
    symbols.set(group, holding.asset.base ?? holding.asset.symbol);
  }

  const rows = new Map<string, AssetRow>();
  for (const form of forms.values()) {
    form.places.sort(byPlaceValueDesc);

    const identity = groupOf.get(form.identity)!;
    const known = rows.get(identity);
    const valueUsd = (known?.valueUsd ?? 0) + form.valueUsd;
    rows.set(identity, {
      identity,
      symbol: symbols.get(identity)!,
      stable: (known?.stable ?? true) && form.stable,
      valueUsd,
      share: shareOf(valueUsd, totalValueUsd),
      hasUnpriced: (known?.hasUnpriced ?? false) || form.hasUnpriced,
      forms: [...(known?.forms ?? []), form],
      places: [...(known?.places ?? []), ...form.places],
    });
  }

  for (const row of rows.values()) {
    row.forms.sort(byValueDesc);
    row.places.sort(byPlaceValueDesc);
  }

  return sliceOf(snapshot, [...rows.values()].sort(byValueDesc));
}

function byValueDesc(a: { valueUsd: number }, b: { valueUsd: number }): number {
  return b.valueUsd - a.valueUsd;
}

// ─────────── Разрез 5: по Адресу ───────────

/**
 * Ключ строки Холдингов, у которых Адреса нет вовсе: остаток на бирже
 * вписан владельцем руками и ни на каком Адресе не лежит (ADR-0001).
 *
 * Такие Холдинги не выбрасываются и не получают пустую строку вместо Адреса:
 * выбросить их значило бы показать сумму разреза меньше суммы Портфеля,
 * а пустая строка утверждала бы Адрес, которого нет. Вместо Адреса строка
 * подписана самим Источником: биржа стоит в разрезе рядом с Кошельками
 * как ещё одно место, где лежат средства. У каждой биржи своя строка —
 * две биржи в одной группе были бы так же неразличимы, как два Кошелька.
 */
export function sourceRowKey(sourceId: string): string {
  return `source:${sourceId}`;
}

/** Источник, в котором Адрес набрался, вместе с тем, сколько именно там лежит. */
export type AddressSource = {
  sourceId: string;
  title: string;
  kind: SourceKind;
  valueUsd: number;
};

/** Актив на Адресе: та же тождественность, что и в разрезе по Активу. */
export type AddressAsset = {
  identity: string;
  symbol: string;
  stable: boolean;
  valueUsd: number;
  /** Доля от стоимости ЭТОГО Адреса, а не всего Портфеля. */
  share: number;
  hasUnpriced: boolean;
  /** Где на Адресе Актив лежит и сколько его там: у каждой Сети своё число знаков. */
  places: AssetPlace[];
};

export type AddressRow = {
  /** Ключ строки: сам Адрес либо ключ Источника без Адреса. */
  key: string;
  /**
   * Отсутствует ровно у строки Источника без Адреса. Полный Адрес едет
   * целиком: сокращать его — дело границы отображения, а не разреза.
   */
  address?: string;
  /** Вид Источника у строки без Адреса — чем строка подписана вместо него. */
  sourceKind?: SourceKind;
  /** Ярлык Кошелька: «холодный», «торговый». В подсчёт не входит (CONTEXT.md). */
  wallet?: string;
  /** Чем строка подписана, если ярлыка нет: сам Адрес либо название группы. */
  title: string;
  valueUsd: number;
  share: number;
  hasUnpriced: boolean;
  /**
   * В каких Источниках Адрес набрался, по убыванию стоимости. Отвечает на
   * «где именно лежит»: один EVM-Адрес даёт ОДНУ строку разреза, и без этого
   * списка было бы не видно, что она собрана из шести Сетей.
   */
  sources: AddressSource[];
  /** Раскрытие: Активы на этом Адресе, по убыванию стоимости. */
  assets: AddressAsset[];
};

/**
 * Стоимость каждого Адреса с его ярлыком Кошелька — «где именно что лежит».
 *
 * Строка разреза — про АДРЕС, а не про пару Адрес—Источник: один EVM-Адрес
 * объявляется однократно и проверяется во всех включённых EVM-Сетях
 * (CONTEXT.md, «Адрес»), поэтому шесть Сетей дают шесть Холдингов, но одну
 * строку. В каких Сетях она набралась, видно в раскрытии.
 *
 * Адреса сравниваются как строки, без канонизации: владелец объявляет Адрес
 * в конфигурации однократно, и до Холдингов доезжает одна и та же запись.
 * Канонизировать пришлось бы по-разному в каждом семействе (в TON один Адрес
 * пишется тремя разными строками), а это отдельное решение — и оно уже нужно
 * для того, чтобы отвергать повторы в конфигурации.
 */
export function byAddress(snapshot: Snapshot): Slice<AddressRow> {
  const totalValueUsd = sumValue(snapshot.holdings);

  // Группы собираются раздельно, а не общей картой с подставным ключом:
  // ключ Источника в одной карте с настоящими Адресами — это ровно та
  // пустая строка вместо Адреса, которой здесь быть не должно.
  const byAddr = new Map<string, Holding[]>();
  const bySrc = new Map<string, Holding[]>();
  for (const holding of snapshot.holdings) {
    const groups = holding.address === undefined ? bySrc : byAddr;
    const key = holding.address ?? holding.sourceId;
    const known = groups.get(key);
    if (known === undefined) {
      groups.set(key, [holding]);
    } else {
      known.push(holding);
    }
  }

  const rows = [
    ...[...byAddr].map(([address, holdings]) => addressRow(address, holdings, totalValueUsd)),
    ...[...bySrc.values()].map((holdings) => addressRow(undefined, holdings, totalValueUsd)),
  ];

  return sliceOf(snapshot, rows.sort(byValueDesc));
}

/** Строка Адреса либо, если Адреса нет, строка Источника: все Холдинги — его. */
function addressRow(
  address: string | undefined,
  holdings: Holding[],
  totalValueUsd: number,
): AddressRow {
  // У строки без Адреса Источник ровно один — по нему она и собрана.
  const source = address === undefined ? holdings[0] : undefined;
  const valueUsd = sumValue(holdings);

  // Ярлык берётся из Холдингов, а не из конфигурации: заглядывать в неё
  // значило бы досчитывать разрез. У одного Адреса ярлык один, но перп-декс
  // читается и по Адресу, не объявленному среди EVM-Адресов, — такой Холдинг
  // приезжает без ярлыка, и подписать им строку всё равно можно.
  const wallet = holdings.find((holding) => holding.wallet !== undefined)?.wallet;

  const sources = new Map<string, AddressSource>();
  const assets = new Map<string, AddressAsset>();
  for (const holding of holdings) {
    const source = sources.get(holding.sourceId);
    sources.set(holding.sourceId, {
      sourceId: holding.sourceId,
      title: holding.sourceTitle,
      kind: holding.sourceKind,
      valueUsd: (source?.valueUsd ?? 0) + valueOf(holding),
    });

    // Та же группировка, что и в разрезе по Активу: SOL и WSOL на одном
    // Адресе — одна строка, формы видны в раскрытии по их символам.
    const identity = assetGroupKey(holding.asset);
    const known = assets.get(identity);
    const assetValueUsd = (known?.valueUsd ?? 0) + valueOf(holding);
    assets.set(identity, {
      identity,
      symbol: holding.asset.base ?? holding.asset.symbol,
      stable: (known?.stable ?? true) && holding.asset.stable,
      valueUsd: assetValueUsd,
      share: shareOf(assetValueUsd, valueUsd),
      hasUnpriced: (known?.hasUnpriced ?? false) || holding.valueUsd === undefined,
      places: [...(known?.places ?? []), placeOf(holding)],
    });
  }

  for (const asset of assets.values()) {
    asset.places.sort(byPlaceValueDesc);
  }

  return {
    key: address ?? sourceRowKey(source!.sourceId),
    ...(address === undefined ? {} : { address }),
    ...(source === undefined ? {} : { sourceKind: source.sourceKind }),
    ...(wallet === undefined ? {} : { wallet }),
    title: wallet ?? address ?? source!.sourceTitle,
    valueUsd,
    share: shareOf(valueUsd, totalValueUsd),
    hasUnpriced: holdings.some((holding) => holding.valueUsd === undefined),
    sources: [...sources.values()].sort(byValueDesc),
    assets: [...assets.values()].sort(byValueDesc),
  };
}
