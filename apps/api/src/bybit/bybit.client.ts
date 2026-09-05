import { Injectable } from "@nestjs/common";
import { bybitSignedGet, BybitError } from "@crypto-tracker/domain/bybit";
import type { Transport } from "@crypto-tracker/domain/types";

export { BybitError };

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

/**
 * Разговор с Bybit о самом ключе, а не о деньгах: права проверяются перед
 * тем, как ключ попадёт в базу. Подпись и разбор конверта берутся из домена —
 * та же реализация, что читает Холдинги, потому что двух способов подписать
 * запрос к одной бирже быть не должно.
 */
/** Сколько ждать Bybit при проверке прав ключа. */
const QUERY_API_TIMEOUT_MS = 15_000;

@Injectable()
export class BybitClient {
  constructor(private readonly transport: Transport) {}

  /**
   * Права ключа. Параметров нет — подписывается пустая строка.
   *
   * Срок ожидания обязателен: владелец ждёт ответа на сохранение ключа,
   * а биржа, принявшая соединение и замолчавшая, держала бы запрос вечно.
   */
  async queryApi(credentials: BybitCredentials): Promise<BybitApiKeyInfo> {
    const result = await bybitSignedGet("/v5/user/query-api", [], credentials, {
      transport: this.transport,
      signal: AbortSignal.timeout(QUERY_API_TIMEOUT_MS),
      sleep: async (): Promise<void> => {},
    });
    return parseApiKeyInfo(result);
  }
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
