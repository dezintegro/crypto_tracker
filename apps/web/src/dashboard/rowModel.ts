import type { AddressRow, AssetPlace, AssetRow, SourceRow } from "@crypto-tracker/domain/slices";
import { addressIdentity } from "@crypto-tracker/domain/watchlist";
import type { WatchedEntry } from "@crypto-tracker/domain/watchlist";

/**
 * Модель строки: что стоит в имени и в подписи у строки любого разреза.
 * Строка на главной, в панели и в хвосте устроена одинаково — имя жирно,
 * подпись под ним, деньги справа, — и разрезы различаются только тем,
 * что эти функции кладут в имя и в подпись. Подпись отвечает «где» или
 * «что», а не считает формы.
 */

/** Русское согласование числительного: 1 форма, 2 формы, 5 форм. */
export function plural(count: number, one: string, few: string, many: string): string {
  const mod10 = count % 10;
  const mod100 = count % 100;
  const word =
    mod10 === 1 && mod100 !== 11 ? one : mod10 >= 2 && mod10 <= 4 && (mod100 < 10 || mod100 >= 20) ? few : many;
  return `${count} ${word}`;
}

/** Перечисление без повторов; длинное сокращается, но число названо целиком. */
export function nameList(names: string[], max = 4): string {
  const unique = [...new Set(names)];
  if (unique.length <= max) {
    return unique.join(", ");
  }
  return `${unique.slice(0, max).join(", ")} и ещё ${unique.length - max}`;
}

/**
 * Источники, в которых лежит Актив, — перечислением и без повторов. Мест
 * в одном Источнике бывает несколько: один Актив на двух Адресах владельца
 * в одной Сети — это две записи, но Источник у них один.
 */
export function sourceTitles(places: AssetPlace[]): string {
  return [...new Set(places.map((place) => place.sourceTitle))].join(", ");
}

/**
 * Сокращение Адреса до начала и конца: две строки шестнадцатеричных цифр
 * целиком неразличимы на глаз. Полная запись остаётся в тултипе.
 */
export function shortAddress(address: string): string {
  return address.length > 14 ? `${address.slice(0, 6)}…${address.slice(-4)}` : address;
}

export function kindTitle(kind: SourceRow["kind"]): string {
  switch (kind) {
    case "onchain":
      return "он-чейн";
    case "perp-dex":
      return "перп-декс";
    case "exchange":
      return "биржа";
    case "manual":
      return "вручную";
  }
}

// ─────────── Пыль ───────────

/** Дешевле цента — пыль: такая строка весит в панели столько же, сколько тысячи. */
export const DUST_USD = 0.01;
/** Меньше десятой процента своей строки — тоже пыль, сколько бы ни стоила. */
export const DUST_SHARE = 0.001;

/**
 * Пыль ли это. Место без цены пылью не бывает: его стоимость неизвестна,
 * и спрятать его значило бы тихо занизить строку.
 */
export function isDust(valueUsd: number | undefined, rowValueUsd: number): boolean {
  if (valueUsd === undefined) {
    return false;
  }
  return valueUsd < DUST_USD || (rowValueUsd > 0 && valueUsd / rowValueUsd < DUST_SHARE);
}

/** Делит строки на видимые и пыль; сумма пыли нужна свёрнутой строке. */
export function splitDust<T>(
  items: T[],
  valueOf: (item: T) => number | undefined,
  rowValueUsd: number,
): { kept: T[]; dust: T[]; dustValueUsd: number } {
  const kept: T[] = [];
  const dust: T[] = [];
  let dustValueUsd = 0;
  for (const item of items) {
    const value = valueOf(item);
    if (isDust(value, rowValueUsd)) {
      dust.push(item);
      dustValueUsd += value ?? 0;
    } else {
      kept.push(item);
    }
  }
  return { kept, dust, dustValueUsd };
}

// ─────────── Подписи строк ───────────

/**
 * Строка Актива: где лежит и стабилен ли. При нескольких формах (не пыли)
 * впереди их число — один symbol может стоять у разных строк, и подпись Источниками
 * ставится всегда, чтобы их различить.
 */
export function assetSub(row: AssetRow): string {
  const kept = splitDust(row.places, (place) => place.valueUsd, row.valueUsd).kept;
  // Формы-пыль не в счёт: мостовые копейки не делают USDT «тремя формами».
  const forms = splitDust(row.forms, (form) => form.valueUsd, row.valueUsd).kept.length;
  const parts: string[] = [];
  if (forms > 1) {
    parts.push(plural(forms, "форма", "формы", "форм"));
  }
  const where = nameList(kept.map((place) => place.sourceTitle));
  if (where !== "") {
    parts.push(where);
  }
  if (row.stable) {
    parts.push("стабильный");
  }
  if (row.hasUnpriced) {
    parts.push("часть без цены");
  }
  return parts.join(" · ");
}

