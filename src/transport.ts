import { HttpError } from "./domain/httpError";
import type { Transport } from "./domain/types";

/**
 * Ключ CoinGecko поднимает лимит с общего по IP до 30 запросов в минуту.
 * Без него приложение работает, но часть Активов остаётся без цены —
 * и Снимок об этом честно сообщает.
 *
 * Ключ дописывается ТОЛЬКО к запросам CoinGecko: на publicnode, Hyperliquid
 * и Lighter ему делать нечего.
 */
const COINGECKO_HOST = "api.coingecko.com";
const coingeckoKey = import.meta.env.VITE_COINGECKO_API_KEY;

/** Боевой transport: единственное место в приложении, где происходит запрос в сеть. */
export const httpTransport: Transport = async (url, init) => {
  const headers = { ...init?.headers };
  if (url.includes(COINGECKO_HOST) && coingeckoKey) {
    headers["x-cg-demo-api-key"] = coingeckoKey;
  }

  const response = await fetch(url, { ...init, headers });

  if (!response.ok) {
    // Статус и тело — часть контракта: без них читалка не отличит
    // «аккаунта в этом Источнике нет» от «Источник не ответил».
    let body: unknown;
    try {
      body = await response.json();
    } catch {
      body = undefined;
    }
    throw new HttpError(url, response.status, body);
  }

  return response.json();
};
