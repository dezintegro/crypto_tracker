import type { Transport } from "@crypto-tracker/domain/types";

/**
 * Ключи источников данных дописываются на сервере, а не в браузере: на этапе 1
 * они попадали в бандл и были видны каждому, кто открыл страницу.
 *
 * Каждый ключ уходит ТОЛЬКО на свой хост. Общий заголовок на все запросы
 * означал бы, что ключ CoinGecko уезжает на узлы Сетей, которым до него
 * дела нет, а знать о нём они не должны.
 */
const COINGECKO_HOST = "api.coingecko.com";
const TONCENTER_HOST = "toncenter.com";

export function withApiKeys(transport: Transport, env: NodeJS.ProcessEnv = process.env): Transport {
  const coingecko = env["COINGECKO_API_KEY"];
  const toncenter = env["TONCENTER_API_KEY"];

  return async (url, init) => {
    const headers = { ...init?.headers };
    if (url.includes(COINGECKO_HOST) && coingecko !== undefined && coingecko !== "") {
      headers["x-cg-demo-api-key"] = coingecko;
    }
    if (url.includes(TONCENTER_HOST) && toncenter !== undefined && toncenter !== "") {
      headers["X-Api-Key"] = toncenter;
    }
    return transport(url, { ...init, headers });
  };
}