/**
 * Строка Адреса: в каких Сетях и какие Активы. У строки без Адреса — биржи —
 * имя уже называет Источник, поэтому впереди стоит её вид.
 */
export function addressSub(row: AddressRow): string {
  const parts: string[] = [];
  if (row.address === undefined) {
    if (row.sourceKind !== undefined) {
      parts.push(kindTitle(row.sourceKind));
    }
  } else {
    const sources = splitDust(row.sources, (source) => source.valueUsd, row.valueUsd).kept;
    parts.push(nameList(sources.map((source) => source.title)));
  }
  const assets = splitDust(row.assets, (asset) => asset.valueUsd, row.valueUsd).kept;
  parts.push(nameList(assets.map((asset) => asset.symbol)));
  if (row.hasUnpriced) {
    parts.push("часть без цены");
  }
  return parts.filter((part) => part !== "").join(" · ");
}

/** Имя строки Адреса: ярлык Кошелька словом, иначе сокращённый Адрес моноширинным. */
export function addressTitle(row: AddressRow): { text: string; mono: boolean } {
  if (row.wallet !== undefined) {
    return { text: row.wallet, mono: false };
  }
  if (row.address !== undefined) {
    return { text: shortAddress(row.address), mono: true };
  }
  return { text: row.title, mono: false };
}

/** Строка Источника: вид и Активы, которые в нём лежат. */
export function sourceSub(row: SourceRow): string {
  const kept = splitDust(row.places, (place) => place.valueUsd, row.valueUsd).kept;
  return [kindTitle(row.kind), nameList(kept.map((place) => place.symbol))]
    .filter((part) => part !== "")
    .join(" · ");
}

/**
 * Адрес, если он один на все Места: тогда он поднимается в строку под
 * суммой, а не повторяется в каждой строке.
 */
export function singleAddress(places: AssetPlace[]): string | undefined {
  const first = places[0]?.address;
  if (first === undefined) {
    return undefined;
  }
  return places.every((place) => place.address === first) ? first : undefined;
}

/**
 * Ключ Актива в Источнике → строка разреза по Активу. Нужен панели
 * Источника: её строки ведут символом в панель Актива, а Место знает
 * только свой ключ.
 */
export function assetIdentityByKey(rows: AssetRow[]): Map<string, string> {
  const map = new Map<string, string>();
  for (const row of rows) {
    for (const place of row.places) {
      map.set(place.assetKey, row.identity);
    }
  }
  return map;
}

/**
 * Подсказка под строками Адресов: ярлыки есть в продукте, но ничто к ним
 * не ведёт. Текст согласуется с числом Адресов без ярлыка.
 */
export function labelNudge(entries: WatchedEntry[]): { text: string; link: string } | undefined {
  const unlabeled = entries.filter((entry) => entry.wallet === undefined || entry.wallet.trim() === "").length;
  if (unlabeled === 0) {
    return undefined;
  }
  if (unlabeled === entries.length) {
    return { text: "Ни у одного Адреса нет ярлыка Кошелька.", link: "Дать ярлыки" };
  }
  const noun = unlabeled % 10 === 1 && unlabeled % 100 !== 11 ? "Адреса" : "Адресов";
  return {
    text: `У ${unlabeled} ${noun} нет ярлыка Кошелька.`,
    link: unlabeled === 1 ? "Дать ярлык" : "Дать ярлыки",
  };
}

/**
 * Тот же ли это Адрес. Одна запись бывает несколькими строками: контрольная
 * сумма и строчные у EVM, EQ/UQ/сырая форма у TON, base58 и hex у Tron, —
 * поэтому сравнивается тождественность Адреса, а не текст (как в relabel).
 */
function sameAddress(entry: WatchedEntry, address: string): boolean {
  return addressIdentity(entry.family, address) === addressIdentity(entry.family, entry.address);
}

/** Запись Списка для Адреса из Снимка: туда ведёт «Дать ярлык Кошельку». */
export function findEntry(entries: WatchedEntry[], address: string): WatchedEntry | undefined {
  return entries.find((entry) => sameAddress(entry, address));
}

/** Что Снимок знает об Адресе Списка: стоимость и Источники. */
export function entrySummary(
  entry: WatchedEntry,
  rows: AddressRow[],
): { valueUsd: number; sources: string } | undefined {
  const row = rows.find((candidate) => candidate.address !== undefined && sameAddress(entry, candidate.address));
  if (row === undefined) {
    return undefined;
  }
  const sources = splitDust(row.sources, (source) => source.valueUsd, row.valueUsd).kept;
  return { valueUsd: row.valueUsd, sources: nameList(sources.map((source) => source.title)) };
}
