import { toDecimalNumber } from "./decimal";
import { sourceRowKey } from "./slices";
import type { Holding, Snapshot, SourceKind, Unavailable } from "./types";

/**
 * Дифф: разница между двумя Снимками. Чистые функции `Снимок × База → Дифф`,
 * ни сети, ни базы данных — всё, что нужно, уже лежит в Снимках.
 *
 * ─────────── Почему поактивно, а не вычитанием итогов ───────────
 *
 * Итог Снимка — одно число, и вычитание двух итогов не отвечает ни на один
 * вопрос, кроме «стало больше или меньше». Оно не отличает подорожавший ETH
 * от заведённых на биржу денег и молча выдаёт появление цены у Актива
 * за заработок. Поэтому разница считается по каждому Активу отдельно,
 * а итог получается сложением — не наоборот.
 *
 * Тождественность Актива — `asset.key`, и только он. Symbol не годится:
 * у восьми Активов конфигурации он «USDT», а у нативного и мостового USDC
 * на Optimism совпадают и symbol, и name. Котировка (как в разрезах,
 * `assetIdentity`) тоже не годится: Дифф сравнивает КОЛИЧЕСТВА, а количества
 * складываются только внутри одного масштаба и одного Источника — ключ несёт
 * в себе и то, и другое.
 *
 * ─────────── Измерение против денег ───────────
 *
 * Актив, оценённый в Снимке и неоценённый в Базе, стоимости не прибавил:
 * деньги лежали там же, просто их не во что было пересчитать. Такая строка
 * идёт отдельной категорией «появилось в измерении», а не приростом
 * (CONTEXT.md, «Дифф»). Симметрично для Актива, потерявшего цену.
 *
 * Отсутствие Актива в Базе считается тем же самым, и вот почему. Состав
 * читаемых Активов задан конфигурацией: индексатор не используется (ADR-0002),
 * система видит ровно то, что ей перечислили. Вписывание монеты в справочник
 * поэтому выглядит как Актив, которого «не было» и вдруг стало на несколько
 * тысяч долларов, — при том, что монета лежала на Адресе всё это время.
 * Полнота (ADR-0011) от этого не спасает: она про то, что ответили все
 * Источники, а не про то, что перечислены все Активы.
 *
 * Цена такого решения названа вслух: настоящая покупка нового Актива тоже
 * попадёт в «появилось в измерении», а проданный Актив — в «ушло», хотя
 * это движение денег. Отличить одно от другого по двум Снимкам нельзя,
 * и выбрана та ошибка, которая ничего не выдаёт за доход. Чтобы решение
 * можно было пересмотреть, не переписывая Дифф, каждая строка категории
 * несёт `reason`: «в Базе не читался» против «в Базе был без цены».
 *
 * Ничего при этом не теряется: `baselineValueUsd` и `snapshotValueUsd` едут
 * в Диффе как есть, и тождество
 *
 *     snapshotValueUsd − baselineValueUsd
 *         = changeUsd + enteredMeasurementUsd − leftMeasurementUsd
 *
 * выполняется точно. Дифф не прячет разницу итогов, он её объясняет.
 */

/** Горизонт Базы по умолчанию: сутки. Вопрос владельца — «что изменилось со вчера». */
export const DEFAULT_BASELINE_HORIZON_MS = 24 * 60 * 60 * 1000;

export type BaselineOptions = {
  /**
   * Момент, от которого отсчитывается горизонт. Это момент текущего Снимка,
   * а не «сейчас»: Дифф двух архивных Снимков должен получаться тем же
   * вызовом, что и Дифф свежего, иначе история сравнивалась бы по одним
   * правилам, а настоящее по другим.
   */
  at: Date;
  /** По умолчанию сутки. */
  horizonMs?: number;
};

