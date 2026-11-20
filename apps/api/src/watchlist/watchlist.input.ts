import { PERP_DEX_IDS } from "@crypto-tracker/domain/types";
import { FAMILIES, type Family } from "@crypto-tracker/domain/watchlist";
import { WatchlistRejected } from "./watchlist.errors";

/**
 * Разбор тела запроса руками.
 *
 * Библиотека декораторов сюда не ставится: проверок здесь на десяток строк,
 * а Адрес всё равно проверяется доменом — тем же кодом, что и на фронте.
 * Схема в декораторах повторила бы формы полей и создала второе место,
 * где написано, что такое семейство Сетей.
 */

/**
 * Перп-дексы, которые система умеет читать. Список закрыт типом домена
 * (`Watchlist.perpDexes`), а не базой: строки таблицы третий декс примут
 * без миграции, но читать его всё равно будет некому, пока его не научится
 * читать домен.
 */
export const PERP_DEXES = PERP_DEX_IDS;

export type PerpDex = (typeof PERP_DEXES)[number];

export type PerpDexFlags = Record<PerpDex, boolean>;

/** Заводимый Адрес: ровно то, что владелец может о нём сообщить. */
export type AddInput = {
  family: Family;
  address: string;
  wallet?: string;
  perp?: boolean;
};

export type ImportInput = {
  entries: AddInput[];
  perpDexes: PerpDexFlags;
};

const invalid = (message: string, address?: string): WatchlistRejected =>
  new WatchlistRejected("invalid", message, address);

function fields(body: unknown, what: string): Record<string, unknown> {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    throw invalid(`${what} должно быть объектом`);
  }
  return body as Record<string, unknown>;
}

function optionalText(value: unknown, what: string): string | undefined {
  // null — это «ярлыка нет», а не ошибка: снять подпись владелец вправе.
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") throw invalid(`${what} должно быть строкой`);
  const trimmed = value.trim();
  return trimmed === "" ? undefined : trimmed;
}

function optionalFlag(value: unknown, what: string): boolean | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "boolean") throw invalid(`${what} должно быть true или false`);
  return value;
}

/**
 * Заводимый Адрес. Семейство проверяется здесь, а сам Адрес — уже сервисом:
 * прочитать его без семейства нечем, а причина отказа у них разная.
 */
export function parseAdd(body: unknown, what = "Тело запроса"): AddInput {
  const raw = fields(body, what);

  const family = FAMILIES.find((known) => known === raw["family"]);
  if (family === undefined) {
    throw invalid(`${what}: семейство Сетей должно быть одним из ${FAMILIES.join(", ")}`);
  }

  const address = raw["address"];
  if (typeof address !== "string" || address.trim() === "") {
    throw invalid(`${what}: Адрес не вписан`);
  }

  const wallet = optionalText(raw["wallet"], `${what}: ярлык Кошелька`);
  const perp = optionalFlag(raw["perp"], `${what}: признак перп-декса`);

  return {
    family,
    address,
    ...(wallet === undefined ? {} : { wallet }),
    ...(perp === undefined ? {} : { perp }),
  };
}

/** Переименование. `null` и пустая строка снимают подпись: пустая подписью не является. */
export function parseRename(body: unknown): string | undefined {
  const raw = fields(body, "Тело запроса");
  if (!("wallet" in raw)) {
    throw invalid("Тело запроса: не задан ярлык Кошелька");
  }
  return optionalText(raw["wallet"], "Ярлык Кошелька");
}

export function parseImport(body: unknown): ImportInput {
  const raw = fields(body, "Тело запроса");

  const entries = raw["entries"];
  if (!Array.isArray(entries)) {
    throw invalid("Тело запроса: entries должно быть списком Адресов");
  }

  const dexes = raw["perpDexes"] === undefined ? {} : fields(raw["perpDexes"], "perpDexes");

  return {
    entries: entries.map((entry, index) => parseAdd(entry, `Запись №${index + 1}`)),
    perpDexes: Object.fromEntries(
      PERP_DEXES.map((dex) => [dex, optionalFlag(dexes[dex], `perpDexes.${dex}`) === true]),
    ) as PerpDexFlags,
  };
}
