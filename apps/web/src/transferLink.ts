import { decodeWatchlist, mergeWatchlists } from "@crypto-tracker/domain/watchlist";
import type { WatchedEntry, Watchlist } from "@crypto-tracker/domain/watchlist";
import {
  KEY_NAMES,
  normalizeKey,
  normalizeKeys,
  presentKeyNames,
} from "./keyStore";
import type { BrowserKeys, KeyName } from "./keyStore";

/**
 * Разовый перенос Списка (и по желанию ключей) на другое устройство ссылкой.
 *
 *   <адрес сайта>#/import/v1.<данные>
 *
 * Данные — base64url от deflate-raw (`CompressionStream`) от JSON
 * `{ "entries": [...], "keys"?: {...} }`. Всё после `#` браузер на сервер
 * не отправляет, поэтому GitHub содержимое ссылки не видит.
 *
 * Префикс `v1.` даёт сменить формат, не ломая старые ссылки молча:
 * незнакомая версия говорит, что ссылка из более новой версии трекера.
 */
export const IMPORT_ROUTE_PREFIX = "#/import/";

export type TransferLinkData = {
  list: Watchlist;
  /** Записи, которые разбор отбросил; о них надо сказать владельцу. */
  dropped: string[];
  keys?: BrowserKeys;
};

export type TransferReadResult =
  | { ok: true; data: TransferLinkData }
  | { ok: false; reason: "corrupted" | "newer" };

export type AppliedTransfer = {
  list: Watchlist;
  added: number;
  known: number;
  keys: BrowserKeys;
  /** Какие ключи из ссылки заменят уже имеющиеся в этом браузере. */
  replacedKeys: KeyName[];
  keysChanged: boolean;
};

export function isImportRoute(hash: string): boolean {
  return hash === "#/import" || hash.startsWith(IMPORT_ROUTE_PREFIX);
}

/** Ссылка с текущим адресом сайта: dev ведёт на localhost, Pages — на Pages. */
export async function createTransferLink(
  baseUrl: string,
  list: Watchlist,
  keys?: BrowserKeys,
): Promise<string> {
  const encoded = await encodeTransferData(list, keys);
  return `${baseUrl}#/import/v1.${encoded}`;
}

async function encodeTransferData(list: Watchlist, keys?: BrowserKeys): Promise<string> {
  const payload: { entries: WatchedEntry[]; keys?: BrowserKeys } = { entries: list.entries };
  const cleaned = normalizeKeys(keys);
  if (presentKeyNames(cleaned).length > 0) {
    payload.keys = cleaned;
  }
  const bytes = new TextEncoder().encode(JSON.stringify(payload));
  const compressed = await runStream(bytes, new CompressionStream("deflate-raw"));
  return encodeBase64Url(compressed);
}

/** Принимает как хэш из адресной строки, так и ссылку целиком. */
export async function readTransferLink(input: string): Promise<TransferReadResult> {
  const at = input.indexOf(IMPORT_ROUTE_PREFIX);
  if (at === -1) {
    return corrupted();
  }
  const raw = input.slice(at + IMPORT_ROUTE_PREFIX.length);

  const version = /^v(\d+)\./.exec(raw);
  if (version === null) {
    return corrupted();
  }
  if (version[1] !== "1") {
    return { ok: false, reason: "newer" };
  }

  const encoded = raw.slice(version[0].length);
  if (encoded === "") {
    return corrupted();
  }
  const compressed = decodeBase64Url(encoded);
  if (compressed === undefined) {
    return corrupted();
  }

  let bytes: Uint8Array;
  try {
    bytes = await runStream(compressed, new DecompressionStream("deflate-raw"));
  } catch {
    return corrupted();
  }

  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return corrupted();
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return corrupted();
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return corrupted();
  }
  const fields = parsed as Record<string, unknown>;
  if (!Array.isArray(fields["entries"])) {
    return corrupted();
  }

  let keys: BrowserKeys | undefined;
  if (Object.prototype.hasOwnProperty.call(fields, "keys") && fields["keys"] !== undefined) {
    const rawKeys = fields["keys"];
    if (typeof rawKeys !== "object" || rawKeys === null || Array.isArray(rawKeys)) {
      return corrupted();
    }
    const keyFields = rawKeys as Record<string, unknown>;
    for (const name of KEY_NAMES) {
      if (keyFields[name] !== undefined && typeof keyFields[name] !== "string") {
        return corrupted();
      }
    }
    const cleaned = normalizeKeys(keyFields);
    if (presentKeyNames(cleaned).length > 0) {
      keys = cleaned;
    }
  }

  const decoded = decodeWatchlist(text);
  if (decoded === undefined) {
    return corrupted();
  }

  return {
    ok: true,
    data: {
      list: decoded.list,
      dropped: decoded.dropped,
      ...(keys === undefined ? {} : { keys }),
    },
  };
}

/**
 * Слияние Списка из ссылки с текущим — той же доклейкой, что у «Восстановить»:
 * замена стёрла бы Адреса, заведённые на этом устройстве. Ключи из ссылки
 * заменяют одноимённые имеющиеся; второй ключ, которого в ссылке нет, остаётся.
 */
export function applyTransfer(
  into: Watchlist,
  currentKeys: BrowserKeys,
  data: TransferLinkData,
): AppliedTransfer {
  const merged = mergeWatchlists(into, data.list);
  const existingKeys = normalizeKeys(currentKeys);
  const incoming = normalizeKeys(data.keys ?? {});
  const incomingNames = presentKeyNames(incoming);
  const replacedKeys = incomingNames.filter((name) => normalizeKey(existingKeys[name]) !== undefined);
  const keys =
    incomingNames.length === 0
      ? existingKeys
      : normalizeKeys({ ...existingKeys, ...incoming });

  return {
    list: merged.list,
    added: merged.added,
    known: merged.known,
    keys,
    replacedKeys,
    keysChanged: incomingNames.length > 0,
  };
}

function corrupted(): TransferReadResult {
  return { ok: false, reason: "corrupted" };
}

async function runStream(
  bytes: Uint8Array,
  transform: CompressionStream | DecompressionStream,
): Promise<Uint8Array> {
  const stream = new Blob([bytes as BlobPart]).stream().pipeThrough(transform);
  const buffer = await new Response(stream).arrayBuffer();
  return new Uint8Array(buffer);
}

function encodeBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function decodeBase64Url(text: string): Uint8Array | undefined {
  // Строгий алфавит: мусор в ссылке не должен тихо превратиться в другие байты.
  if (!/^[A-Za-z0-9_-]+$/.test(text) || text.length % 4 === 1) {
    return undefined;
  }
  const padded = text.replace(/-/g, "+").replace(/_/g, "/");
  const padding = "=".repeat((4 - (padded.length % 4)) % 4);
  try {
    const binary = atob(padded + padding);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) {
      bytes[index] = binary.charCodeAt(index);
    }
    return bytes;
  } catch {
    return undefined;
  }
}