/**
 * Момент, старше которого обязана быть База. Вынесен наружу затем, чтобы
 * хранилище сужало выборку кандидатов ЭТИМ правилом, а не своим: запрос,
 * повторяющий условие своими словами, рано или поздно разойдётся с ним
 * на границе.
 */
export function baselineBorder(options: BaselineOptions): Date {
  return new Date(options.at.getTime() - (options.horizonMs ?? DEFAULT_BASELINE_HORIZON_MS));
}

/**
 * База: последний Снимок, который старше горизонта. Не «предыдущий»: при
 * ежечасной сборке предыдущий Снимок отстоит на час, и «изменение за сутки»
 * оказалось бы изменением за час.
 *
 * Из подходящих берётся самый свежий — он ближе всего к обещанному сроку.
 * Ровно на горизонте Снимок подходит: он не моложе суток.
 *
 * Порядок входного списка не важен, сортировка не предполагается: выбор — это
 * максимум по времени, и требовать отсортированности значило бы завести
 * условие, которое некому проверить.
 *
 * Обобщено по форме `{ at: Date }`, чтобы сервер мог выбирать Базу по одному
 * лишь указателю истории (идентификатор плюс момент), не поднимая из базы
 * Холдинги всех Снимков ради одного сравнения дат.
 */
export function chooseBaseline<Candidate extends { at: Date }>(
  snapshots: readonly Candidate[],
  options: BaselineOptions,
): Candidate | undefined {
  const border = baselineBorder(options).getTime();

  let chosen: Candidate | undefined;
  for (const candidate of snapshots) {
    const at = candidate.at.getTime();
    if (at > border) continue;
    if (chosen === undefined || at > chosen.at.getTime()) {
      chosen = candidate;
    }
  }
  return chosen;
}

// ─────────── Форма Диффа ───────────

/**
 * Изменение стоимости — общая часть Диффа и каждого его разреза. Складывается
 * из слагаемых, которые в сумме дают ровно разницу итогов (см. тождество
 * в заголовке файла), поэтому её можно считать по любому набору Холдингов:
 * по Портфелю целиком, по Источнику, по Активу.
 */
export type ValueChange = {
  /** Стоимость в Базе и в Снимке — как есть, включая обе категории измерения. */
  baselineValueUsd: number;
  snapshotValueUsd: number;
  /**
   * Изменение ДЕНЕГ: только те Активы, что оценены с обеих сторон. Активы,
   * сменившие оценённость, сюда не входят — они в двух полях ниже.
   */
  changeUsd: number;
  /**
   * Часть изменения, объяснимая количеством: «денег стало больше». Считается
   * приростом количества по цене Базы — это стоимость того, что прибавилось,
   * до того, как рынок куда-то сходил.
   */
  byQuantityUsd: number;
  /**
   * Часть изменения, объяснимая ценой: «рынок сходил». Считается движением
   * цены на количество Базы — это переоценка того, что уже лежало.
   */
  byPriceUsd: number;
  /**
   * Остаток: прирост количества, переоценённый движением цены. Честно
   * поделить его между количеством и ценой нельзя — если докупить вдвое
   * и цена вырастет вдвое, ровно половина прибавки принадлежит обоим
   * причинам сразу, и любое деление будет соглашением, а не фактом.
   * Поэтому он показан отдельным числом, а не размазан по двум предыдущим:
   * `changeUsd = byQuantityUsd + byPriceUsd + byBothUsd` выполняется точно.
   *
   * Обычно он мал: заметным он становится ровно тогда, когда деление
   * и правда неоднозначно.
   */
  byBothUsd: number;
  /** Стоимость Активов, появившихся в измерении. Это не прирост (см. заголовок файла). */
  enteredMeasurementUsd: number;
  /** Стоимость Активов, ушедших из измерения. Это не убыль. */
  leftMeasurementUsd: number;
};

