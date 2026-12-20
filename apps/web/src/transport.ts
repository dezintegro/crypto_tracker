import { HttpError } from "@crypto-tracker/domain/httpError";
import type { Transport } from "@crypto-tracker/domain/types";
import { browserKey, normalizeKey } from "./keyStore";
import type { KeyName } from "./keyStore";

/**
 * Ключ CoinGecko поднимает лимит с общего по IP до 30 запросов в минуту.
 * Без него приложение работает, но часть Активов остаётся без цены —
 * и Снимок об этом честно сообщает.
 *
 * Ключ toncenter поднимает лимит с одного запроса в секунду до десяти.
 * Без него TON читается, но при нескольких Адресах упирается в 429 и честно
 * попадает в число не ответивших Источников.
 *
 * Оба ключа дописываются ТОЛЬКО к своему хосту: на publicnode, Hyperliquid
 * и Lighter им делать нечего.
 */
type KeyedHost = {
  host: string;
  label: string;
  header: string;
  keyName: KeyName;
  env: () => string | undefined;
};

const KEYED_HOSTS: KeyedHost[] = [
  {
    host: "api.coingecko.com",
    label: "CoinGecko",
    header: "x-cg-demo-api-key",
    keyName: "coingecko",
    env: () => import.meta.env.VITE_COINGECKO_API_KEY,
  },
  {
    host: "toncenter.com",
    label: "toncenter",
    header: "X-Api-Key",
    keyName: "toncenter",
    env: () => import.meta.env.VITE_TONCENTER_API_KEY,
  },
];

function hostnameOf(url: string): string | undefined {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return undefined;
  }
}

function keyedHostOf(url: string): KeyedHost | undefined {
  const hostname = hostnameOf(url);
  return hostname === undefined ? undefined : KEYED_HOSTS.find((candidate) => candidate.host === hostname);
}

/**
 * Ключ берётся в момент КАЖДОГО запроса: сначала из браузера, если его нет —
 * из import.meta.env (запасной источник для pnpm dev), иначе без ключа.
 * Иначе введённый в интерфейсе ключ заработал бы только после перезагрузки,
 * а удалённый продолжал бы уходить в сеть до неё.
 */
function keyFor(host: KeyedHost): string | undefined {
  return browserKey(host.keyName) ?? normalizeKey(host.env());
}

/** Боевой transport: единственное место в приложении, где происходит запрос в сеть. */
export const httpTransport: Transport = async (url, init) => {
  const keyed = keyedHostOf(url);
  const key = keyed === undefined ? undefined : keyFor(keyed);
  const headers = { ...init?.headers };
  if (keyed !== undefined && key !== undefined) {
    headers[keyed.header] = key;
  }

  let response: Response;
  try {
    response = await fetch(url, { ...init, headers });
  } catch (cause) {
    // Отказ с 401/403 без CORS-заголовков браузер показывает транспорту как
    // сетевую ошибку и статус не отдаёт. Если ключ задан, честнее назвать
    // возможную причину, чем уронить источник с невнятным «Failed to fetch».
    const aborted = (cause as { name?: unknown } | null)?.name === "AbortError";
    if (keyed !== undefined && key !== undefined && !aborted) {
      throw new Error("не ответил — возможно, ключ отвергнут");
    }
    throw cause;
  }

  if (!response.ok) {
    // Статус и тело — часть контракта: без них читалка не отличит
    // «аккаунта в этом Источнике нет» от «Источник не ответил».
    let body: unknown;
    try {
      body = await response.json();
    } catch {
      body = undefined;
    }
    if (keyed !== undefined && key !== undefined && (response.status === 401 || response.status === 403)) {
      throw new HttpError(
        url,
        response.status,
        body,
        `Запрос к ${url}: ключ ${keyed.label} отвергнут (статус ${response.status})`,
      );
    }
    throw new HttpError(url, response.status, body);
  }

  return response.json();
};
