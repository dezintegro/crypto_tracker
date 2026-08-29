import type { Config, NetworkConfig, TokenAsset } from "./domain/types";

/**
 * Пример конфигурации. Скопируйте в config.local.ts и впишите свой Адрес —
 * config.local.ts исключён из репозитория, чтобы карта средств не утекла
 * вместе с кодом. Без него приложение работает на этом примере.
 *
 * Все адреса контрактов и decimals проверены живыми вызовами symbol(),
 * decimals(), currency() и l1Token() на соответствующих узлах.
 */

/**
 * Все отслеживаемые токены — долларовые стейблы, поэтому цена берётся по
 * идентификатору монеты, а не по адресу контракта: это один запрос на весь
 * Снимок вместо шести (по одному на Сеть), и endpoint simple/price заметно
 * устойчивее к лимитам бесплатного CoinGecko, чем token_price.
 *
 * Плата: мостовые версии (USDC.e, USDbC) оцениваются как канонический USDC,
 * поэтому их собственная отвязка не будет видна. Если это понадобится,
 * у любого Актива можно заменить price на { kind: "contract", platform, contract } —
 * обе формы поддержаны.
 */
function usd(
  platform: string,
  contract: string,
  symbol: string,
  decimals: number,
  coin: "tether" | "usd-coin",
): TokenAsset {
  return {
    key: `${platform}:${contract.toLowerCase()}`,
    symbol,
    decimals,
    stable: true,
    price: { kind: "coin", id: coin },
    contract,
  };
}

const ethereum: NetworkConfig = {
  id: "ethereum",
  title: "Ethereum",
  rpcUrl: "https://ethereum-rpc.publicnode.com",
  nativeAsset: {
    key: "coin:ethereum",
    symbol: "ETH",
    decimals: 18,
    stable: false,
    price: { kind: "coin", id: "ethereum" },
  },
  tokens: [
    usd("ethereum", "0xdAC17F958D2ee523a2206206994597C13D831ec7", "USDT", 6, "tether"),
    usd("ethereum", "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48", "USDC", 6, "usd-coin"),
  ],
};

const arbitrum: NetworkConfig = {
  id: "arbitrum",
  title: "Arbitrum One",
  rpcUrl: "https://arbitrum-one-rpc.publicnode.com",
  nativeAsset: {
    key: "coin:ethereum",
    symbol: "ETH",
    decimals: 18,
    stable: false,
    price: { kind: "coin", id: "ethereum" },
  },
  tokens: [
    // На чейне символ у этого контракта сейчас USD₮0 — это и есть USDT на Arbitrum.
    usd("arbitrum-one", "0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9", "USDT", 6, "tether"),
    usd("arbitrum-one", "0xaf88d065e77c8cC2239327C5EDb3A432268e5831", "USDC", 6, "usd-coin"),
    usd("arbitrum-one", "0xFF970A61A04b1cA14834A43f5dE4533eBDDB5CC8", "USDC.e", 6, "usd-coin"),
  ],
};

const base: NetworkConfig = {
  id: "base",
  title: "Base",
  rpcUrl: "https://base-rpc.publicnode.com",
  nativeAsset: {
    key: "coin:ethereum",
    symbol: "ETH",
    decimals: 18,
    stable: false,
    price: { kind: "coin", id: "ethereum" },
  },
  tokens: [
    usd("base", "0xfde4C96c8593536E31F229EA8f37b2ADa2699bb2", "USDT", 6, "tether"),
    usd("base", "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", "USDC", 6, "usd-coin"),
    usd("base", "0xd9aAEc86B65D86f6A7B5B1b0c42FFA531710b6CA", "USDbC", 6, "usd-coin"),
  ],
};

const bsc: NetworkConfig = {
  id: "bsc",
  title: "BNB Smart Chain",
  rpcUrl: "https://bsc-rpc.publicnode.com",
  nativeAsset: {
    key: "coin:binancecoin",
    symbol: "BNB",
    decimals: 18,
    stable: false,
    price: { kind: "coin", id: "binancecoin" },
  },
  // Внимание: на BSC у обоих Активов 18 знаков, а не 6, как в остальных Сетях.
  tokens: [
    usd("binance-smart-chain", "0x55d398326f99059fF775485246999027B3197955", "USDT", 18, "tether"),
    usd("binance-smart-chain", "0x8AC76a51cc950d9822D68b83fE1Ad97B32Cd580d", "USDC", 18, "usd-coin"),
  ],
};

const polygon: NetworkConfig = {
  id: "polygon",
  title: "Polygon",
  rpcUrl: "https://polygon-bor-rpc.publicnode.com",
  nativeAsset: {
    key: "coin:polygon-ecosystem-token",
    symbol: "POL",
    decimals: 18,
    stable: false,
    // Именно POL, а не устаревший matic-network: у них разные котировки.
    price: { kind: "coin", id: "polygon-ecosystem-token" },
  },
  tokens: [
    usd("polygon-pos", "0xc2132D05D31c914a87C6611C10748AEb04B58e8F", "USDT", 6, "tether"),
    usd("polygon-pos", "0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359", "USDC", 6, "usd-coin"),
    usd("polygon-pos", "0x2791Bca1f2de4661ED88A30C99A7a9449Aa84174", "USDC.e", 6, "usd-coin"),
  ],
};

const optimism: NetworkConfig = {
  id: "optimism",
  title: "Optimism",
  rpcUrl: "https://optimism-rpc.publicnode.com",
  nativeAsset: {
    key: "coin:ethereum",
    symbol: "ETH",
    decimals: 18,
    stable: false,
    price: { kind: "coin", id: "ethereum" },
  },
  tokens: [
    usd("optimistic-ethereum", "0x94b008aA00579c1307B0EF2c499aD98a8ce58e58", "USDT", 6, "tether"),
    usd("optimistic-ethereum", "0x0b2C639c533813f4Aa9D7837CAf62653d097Ff85", "USDC", 6, "usd-coin"),
    // Нативный и мостовой USDC на Optimism неотличимы по symbol и name на чейне.
    usd("optimistic-ethereum", "0x7F5c764cBc14f9669B88837ca1490cCa17c31607", "USDC.e", 6, "usd-coin"),
  ],
};

export const config: Config = {
  evmAddress: "0x0000000000000000000000000000000000000000",
  networks: [ethereum, arbitrum, base, bsc, polygon, optimism],
};