/**
 * Количество тогда и сейчас. Обе стороны приведены к одному масштабу
 * умножением целого на степень десяти — точно, без плавающей точки на пути
 * количества (ADR-0003). Масштаб приходится сводить, потому что он у Актива
 * меняется: монета биржи вне справочника живёт с рабочими восемнадцатью
 * знаками, а после вписывания получает настоящие шесть, и ключ при этом
 * остаётся прежним.
 */
export type AmountChange = {
  /** Общее число знаков обеих сторон: наибольшее из двух. */
  decimals: number;
  baseline: bigint;
  snapshot: bigint;
  change: bigint;
};

export type AssetChange = ValueChange & {
  /** Тождественность Актива поперёк Снимков. Не symbol (см. заголовок файла). */
  assetKey: string;
  symbol: string;
  stable: boolean;
  baselinePriceUsd: number | undefined;
  snapshotPriceUsd: number | undefined;
  amount: AmountChange;
};

/** Почему Актив сменил категорию: движение денег или движение справочника. */
export type MeasurementReason =
  /** Актива не было в другом Снимке вовсе: его тогда не читали — или им не владели. */
  | "absent"
  /** Актив был, с количеством и без цены: деньги лежали, мерить их было нечем. */
  | "unpriced";

/** Актив, сменивший оценённость. Стоимость такой строки — не прирост и не убыль. */
export type MeasurementEntry = {
  assetKey: string;
  symbol: string;
  stable: boolean;
  /**
   * Стоимость строки в том Снимке, где Актив оценён: сколько именно
   * «появилось» или «ушло». Ровно на эту величину разница итогов расходится
   * с изменением денег.
   */
  valueUsd: number;
  /** Цена, которая появилась (или пропала). */
  priceUsd: number;
  reason: MeasurementReason;
  /**
   * Количество тогда и сейчас. У категории «появилось» оно бывает ненулевым
   * с обеих сторон — монета лежала на Адресе и до того, как её вписали
   * в справочник, — и это лучшее доказательство, что прирост тут ни при чём.
   */
  amount: AmountChange;
};

export type SourceChange = ValueChange & {
  sourceId: string;
  /** Название едет из Холдинга, как и в разрезах: Снимок самодостаточен. */
  title: string;
  kind: SourceKind;
};

export type AddressChange = ValueChange & {
  /** Ключ строки: Адрес либо `sourceRowKey` Источника, у которого Адреса нет. */
  key: string;
  address?: string;
  wallet?: string;
  /** Подпись строки: ярлык Кошелька, сам Адрес или название Источника. */
  title: string;
};

export type StabilityChange = ValueChange & {
  group: "stable" | "volatile";
};

/**
 * Дифф. Разбор случая обязателен: «сравнить не с чем» и «не изменилось» —
 * это разные ответы, и общий тип с нулями позволил бы показать первое как
 * второе. Поэтому не `changeUsd: number | undefined`, а два разных случая.
 */
export type SnapshotDiff = NoBaseline | Comparison;

/**
 * Базы нет: Снимок первый в истории либо все прочие моложе горизонта.
 * Это законный ответ, а не ошибка и не пустой Дифф.
 */
export type NoBaseline = {
  kind: "no-baseline";
  /** Момент Снимка, который сравнивать не с чем. */
  at: Date;
};

