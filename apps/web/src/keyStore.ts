/**
 * Ключи внешних источников, введённые владельцем в этом браузере.
 *
 * Рядом со Списком (watchlistStore.ts) по той же причине: ключ — данные
 * владельца, а не настройка сборки. Сборка для Pages публичная, поэтому
 * вшитых ключей в ней нет вовсе; ключ живёт в localStorage и читается
 * transport.ts в момент каждого запроса.
 *
 * Версия в ключе намеренная: форма записи когда-нибудь изменится, и старые
 * данные не должны быть молча истолкованы по-новому.
 */
export const KEY_NAMES = ["coingecko", "toncenter"] as const;

export type KeyName = (typeof KEY_NAMES)[number];

export type BrowserKeys = {
  coingecko?: string;
  toncenter?: string;
};

export const KEY_TITLES: Record<KeyName, string> = {
  coingecko: "CoinGecko",
  toncenter: "toncenter",
};

const STORAGE_KEY = "crypto-tracker/keys/v1";

/**
 * Пустая строка после обрезки пробелов — отсутствие ключа: ключ, вставленный
 * из мессенджера с переводом строки по краю, не отличается от чистого.
 */
export function normalizeKey(value: unknown): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed === "" ? undefined : trimmed;
}

/** Оставляет только известные ключи, обрезает края и выбрасывает пустые. */
export function normalizeKeys(input: unknown): BrowserKeys {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    return {};
  }
  const fields = input as Record<string, unknown>;
  const keys: BrowserKeys = {};
  for (const name of KEY_NAMES) {
    const value = normalizeKey(fields[name]);
    if (value !== undefined) {
      keys[name] = value;
    }
  }
  return keys;
}

/** Меняет один ключ, не трогая второй; пустое значение убирает ключ. */
export function setBrowserKey(keys: BrowserKeys, name: KeyName, value: string): BrowserKeys {
  const next: BrowserKeys = { ...keys };
  const normalized = normalizeKey(value);
  if (normalized === undefined) {
    delete next[name];
  } else {
    next[name] = normalized;
  }
  return next;
}

/** Имена заданных ключей в постоянном порядке — для текста и ссылки. */
export function presentKeyNames(keys: BrowserKeys | undefined): KeyName[] {
  return KEY_NAMES.filter((name) => normalizeKey(keys?.[name]) !== undefined);
}

/**
 * Доступ к localStorage может бросать не только на чтении и записи, но и на
 * самом обращении к свойству (запрет на данные сайта). Поэтому и оно внутри try.
 */
function storage(): Storage | undefined {
  try {
    return typeof window === "undefined" ? undefined : window.localStorage;
  } catch {
    return undefined;
  }
}

export function decodeKeys(raw: string | null): BrowserKeys {
  if (raw === null) {
    return {};
  }
  try {
    return normalizeKeys(JSON.parse(raw));
  } catch {
    return {};
  }
}

export function encodeKeys(keys: BrowserKeys): string {
  return JSON.stringify(normalizeKeys(keys));
}

/**
 * Недоступное хранилище — это работа без ключей, а не падение: без ключа
 * приложение всё равно собирает Снимок, просто упирается в общие лимиты.
 */
export function loadKeys(): BrowserKeys {
  try {
    const store = storage();
    return store === undefined ? {} : decodeKeys(store.getItem(STORAGE_KEY));
  } catch {
    return {};
  }
}

/**
 * Ложь означает, что ключ не переживёт перезагрузку. Интерфейс обязан сказать
 * об этом, а не показать «сохранено» поверх неподтверждённой записи.
 */
export function saveKeys(keys: BrowserKeys): boolean {
  const store = storage();
  if (store === undefined) {
    return false;
  }
  try {
    store.setItem(STORAGE_KEY, encodeKeys(keys));
    return true;
  } catch {
    return false;
  }
}

/** Ключ из браузера на момент запроса; undefined — ключа нет. */
export function browserKey(name: KeyName): string | undefined {
  return normalizeKey(loadKeys()[name]);
}
