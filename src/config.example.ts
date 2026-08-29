import type { Config } from "./domain/types";

/**
 * Пример конфигурации. Скопируйте в config.local.ts и впишите свой Адрес —
 * config.local.ts исключён из репозитория, чтобы карта средств не утекла
 * вместе с кодом.
 */
export const config: Config = {
  evmAddress: "0x0000000000000000000000000000000000000000",
  networks: [
    {
      id: "ethereum",
      rpcUrl: "https://ethereum-rpc.publicnode.com",
      nativeAsset: { symbol: "ETH", decimals: 18, coingeckoId: "ethereum" },
    },
  ],
};