export type Comparison = {
  kind: "diff";
  at: Date;
  /**
   * Момент Базы. Едет вместе с числами и не отделяется от них: «выросло
   * на 300» без срока не значит ничего (CONTEXT.md, «Дифф»).
   */
  baselineAt: Date;
  /**
   * Сколько времени прошло между Базой и Снимком. Не равно горизонту: База —
   * последний Снимок старше суток, а он мог быть и двое суток назад, если
   * ночью падал узел и сборки браковались (ADR-0011).
   */
  spanMs: number;
  /** Изменение Портфеля целиком. */
  total: ValueChange;
  /**
   * Изменение по каждому Активу, кроме сменивших оценённость — те в двух
   * списках ниже. Актив, не оценённый ни там ни там, тоже здесь: количество
   * у него могло измениться, и молчать об этом не за чем — просто все его
   * денежные поля нулевые. По убыванию движения.
   */
  assets: AssetChange[];
  /** Появилось в измерении: было без цены или не читалось, стало с ценой. */
  enteredMeasurement: MeasurementEntry[];
  /** Ушло из измерения: было с ценой, стало без цены или не читается. */
  leftMeasurement: MeasurementEntry[];
  sources: SourceChange[];
  addresses: AddressChange[];
  stability: StabilityChange[];
  /**
   * Полнота обеих сторон. Едет с Диффом по той же причине, по которой едет
   * с разрезом: не ответивший Источник даёт просадку, которой не было,
   * и отличить её от настоящей по числу нельзя. В истории неполных Снимков
   * не лежит (ADR-0011), но Дифф — чистая функция, и свежесобранный Снимок
   * ей передать можно.
   */
  completeness: { baseline: SideCompleteness; snapshot: SideCompleteness };
};

/** Чего не хватает одной из сторон Диффа (CONTEXT.md, «Полнота»). */
export type SideCompleteness = {
  unavailableSources: Unavailable[];
  /** Отказы источника цен берутся у самого Снимка: их форма — его дело, а не Диффа. */
  priceFailures: Snapshot["priceFailures"];
};

// ─────────── Счёт ───────────

/**
 * Одна сторона одного Актива внутри одного набора Холдингов: сколько его
 * там лежит и почём.
 */
type Side = {
  symbol: string;
  stable: boolean;
  decimals: number;
  amount: bigint;
  /**
   * Цена лежит парой «Снимок + Актив» — одна на все Источники, где Актив
   * встретился, — поэтому берётся у первого встреченного Холдинга.
   * Отсутствие цены и есть неоценённость.
   */
  priceUsd: number | undefined;
  valueUsd: number;
};

/** Перевод количества в более крупный масштаб. Умножение целого точно (ADR-0003). */
function rescale(amount: bigint, from: number, to: number): bigint {
  return from === to ? amount : amount * 10n ** BigInt(to - from);
}

function addHolding(sides: Map<string, Side>, holding: Holding): void {
  const known = sides.get(holding.asset.key);
  const decimals = Math.max(known?.decimals ?? holding.asset.decimals, holding.asset.decimals);

  sides.set(holding.asset.key, {
    symbol: known?.symbol ?? holding.asset.symbol,
    // Как и в разрезах: строка честнее считается стабильной, только когда
    // стабильны все её Холдинги.
    stable: (known?.stable ?? true) && holding.asset.stable,
    decimals,
    amount:
      rescale(known?.amount ?? 0n, known?.decimals ?? decimals, decimals) +
      rescale(holding.amount, holding.asset.decimals, decimals),
    priceUsd: known?.priceUsd ?? holding.priceUsd,
    // Стоимость берётся у Холдинга, а не пересчитывается из количества и цены:
    // сумма Диффа обязана сходиться с итогом Снимка, а не приблизительно
    // повторять его.
    valueUsd: (known?.valueUsd ?? 0) + (holding.valueUsd ?? 0),
  });
}

/**
 * Холдинги Снимка, разложенные сперва по строкам разреза, потом по Активам.
 * Два уровня, а не один: категория Актива («деньги» или «измерение»)
 * определяется по всему Снимку сразу, а суммируется внутри строки.
 */
function sidesByRow(snapshot: Snapshot, rowKey: (holding: Holding) => string): Map<string, Map<string, Side>> {
  const rows = new Map<string, Map<string, Side>>();
  for (const holding of snapshot.holdings) {
    const key = rowKey(holding);
    let sides = rows.get(key);
    if (sides === undefined) {
      sides = new Map<string, Side>();
      rows.set(key, sides);
    }
    addHolding(sides, holding);
  }
  return rows;
}

