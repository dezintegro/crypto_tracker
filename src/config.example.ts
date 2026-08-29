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
      title: "Ethereum",
      rpcUrl: "https://ethereum-rpc.publicnode.com",
      nativeAsset: {
        key: "ethereum:native",
        symbol: "ETH",
        decimals: 18,
        stable: false,
        coingeckoId: "ethereum",
      },
    },
  ],
};
