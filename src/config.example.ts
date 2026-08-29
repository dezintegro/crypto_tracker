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
 * Цена берётся по идентификатору монеты, а не по адресу контракта: это один
 * запрос на весь Снимок вместо шести (по одному на Сеть), а endpoint
 * simple/price заметно устойчивее к лимитам, чем token_price.
 *
 * Идентификаторы у каждого Актива СВОИ и разрешены живой сверкой через
 * /coins/{platform}/contract/{address}. Обобщать их до "tether" и "usd-coin"
 * нельзя: USDT на Arbitrum и Polygon — это usdt0, на Base и Optimism —
 * мостовые версии, а на BSC — расписки Binance-Peg, а не эмиссия Tether.
 * Котировки у них расходятся, и отвязка любой из них должна быть видна.
 */
function usd(
  platform: string,
  contract: string,
  symbol: string,
  decimals: number,
  coin: string,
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
    usd("arbitrum-one", "0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9", "USDT", 6, "usdt0"),
    usd("arbitrum-one", "0xaf88d065e77c8cC2239327C5EDb3A432268e5831", "USDC", 6, "usd-coin"),
    usd("arbitrum-one", "0xFF970A61A04b1cA14834A43f5dE4533eBDDB5CC8", "USDC.e", 6, "usd-coin-ethereum-bridged"),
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
    usd("base", "0xfde4C96c8593536E31F229EA8f37b2ADa2699bb2", "USDT", 6, "l2-standard-bridged-usdt-base"),
    usd("base", "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", "USDC", 6, "usd-coin"),
    usd("base", "0xd9aAEc86B65D86f6A7B5B1b0c42FFA531710b6CA", "USDbC", 6, "bridged-usd-coin-base"),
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
    usd("binance-smart-chain", "0x55d398326f99059fF775485246999027B3197955", "USDT", 18, "binance-bridged-usdt-bnb-smart-chain"),
    usd("binance-smart-chain", "0x8AC76a51cc950d9822D68b83fE1Ad97B32Cd580d", "USDC", 18, "binance-bridged-usdc-bnb-smart-chain"),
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
    usd("polygon-pos", "0xc2132D05D31c914a87C6611C10748AEb04B58e8F", "USDT", 6, "usdt0"),
    usd("polygon-pos", "0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359", "USDC", 6, "usd-coin"),
    usd("polygon-pos", "0x2791Bca1f2de4661ED88A30C99A7a9449Aa84174", "USDC.e", 6, "bridged-usdc-polygon-pos-bridge"),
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
    usd("optimistic-ethereum", "0x94b008aA00579c1307B0EF2c499aD98a8ce58e58", "USDT", 6, "bridged-usdt"),
    usd("optimistic-ethereum", "0x0b2C639c533813f4Aa9D7837CAf62653d097Ff85", "USDC", 6, "usd-coin"),
    // Нативный и мостовой USDC на Optimism неотличимы по symbol и name на чейне.
    usd("optimistic-ethereum", "0x7F5c764cBc14f9669B88837ca1490cCa17c31607", "USDC.e", 6, "bridged-usd-coin-optimism"),
  ],
};

export const config: Config = {
  // Активы перп-дексов приходят списком, которого мы не знаем заранее,
  // поэтому их стабильность объявляется здесь, а не угадывается по symbol.
  stableSymbols: ["USDC", "USDT", "USDT0", "USDH"],
  evmAddress: "0x0000000000000000000000000000000000000000",
  networks: [ethereum, arbitrum, base, bsc, polygon, optimism],

  /**
   * Отслеживаемый Адрес в Bitcoin — ровно один: производные адреса из xpub
   * не обходятся. Пока строка закомментирована, Источник выключен — в сумму
   * он не входит и Полноту не портит. Остаток читается у blockstream.info:
   * ключей он не требует и отдаёт Access-Control-Allow-Origin (ADR-0001).
   */
  // bitcoinAddress: "bc1q...",

  /**
   * Остаток на Bybit вписывается руками и в Базовой валюте: приватные эндпоинты
   * биржи требуют HMAC-подписи секретом, а секрету в браузере не место (ADR-0001).
   * Пока строка закомментирована, Источник выключен — в сумму он не входит
   * и Полноту не портит. Ключи Bybit тут не нужны и нигде не хранятся.
   */
  // bybitHoldingUsd: 1234.56,

  /**
   * Перп-дексы читаются по тому же evmAddress и без ключей: Hyperliquid
   * и Lighter отдают Access-Control-Allow-Origin и не требуют подписи
   * (ADR-0001). Читается только спот — открытые позиции, плечо,
   * нереализованный PnL и фандинг в Снимок не попадают.
   *
   * Невключённый Источник выключен: в сумму он не входит и Полноту не портит.
   * Адрес, у которого на перп-дексе ничего нет, — это ноль Холдингов, а не
   * недоступный Источник, так что включать их можно, даже если счёта там пока нет.
   *
   * Внимание к числу знаков: у спотового USDC на Hyperliquid их восемь,
   * а не привычные шесть. Поэтому Актив с одним symbol в разных Источниках
   * имеет разные ключи, и количества из разных Источников не складываются
   * между собой напрямую.
   */
  perpDexes: { hyperliquid: true, lighter: true },
};
