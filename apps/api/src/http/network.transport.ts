import { HttpError } from "@crypto-tracker/domain/httpError";
import type { Transport } from "@crypto-tracker/domain/types";

/**
 * Единственное место на сервере, где происходит запрос в сеть, — прямая
 * пара фронтового `httpTransport`. Неуспешный HTTP приводится к `HttpError`
 * из домена, а не к своей форме: статус и тело — часть контракта транспорта,
 * и читалки Источников отличают по ним «аккаунта нет» от «Источник
 * не ответил».
 *
 * Ошибки самих площадок приезжают телом при HTTP 200 (так делает Bybit) —
 * их разбирает клиент площадки, а не транспорт.
 */
export const networkTransport: Transport = async (url, init) => {
  const response = await fetch(url, init);
  const text = await response.text();

  let body: unknown = text;
  try {
    body = text === "" ? null : JSON.parse(text);
  } catch {
    body = text;
  }

  if (!response.ok) {
    throw new HttpError(url, response.status, body);
  }
  return body;
};

/** Провайдер транспорта: подменяется в тестах через overrideProvider. */
export const NETWORK_TRANSPORT = "NETWORK_TRANSPORT";