/** Весь Снимок как одна строка: по нему считаются категории Активов и цены. */
const WHOLE = "portfolio";

function sidesOf(snapshot: Snapshot): Map<string, Side> {
  return sidesByRow(snapshot, () => WHOLE).get(WHOLE) ?? new Map<string, Side>();
}

/** Что стало с Активом между Базой и Снимком. */
type Category =
  /** Оценён с обеих сторон: разница — это деньги. */
  | "changed"
  /** Оценён в Снимке и не оценён в Базе. */
  | "entered"
  /** Оценён в Базе и не оценён в Снимке. */
  | "left"
  /** Не оценён ни там, ни там: количество могло измениться, стоимость — нет. */
  | "unmeasured";

function categorize(baseline: Side | undefined, snapshot: Side | undefined): Category {
  const inBaseline = baseline?.priceUsd !== undefined;
  const inSnapshot = snapshot?.priceUsd !== undefined;
  if (inBaseline && inSnapshot) return "changed";
  if (inSnapshot) return "entered";
  if (inBaseline) return "left";
  return "unmeasured";
}

/** Цены Актива с обеих сторон. Заводятся только для категории «changed». */
type PricePair = { baseline: number; snapshot: number };

function keysOf(...maps: ReadonlyMap<string, unknown>[]): string[] {
  return [...new Set(maps.flatMap((map) => [...map.keys()]))];
}

const NOTHING: ReadonlyMap<string, Side> = new Map<string, Side>();

/**
 * Изменение стоимости одного набора Холдингов — Портфеля целиком либо строки
 * разреза. Категория Актива и его цены берутся общими по Снимку: Актив,
 * появившийся в измерении, не должен выглядеть приростом в одном Источнике
 * лишь потому, что в другом он тоже есть.
 */
function changeIn(
  baseline: ReadonlyMap<string, Side>,
  snapshot: ReadonlyMap<string, Side>,
  categories: ReadonlyMap<string, Category>,
  prices: ReadonlyMap<string, PricePair>,
): ValueChange {
  let baselineValueUsd = 0;
  let snapshotValueUsd = 0;
  let changeUsd = 0;
  let byQuantityUsd = 0;
  let byPriceUsd = 0;
  let enteredMeasurementUsd = 0;
  let leftMeasurementUsd = 0;

  for (const key of keysOf(baseline, snapshot)) {
    const was = baseline.get(key);
    const now = snapshot.get(key);
    const wasValueUsd = was?.valueUsd ?? 0;
    const nowValueUsd = now?.valueUsd ?? 0;
    baselineValueUsd += wasValueUsd;
    snapshotValueUsd += nowValueUsd;

    switch (categories.get(key)) {
      case "entered":
        enteredMeasurementUsd += nowValueUsd;
        break;
      case "left":
        leftMeasurementUsd += wasValueUsd;
        break;
      case "changed": {
        const price = prices.get(key)!;
        // Количество приводится к числу с плавающей точкой только здесь, на
        // границе оценки, — там же, где это делает сборка Снимка (ADR-0003).
        const wasAmount = was === undefined ? 0 : toDecimalNumber(was.amount, was.decimals);
        const nowAmount = now === undefined ? 0 : toDecimalNumber(now.amount, now.decimals);
        changeUsd += nowValueUsd - wasValueUsd;
        byQuantityUsd += (nowAmount - wasAmount) * price.baseline;
        byPriceUsd += (price.snapshot - price.baseline) * wasAmount;
        break;
      }
      default:
        // «unmeasured»: стоимости нет ни с одной стороны, менять нечему.
        break;
    }
  }

  return {
    baselineValueUsd,
    snapshotValueUsd,
    changeUsd,
    byQuantityUsd,
    byPriceUsd,
    // Остаток берётся вычитанием, а не перемножением разностей: так три
    // слагаемых складываются в изменение точно, включая расхождения
    // округления между стоимостью Холдинга и произведением цены на количество.
    byBothUsd: changeUsd - byQuantityUsd - byPriceUsd,
    enteredMeasurementUsd,
    leftMeasurementUsd,
  };
}

