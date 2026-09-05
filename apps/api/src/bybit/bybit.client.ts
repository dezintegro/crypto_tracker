import { Injectable } from "@nestjs/common";
import type { Transport } from "@crypto-tracker/domain/types";
import { bybitSignature } from "./signature";

/** Учётные данные для подписи одного запроса. */
export type BybitCredentials = { apiKey: string; apiSecret: string };

/**
 * Права ключа из `GET /v5/user/query-api`. `readOnly`: 0 — чтение и запись,
 * 1 — только чтение. `permissions` — объект, где каждое поле массив строк;
 * право вывода выглядит как "Withdraw" внутри `permissions.Wallet`. Наличие
 * торговых прав в `permissions` НЕ означает, что ключ на запись, — это
 * решает `readOnly` (проверено живым ключом).
 */
export type BybitApiKeyInfo = {
  readOnly: number;
  permissions: Record<string, string[]>;
};

const DEFAULT_HOST = "https://api.bybit.com";
const RECV_WINDOW = "5000";

/**
 * Ошибка, которую Bybit доносит телом при HTTP 200: `retCode` != 0. Несёт
 * код и текст `retMsg` — расхождение часов, отозванный ключ и отказ в правах
 * приезжают именно так, и текст биржи объясняет причину лучше, чем «что-то
 * пошло не так».
 */
export class BybitError extends Error {
  constructor(
    readonly retCode: number,
    readonly retMsg: string,
  ) {
    super(`Bybit ответил ошибкой ${retCode}: ${retMsg}`);
    this.name = "BybitError";
  }
}

type BybitEnvelope = { retCode?: unknown; retMsg?: unknown; result?: unknown };

/**
 * Клиент Bybit V5. Транспорт внедряется, чтобы тесты подставляли ответы
 * без сети; хост по умолчанию `api.bybit.com` (равноправное зеркало —
 * `api.bytick.com`). Балансы сюда не тащатся — это отдельный тикет.
 */
@Injectable()
export class BybitClient {
  constructor(
    private readonly transport: Transport,
    private readonly host: string = DEFAULT_HOST,
  ) {}

  /** Права ключа. Публичных параметров нет — подписывается пустая строка. */
  async queryApi(credentials: BybitCredentials): Promise<BybitApiKeyInfo> {
    const result = await this.signedGet("/v5/user/query-api", [], credentials);
    return parseApiKeyInfo(result);
  }

  /**
   * Подписанный GET. `params` задаёт порядок раз и навсегда: одна и та же
   * строка идёт и в подпись, и в URL, поэтому их порядок не может разойтись.
   */
  private async signedGet(
    path: string,
    params: ReadonlyArray<[string, string]>,
    credentials: BybitCredentials,
  ): Promise<unknown> {
    const queryString = params.map(([key, value]) => `${key}=${value}`).join("&");
    const timestamp = Date.now().toString();
    const signature = bybitSignature(credentials.apiSecret, {
      timestamp,
      apiKey: credentials.apiKey,
      recvWindow: RECV_WINDOW,
      payload: queryString,
    });

    const url = queryString === "" ? `${this.host}${path}` : `${this.host}${path}?${queryString}`;
    const response = await this.transport(url, {
      method: "GET",
      headers: {
        "X-BAPI-API-KEY": credentials.apiKey,
        "X-BAPI-TIMESTAMP": timestamp,
        "X-BAPI-SIGN": signature,
        "X-BAPI-RECV-WINDOW": RECV_WINDOW,
      },
    });
    return unwrap(response);
  }
}

/**
 * Разворачивает конверт Bybit: ненулевой `retCode` — это ошибка, и её надо
 * донести с текстом `retMsg`, а не молча вернуть пустой результат.
 */
function unwrap(response: unknown): unknown {
  if (typeof response !== "object" || response === null) {
    throw new Error("Bybit вернул не объект");
  }
  const envelope = response as BybitEnvelope;
  const retCode = typeof envelope.retCode === "number" ? envelope.retCode : NaN;
  if (retCode !== 0) {
    const retMsg = typeof envelope.retMsg === "string" ? envelope.retMsg : "без текста";
    throw new BybitError(Number.isNaN(retCode) ? -1 : retCode, retMsg);
  }
  return envelope.result;
}

function parseApiKeyInfo(result: unknown): BybitApiKeyInfo {
  if (typeof result !== "object" || result === null) {
    throw new Error("Bybit не вернул права ключа");
  }
  const record = result as { readOnly?: unknown; permissions?: unknown };
  if (typeof record.readOnly !== "number") {
    throw new Error("Bybit не вернул readOnly в правах ключа");
  }
  return {
    readOnly: record.readOnly,
    permissions: normalizePermissions(record.permissions),
  };
}

/** Оставляет только поля-массивы строк: остальное для прав ключа неинформативно. */
function normalizePermissions(raw: unknown): Record<string, string[]> {
  if (typeof raw !== "object" || raw === null) return {};
  const out: Record<string, string[]> = {};
  for (const [group, value] of Object.entries(raw)) {
    if (Array.isArray(value)) {
      out[group] = value.filter((entry): entry is string => typeof entry === "string");
    }
  }
  return out;
}
