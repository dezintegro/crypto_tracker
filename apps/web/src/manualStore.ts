import { decodeManualHoldings } from "@crypto-tracker/domain/manual";
import type { ManualHolding } from "@crypto-tracker/domain/manual";

/**
 * Ручные остатки — данные владельца, а не настройка сборки: живут в браузере
 * рядом со Списком, чтобы работать на Pages, где личного конфига нет (ADR-0015).
 */
const KEY = "crypto-tracker/manual/v1";

export type LoadedManual = {
  list: ManualHolding[];
  /** Испорченные записи не пропадают молча. */
  dropped: string[];
};

export function loadManualHoldings(): LoadedManual {
  let raw: string | null = null;
  try {
    raw = window.localStorage.getItem(KEY);
  } catch {
    raw = null;
  }
  if (raw === null) {
    return { list: [], dropped: [] };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { list: [], dropped: [raw.slice(0, 120)] };
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return { list: [], dropped: [raw.slice(0, 120)] };
  }
  const fields = parsed as Record<string, unknown>;
  const decoded = decodeManualHoldings(fields["holdings"]);
  if (decoded === undefined) {
    return { list: [], dropped: [raw.slice(0, 120)] };
  }
  return { list: decoded.list, dropped: decoded.dropped };
}

/** Ложь означает, что правка не переживёт перезагрузку, и об этом надо сказать. */
export function saveManualHoldings(list: ManualHolding[]): boolean {
  try {
    window.localStorage.setItem(KEY, JSON.stringify({ holdings: list }));
    return true;
  } catch {
    return false;
  }
}

export function newManualHoldingId(): string {
  const cryptoObj = globalThis.crypto;
  if (cryptoObj !== undefined && typeof cryptoObj.randomUUID === "function") {
    return cryptoObj.randomUUID();
  }
  return `manual-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}