function amountChange(baseline: Side | undefined, snapshot: Side | undefined): AmountChange {
  const decimals = Math.max(baseline?.decimals ?? 0, snapshot?.decimals ?? 0);
  const was = baseline === undefined ? 0n : rescale(baseline.amount, baseline.decimals, decimals);
  const now = snapshot === undefined ? 0n : rescale(snapshot.amount, snapshot.decimals, decimals);
  return { decimals, baseline: was, snapshot: now, change: now - was };
}

/** Насколько строка вообще шевельнулась: и деньгами, и сменой оценённости. */
function motionOf(change: ValueChange): number {
  return (
    Math.abs(change.changeUsd) + change.enteredMeasurementUsd + change.leftMeasurementUsd
  );
}

function byMotionDesc(a: ValueChange, b: ValueChange): number {
  return motionOf(b) - motionOf(a);
}

function byValueDesc(a: { valueUsd: number }, b: { valueUsd: number }): number {
  return b.valueUsd - a.valueUsd;
}

/**
 * Подписи строк разреза. Берутся сперва из Базы, потом из Снимка, чтобы
 * победила свежая: переименование Кошелька применяется ко всей истории,
 * и один Кошелёк не должен выглядеть на Диффе двумя.
 */
function labelsOf<Label>(
  snapshot: Snapshot,
  baseline: Snapshot,
  rowKey: (holding: Holding) => string,
  labelOf: (holding: Holding) => Label,
): Map<string, Label> {
  const labels = new Map<string, Label>();
  for (const holding of [...baseline.holdings, ...snapshot.holdings]) {
    labels.set(rowKey(holding), labelOf(holding));
  }
  return labels;
}

/**
 * Общий механизм разреза Диффа: строки Базы и Снимка сводятся по одному
 * ключу, каждая считается тем же `changeIn`, что и Портфель целиком.
 */
function changesByRow<Row extends ValueChange>(
  snapshot: Snapshot,
  baseline: Snapshot,
  categories: ReadonlyMap<string, Category>,
  prices: ReadonlyMap<string, PricePair>,
  rowKey: (holding: Holding) => string,
  rowOf: (key: string, change: ValueChange) => Row,
): Row[] {
  const was = sidesByRow(baseline, rowKey);
  const now = sidesByRow(snapshot, rowKey);

  return keysOf(was, now)
    .map((key) => rowOf(key, changeIn(was.get(key) ?? NOTHING, now.get(key) ?? NOTHING, categories, prices)))
    .sort(byMotionDesc);
}

function completenessOf(snapshot: Snapshot): SideCompleteness {
  return {
    unavailableSources: snapshot.unavailableSources,
    priceFailures: snapshot.priceFailures,
  };
}

/** Ключ строки разреза по Адресу; у Источника без Адреса он свой (см. slices). */
function addressRowKey(holding: Holding): string {
  return holding.address ?? sourceRowKey(holding.sourceId);
}

/**
 * Дифф Снимка от Базы. Отсутствие Базы — законный вход: сравнить не с чем,
 * и ответ так и говорит.
 */
