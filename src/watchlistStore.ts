import { decodeWatchlist, encodeWatchlist, watchlistFromConfig } from "./domain/watchlist";
import type { Watchlist } from "./domain/watchlist";
import type { Config } from "./domain/types";

/**
 * Единственное место, знающее про localStorage, — как transport.ts знает
 * про fetch. Всё остальное работает со Списком как с обычным значением.
 *
 * Версия в ключе намеренная: когда форма записи изменится, старые данные
 * не будут молча истолкованы по-новому.
 */
const KEY = "crypto-tracker/watchlist/v1";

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
    window.localStorage.setItem(KEY, encodeWatchlist(list));
    return true;
  } catch {
    return false;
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
