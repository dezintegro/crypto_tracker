import { HttpError } from "@crypto-tracker/domain/httpError";
import type { Transport } from "@crypto-tracker/domain/types";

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

/**
 * Ключ toncenter поднимает лимит с одного запроса в секунду до десяти.
 * Без него TON читается, но при нескольких Адресах упирается в 429 и честно
 * попадает в число не ответивших Источников.
 *
 * Как и ключ CoinGecko, дописывается ТОЛЬКО к своему хосту.
 */
const TONCENTER_HOST = "toncenter.com";
const toncenterKey = import.meta.env.VITE_TONCENTER_API_KEY;

/** Боевой transport: единственное место в приложении, где происходит запрос в сеть. */
export const httpTransport: Transport = async (url, init) => {
  const headers = { ...init?.headers };
  if (url.includes(COINGECKO_HOST) && coingeckoKey) {
    headers["x-cg-demo-api-key"] = coingeckoKey;
  }
  if (url.includes(TONCENTER_HOST) && toncenterKey) {
    headers["X-Api-Key"] = toncenterKey;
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