export function diffSnapshots(snapshot: Snapshot, baseline: Snapshot | undefined): SnapshotDiff {
  if (baseline === undefined) {
    return { kind: "no-baseline", at: snapshot.at };
  }

  const was = sidesOf(baseline);
  const now = sidesOf(snapshot);

  const categories = new Map<string, Category>();
  const prices = new Map<string, PricePair>();
  for (const key of keysOf(was, now)) {
    const wasSide = was.get(key);
    const nowSide = now.get(key);
    const category = categorize(wasSide, nowSide);
    categories.set(key, category);
    if (category === "changed") {
      prices.set(key, { baseline: wasSide!.priceUsd!, snapshot: nowSide!.priceUsd! });
    }
  }

  const assets: AssetChange[] = [];
  const enteredMeasurement: MeasurementEntry[] = [];
  const leftMeasurement: MeasurementEntry[] = [];

  for (const [key, category] of categories) {
    const wasSide = was.get(key);
    const nowSide = now.get(key);
    const side = nowSide ?? wasSide!;
    const amount = amountChange(wasSide, nowSide);

    if (category === "entered" || category === "left") {
      const measured = category === "entered" ? nowSide! : wasSide!;
      const other = category === "entered" ? wasSide : nowSide;
      (category === "entered" ? enteredMeasurement : leftMeasurement).push({
        assetKey: key,
        symbol: side.symbol,
        stable: side.stable,
        valueUsd: measured.valueUsd,
        priceUsd: measured.priceUsd!,
        // Актив, которого в другом Снимке нет вовсе, и Актив, который там был
        // без цены, — разные истории: первая может оказаться и покупкой,
        // вторая заведомо про справочник (см. заголовок файла).
        reason: other === undefined ? "absent" : "unpriced",
        amount,
      });
      continue;
    }

    assets.push({
      assetKey: key,
      symbol: side.symbol,
      stable: side.stable,
      baselinePriceUsd: wasSide?.priceUsd,
      snapshotPriceUsd: nowSide?.priceUsd,
      amount,
      ...changeIn(
        wasSide === undefined ? NOTHING : new Map([[key, wasSide]]),
        nowSide === undefined ? NOTHING : new Map([[key, nowSide]]),
        categories,
        prices,
      ),
    });
  }

  const sourceLabels = labelsOf(
    snapshot,
    baseline,
    (holding) => holding.sourceId,
    (holding) => ({ title: holding.sourceTitle, kind: holding.sourceKind }),
  );
  const addressLabels = labelsOf(snapshot, baseline, addressRowKey, (holding) => ({
    address: holding.address,
    wallet: holding.wallet,
    sourceTitle: holding.sourceTitle,
  }));

  return {
    kind: "diff",
    at: snapshot.at,
    baselineAt: baseline.at,
    spanMs: snapshot.at.getTime() - baseline.at.getTime(),
    total: changeIn(was, now, categories, prices),
    assets: assets.sort(byMotionDesc),
    enteredMeasurement: enteredMeasurement.sort(byValueDesc),
    leftMeasurement: leftMeasurement.sort(byValueDesc),
    sources: changesByRow(
      snapshot,
      baseline,
      categories,
      prices,
      (holding) => holding.sourceId,
      // Ключ строки берётся из Холдинга, а подписи собраны по тем же
      // Холдингам, поэтому подпись есть всегда.
      (sourceId, change) => ({ sourceId, ...sourceLabels.get(sourceId)!, ...change }),
    ),
    addresses: changesByRow(
      snapshot,
      baseline,
      categories,
      prices,
      addressRowKey,
      (key, change) => {
        const label = addressLabels.get(key)!;
        return {
          key,
          ...(label.address === undefined ? {} : { address: label.address }),
          ...(label.wallet === undefined ? {} : { wallet: label.wallet }),
          // Строка без Адреса подписана Источником: биржа стоит в разрезе
          // рядом с Кошельками как ещё одно место, где лежат средства.
          title: label.wallet ?? label.address ?? label.sourceTitle,
          ...change,
        };
      },
    ),
    stability: changesByRow(
      snapshot,
      baseline,
      categories,
      prices,
      (holding) => (holding.asset.stable ? "stable" : "volatile"),
      (key, change) => ({ group: key === "stable" ? "stable" : "volatile", ...change }),
    ),
    completeness: {
      baseline: completenessOf(baseline),
      snapshot: completenessOf(snapshot),
    },
  };
}
