import { createHmac } from "node:crypto";

/**
 * Подпись приватного запроса Bybit V5. Чистая функция без Nest: подпись —
 * это арифметика над строкой, и держать её в стороне от внедрения
 * зависимостей значит уметь проверить её одним вызовом, без поднятия модуля.
 */

export type BybitSignInput = {
  /** Метка времени в миллисекундах UTC, ровно та, что уйдёт в заголовок. */
  timestamp: string;
  apiKey: string;
  /** Окно допуска, ровно то, что уйдёт в заголовок X-BAPI-RECV-WINDOW. */
  recvWindow: string;
  /**
   * Полезная часть: для GET — строка запроса ровно как она уйдёт в URL,
   * без ведущего `?`; для POST — тело JSON строкой. Порядок параметров
   * в ней ОБЯЗАН совпадать с порядком в URL, иначе биржа отвергнет подпись.
   */
  payload: string;
};

/**
 * Подписываемая строка. Вынесена отдельно, потому что её форму нужно уметь
 * проверить в тесте независимо от секрета: `timestamp + apiKey + recvWindow
 * + payload`, без разделителей.
 */
export function bybitSignString(input: BybitSignInput): string {
  return `${input.timestamp}${input.apiKey}${input.recvWindow}${input.payload}`;
}

/**
 * HMAC-SHA256 подписываемой строки секретом, hex в НИЖНЕМ регистре —
 * именно так биржа сверяет подпись.
 */
export function bybitSignature(secret: string, input: BybitSignInput): string {
  return createHmac("sha256", secret).update(bybitSignString(input)).digest("hex");
}
