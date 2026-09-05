import { decodeWatchlist, encodeWatchlist, watchlistFromConfig } from "@crypto-tracker/domain/watchlist";
import type { Watchlist } from "@crypto-tracker/domain/watchlist";
import type { Config } from "@crypto-tracker/domain/types";
import { decodeServerImport, encodeServerImport } from "./watchlistImport";
import type { ServerImport } from "./watchlistImport";

/**
 * Единственное место, знающее про localStorage, — как transport.ts знает
 * про fetch. Всё остальное работает со Списком как с обычным значением.
 *
 * Версия в ключе намеренная: когда форма записи изменится, старые данные
 * не будут молча истолкованы по-новому.
 */
const KEY = "crypto-tracker/watchlist/v1";

/**
 * Прошлое состояние Списка. Пишется перед каждой правкой, чтобы неверное
 * движение — убранный не тот Адрес, восстановление не из той копии —
 * можно было отменить, не собирая Список заново по памяти.
 *
 * Защищает от ошибки внутри приложения, но не от очистки данных сайта:
 * от неё защищает только копия, вынесенная наружу.
 */
const PREVIOUS_KEY = "crypto-tracker/watchlist/previous/v1";

/**
 * Отметка о состоявшемся переезде Списка на сервер (ADR-0009). Лежит рядом
 * со Списком, потому что говорит о нём же — кто ему хозяин.
 */
const IMPORTED_KEY = "crypto-tracker/watchlist/imported/v1";

export type Loaded = {
  list: Watchlist;
  /** Список взят из файла конфигурации: в браузере его ещё нет (ADR-0005). */
  seeded: boolean;
  /** Записи, которые не удалось прочитать. Молча они не пропадают. */
  dropped: string[];
};

/**
 * Достаёт Список из браузера, а если его там нет — берёт зерно из файла.
 *
 * Недоступное хранилище (приватное окно, запрет на данные сайта) — это тоже
 * «списка нет»: работать с зерном из файла можно, просто правки не переживут
 * перезагрузку. О том, что они не переживут, говорит canPersist.
 */
export function loadWatchlist(base: Config): Loaded {
  let raw: string | null = null;
  try {
    raw = window.localStorage.getItem(KEY);
  } catch {
    raw = null;
  }

  if (raw === null) {
    return { list: watchlistFromConfig(base), seeded: true, dropped: [] };
  }

  const decoded = decodeWatchlist(raw);
  if (decoded === undefined) {
    // Испорченное хранилище не выдаётся за пустой Список: пустой Список
    // означал бы, что владелец ничего не отслеживает, а это неправда.
    return { list: watchlistFromConfig(base), seeded: true, dropped: [raw.slice(0, 120)] };
  }

  return { list: decoded.list, seeded: false, dropped: decoded.dropped };
}

/** Ложь означает, что правка не переживёт перезагрузку, и об этом надо сказать. */
export function saveWatchlist(list: Watchlist): boolean {
  try {
    const previous = window.localStorage.getItem(KEY);
    if (previous !== null) {
      window.localStorage.setItem(PREVIOUS_KEY, previous);
    }
    window.localStorage.setItem(KEY, encodeWatchlist(list));
    return true;
  } catch {
    return false;
  }
}

/**
 * Список, каким он был до последней правки. undefined означает, что правок
 * ещё не было — отменять нечего.
 */
export function loadPreviousWatchlist(): Watchlist | undefined {
  try {
    const raw = window.localStorage.getItem(PREVIOUS_KEY);
    return raw === null ? undefined : decodeWatchlist(raw)?.list;
  } catch {
    return undefined;
  }
}

/**
 * Состоялся ли переезд Списка на сервер. Отметка переживает перезагрузку:
 * без неё страница после каждой снова объявляла бы хозяином браузер.
 */
export function loadServerImport(): ServerImport | undefined {
  try {
    return decodeServerImport(window.localStorage.getItem(IMPORTED_KEY));
  } catch {
    return undefined;
  }
}

/**
 * Запомнить переезд. Недоступное хранилище здесь не беда, о которой надо
 * кричать отдельно: о нём уже сказано по поводу самого Списка, а забытая
 * отметка всего лишь предложит залить ещё раз и получить внятный отказ.
 */
export function saveServerImport(mark: ServerImport): void {
  try {
    window.localStorage.setItem(IMPORTED_KEY, encodeServerImport(mark));
  } catch {
    // Хранилища нет — переезд от этого не отменяется, он уже на сервере.
  }
}

/** Забыть Список в браузере: следующее чтение возьмёт зерно из файла. */
export function forgetWatchlist(): void {
  try {
    window.localStorage.removeItem(KEY);
  } catch {
    // Нечего забывать: хранилища нет вовсе.
  }
}
