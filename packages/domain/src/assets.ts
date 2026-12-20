import { PERP_DEX_IDS } from "./types";
import type { Config, NetworkConfig, PerpDexId, SolanaTokenAsset, TokenAsset } from "./types";

/**
 * Выверенные справочные данные приложения: Сети, их узлы и состав
 * отслеживаемых Активов.
 *
 * Это НЕ данные владельца и не его настройка. Адреса владельца ведутся
 * в интерфейсе и живут в браузере (ADR-0005), а вот какой контракт считать
 * USDT на Arbitrum и сколько у него знаков — вопрос с одним правильным
 * ответом, и ответ этот проверен живыми вызовами symbol(), decimals(),
 * currency() и l1Token() на самих узлах.
 *
 * Поэтому таблицы живут ЗДЕСЬ, а не в личной конфигурации. Личная копия
 * этих таблиц устаревает молча: новый Актив, добавленный в репозиторий,
 * до владельца не доедет, а средства на нём просто не будут считаться —
 * ровно так USDT на Tron однажды и пропал из Портфеля.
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
  base: string,
): TokenAsset {
  return {
    key: `${platform}:${contract.toLowerCase()}`,
    symbol,
    decimals,
    stable: true,
    base,
    price: { kind: "coin", id: coin },
    contract,
  };
}

/**
 * Обёрнутая нативная монета Сети: WETH, WPOL, WBNB. Стабильной не является —
 * это та же волатильная монета, только в виде токена, и в разрезе «стабильные
 * и волатильные» ей место рядом с самой монетой, а не рядом с USDC.
 *
 * Идентификатор цены у каждой Сети СВОЙ, и это не формальность: на Ethereum
 * это weth, а на Arbitrum, Base, Optimism, Polygon и BSC — мостовые эмиссии
 * со своими идентификаторами и своими котировками. Обобщить их до "ethereum"
 * значило бы показывать цену не того Актива, которым владеешь. Все разрешены
 * живой сверкой /coins/{platform}/contract/{адрес}.
 */
function wrapped(
  platform: string,
  contract: string,
  symbol: string,
  coin: string,
  base: string,
): TokenAsset {
  return {
    key: `${platform}:${contract.toLowerCase()}`,
    symbol,
    // Восемнадцать знаков у всех шести: проверено decimals() на самих
    // контрактах. Это не «знаки Сети» и не догадка по аналогии.
    decimals: 18,
    stable: false,
    base,
    price: { kind: "coin", id: coin },
    contract,
  };
}

/**
 * Долларовый Актив, который доллару не равен и не должен быть равен: sUSDe
 * дорожает по мере накопления доходности и стоит сегодня около 1,25 доллара.
 *
 * В стабильную долю он входит — это долларовые средства владельца, — но
 * на отвязку не проверяется: тревога об отвязке звучала бы на нём всегда
 * и обесценила бы саму тревогу (см. Asset.pegged).
 */
function yielding(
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
    pegged: false,
    price: { kind: "coin", id: coin },
    contract,
  };
}

/**
 * Обычный волатильный токен: не доллар, не обёртка нативной монеты, а
 * самостоятельный Актив со своей котировкой. Базового актива у него нет:
 * ни в одной другой Сети и ни в одном другом виде он у владельца не встречается.
 *
 * Знаки и symbol проверены живыми вызовами decimals() и symbol() на самом
 * контракте, идентификатор цены — сверкой /coins/{platform}/contract/{адрес}.
 */
function volatile(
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
    stable: false,
    price: { kind: "coin", id: coin },
    contract,
  };
}

/**
 * USDe — синтетический доллар Ethena. Один и тот же Актив на всех Сетях,
 * поэтому идентификатор цены у него ОДИН — ethena-usde, — в отличие от USDT
 * и USDC, у которых на каждой Сети своя мостовая эмиссия со своей котировкой.
 * Разрешено живой сверкой /coins/{platform}/contract/{адрес} по каждой Сети.
 *
 * Внимание к числу знаков: их ВОСЕМНАДЦАТЬ в EVM-Сетях, ДЕВЯТЬ на Solana
 * и ШЕСТЬ на TON. Перенести строку между семействами нельзя: ошибка
 * не всплывёт нигде, количество просто уедет на девять или двенадцать
 * порядков. Все три подтверждены на чейне — decimals() у контрактов,
 * байт mint-аккаунта у Solana, jetton_content.decimals у мастера TON.
 *
 * На Polygon USDe нет: eth_call к тому же адресу, по которому он живёт
 * на пяти других Сетях, возвращает пустой результат — контракта там просто
 * не существует. Объявить его «на всякий случай» значило бы читать пустоту
 * и показывать ноль там, где Актива нет вовсе.
 */
const USDE = "0x5d3a1Ff2b6BAb83b63cd9AD0787074081a52ef34";

/**
 * sUSDe — тот же USDe, внесённый в стейкинг Ethena. Отдельный Актив
 * со своим контрактом, своим идентификатором цены (ethena-staked-usde)
 * и своей ценой: он дороже доллара и дорожает дальше. Адрес на Ethereum
 * свой, на остальных Сетях — общий, как и у USDe. На Polygon его нет.
 */
const SUSDE = "0x211Cc4DD073734dA055fbF44a2b4667d5E5fE5d2";

const ethereum: NetworkConfig = {
  id: "ethereum",
  title: "Ethereum",
  rpcUrl: "https://ethereum-rpc.publicnode.com",
  nativeAsset: {
    key: "coin:ethereum",
    symbol: "ETH",
    decimals: 18,
    stable: false,
    base: "ETH",
    price: { kind: "coin", id: "ethereum" },
  },
  tokens: [
    usd("ethereum", "0xdAC17F958D2ee523a2206206994597C13D831ec7", "USDT", 6, "tether", "USDT"),
    usd("ethereum", "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48", "USDC", 6, "usd-coin", "USDC"),
    usd("ethereum", "0x4c9EDD5852cd905f086C759E8383e09bff1E68B3", "USDe", 18, "ethena-usde", "USDe"),
    yielding("ethereum", "0x9D39A5DE30e57443BfF2A8307A4256c8797A3497", "sUSDe", 18, "ethena-staked-usde"),
    wrapped("ethereum", "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2", "WETH", "weth", "ETH"),
    // Vision (VSN): на чейне symbol "VSN", name "Vision", восемнадцать знаков.
    // CoinGecko знает его и на Arbitrum, но там у владельца его нет, а Актив
    // «на всякий случай» не объявляется.
    volatile("ethereum", "0x699ccf919c1dfdfa4c374292f42cadc9899bf753", "VSN", 18, "vision-3"),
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
    base: "ETH",
    price: { kind: "coin", id: "ethereum" },
  },
  tokens: [
    // На чейне символ у этого контракта сейчас USD₮0 — это и есть USDT на Arbitrum.
    usd("arbitrum-one", "0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9", "USDT", 6, "usdt0", "USDT"),
    usd("arbitrum-one", "0xaf88d065e77c8cC2239327C5EDb3A432268e5831", "USDC", 6, "usd-coin", "USDC"),
    usd("arbitrum-one", "0xFF970A61A04b1cA14834A43f5dE4533eBDDB5CC8", "USDC.e", 6, "usd-coin-ethereum-bridged", "USDC"),
    usd("arbitrum-one", USDE, "USDe", 18, "ethena-usde", "USDe"),
    yielding("arbitrum-one", SUSDE, "sUSDe", 18, "ethena-staked-usde"),
    wrapped("arbitrum-one", "0x82aF49447D8a07e3bd95BD0d56f35241523fBab1", "WETH", "arbitrum-bridged-weth-arbitrum-one", "ETH"),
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
    base: "ETH",
    price: { kind: "coin", id: "ethereum" },
  },
  tokens: [
    usd("base", "0xfde4C96c8593536E31F229EA8f37b2ADa2699bb2", "USDT", 6, "l2-standard-bridged-usdt-base", "USDT"),
    usd("base", "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", "USDC", 6, "usd-coin", "USDC"),
    usd("base", "0xd9aAEc86B65D86f6A7B5B1b0c42FFA531710b6CA", "USDbC", 6, "bridged-usd-coin-base", "USDC"),
    usd("base", USDE, "USDe", 18, "ethena-usde", "USDe"),
    yielding("base", SUSDE, "sUSDe", 18, "ethena-staked-usde"),
    wrapped("base", "0x4200000000000000000000000000000000000006", "WETH", "l2-standard-bridged-weth-base", "ETH"),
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
    base: "BNB",
    price: { kind: "coin", id: "binancecoin" },
  },
  // Внимание: на BSC у обоих Активов 18 знаков, а не 6, как в остальных Сетях.
  tokens: [
    usd("binance-smart-chain", "0x55d398326f99059fF775485246999027B3197955", "USDT", 18, "binance-bridged-usdt-bnb-smart-chain", "USDT"),
    usd("binance-smart-chain", "0x8AC76a51cc950d9822D68b83fE1Ad97B32Cd580d", "USDC", 18, "binance-bridged-usdc-bnb-smart-chain", "USDC"),
    usd("binance-smart-chain", USDE, "USDe", 18, "ethena-usde", "USDe"),
    yielding("binance-smart-chain", SUSDE, "sUSDe", 18, "ethena-staked-usde"),
    wrapped("binance-smart-chain", "0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c", "WBNB", "wbnb", "BNB"),
    // Здесь WETH — не обёртка нативной монеты, а мостовой эфир на BSC:
    // на чейне у него symbol "ETH" и name "Ethereum Token". Подписываем
    // его WETH, чтобы не путать с нативным ETH других Сетей.
    wrapped("binance-smart-chain", "0x2170Ed0880ac9A755fd29B2688956BD959F933F8", "WETH", "binance-peg-weth", "ETH"),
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
    base: "POL",
    // Именно POL, а не устаревший matic-network: у них разные котировки.
    price: { kind: "coin", id: "polygon-ecosystem-token" },
  },
  tokens: [
    usd("polygon-pos", "0xc2132D05D31c914a87C6611C10748AEb04B58e8F", "USDT", 6, "usdt0", "USDT"),
    usd("polygon-pos", "0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359", "USDC", 6, "usd-coin", "USDC"),
    usd("polygon-pos", "0x2791Bca1f2de4661ED88A30C99A7a9449Aa84174", "USDC.e", 6, "bridged-usdc-polygon-pos-bridge", "USDC"),
    // Обёртка нативной монеты Polygon — это WPOL, а не WETH: на чейне
    // у контракта symbol "WPOL". Идентификатор цены при этом остался
    // историческим — wmatic.
    wrapped("polygon-pos", "0x0d500B1d8E8eF31E21C99d1Db9A6444d3ADf1270", "WPOL", "wmatic", "POL"),
    // А WETH на Polygon — мостовой эфир, отдельный Актив со своей котировкой.
    wrapped("polygon-pos", "0x7ceB23fD6bC0adD59E62ac25578270cFf1b9f619", "WETH", "polygon-pos-bridged-weth-polygon-pos", "ETH"),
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
    base: "ETH",
    price: { kind: "coin", id: "ethereum" },
  },
  tokens: [
    usd("optimistic-ethereum", "0x94b008aA00579c1307B0EF2c499aD98a8ce58e58", "USDT", 6, "bridged-usdt", "USDT"),
    usd("optimistic-ethereum", "0x0b2C639c533813f4Aa9D7837CAf62653d097Ff85", "USDC", 6, "usd-coin", "USDC"),
    // Нативный и мостовой USDC на Optimism неотличимы по symbol и name на чейне.
    usd("optimistic-ethereum", "0x7F5c764cBc14f9669B88837ca1490cCa17c31607", "USDC.e", 6, "bridged-usd-coin-optimism", "USDC"),
    usd("optimistic-ethereum", USDE, "USDe", 18, "ethena-usde", "USDe"),
    yielding("optimistic-ethereum", SUSDE, "sUSDe", 18, "ethena-staked-usde"),
    wrapped("optimistic-ethereum", "0x4200000000000000000000000000000000000006", "WETH", "l2-standard-bridged-weth-optimism", "ETH"),
  ],
};

/**
 * Abstract — L2 на ZK-стеке, chainId 2741. Узел — официальный публичный:
 * у publicnode этой Сети нет. Multicall3 живёт по каноническому адресу,
 * проверено eth_getCode и живым getEthBalance.
 *
 * USDe и sUSDe здесь НЕ объявлены: eth_getCode по общим адресам возвращает
 * пустоту, контрактов в этой Сети не существует — как и на Polygon.
 * Нативного USDC на Abstract тоже нет, только мостовой USDC.e от Stargate.
 */
const abstract: NetworkConfig = {
  id: "abstract",
  title: "Abstract",
  rpcUrl: "https://api.mainnet.abs.xyz",
  nativeAsset: {
    key: "coin:ethereum",
    symbol: "ETH",
    decimals: 18,
    stable: false,
    base: "ETH",
    price: { kind: "coin", id: "ethereum" },
  },
  tokens: [
    usd("abstract", "0x0709F39376dEEe2A2dfC94A58EdEb2Eb9DF012bD", "USDT", 6, "abstract-bridged-usdt-abstract", "USDT"),
    usd("abstract", "0x84A71ccD554Cc1b02749b35d22F684CC8ec987e1", "USDC.e", 6, "stargate-bridged-usdc", "USDC"),
    wrapped("abstract", "0x3439153EB7AF838Ad19d56E1571FBD09333C2809", "WETH", "l2-standard-bridged-weth-abstract", "ETH"),
  ],
};

/**
 * HyperEVM — EVM-Сеть Hyperliquid, chainId 999. Это ДРУГОЙ Источник, чем
 * перп-декс Hyperliquid: там спот и обеспечение на самой площадке, здесь —
 * обычные EVM-остатки по Адресу. Нативная монета — HYPE, обёртка — WHYPE.
 * Узел — официальный публичный, у publicnode этой Сети нет. Multicall3 живёт
 * по каноническому адресу, проверено eth_getCode и живым getEthBalance.
 *
 * USDT здесь — USD₮0 по адресу с symbol «USD₮0» на чейне, тот же Актив
 * usdt0, что и на Arbitrum и Polygon. USDe и sUSDe — по общим адресам Ethena,
 * оба контракта на чейне есть и разрешены CoinGecko.
 */
const hyperevm: NetworkConfig = {
  id: "hyperevm",
  title: "HyperEVM",
  rpcUrl: "https://rpc.hyperliquid.xyz/evm",
  nativeAsset: {
    key: "coin:hyperliquid",
    symbol: "HYPE",
    decimals: 18,
    stable: false,
    base: "HYPE",
    price: { kind: "coin", id: "hyperliquid" },
  },
  tokens: [
    usd("hyperevm", "0xB8CE59FC3717ada4C02eaDF9682A9e934F625ebb", "USDT", 6, "usdt0", "USDT"),
    usd("hyperevm", "0xb88339CB7199b77E23DB6E890353E22632Ba630f", "USDC", 6, "usd-coin", "USDC"),
    usd("hyperevm", USDE, "USDe", 18, "ethena-usde", "USDe"),
    yielding("hyperevm", SUSDE, "sUSDe", 18, "ethena-staked-usde"),
    wrapped("hyperevm", "0x5555555555555555555555555555555555555555", "WHYPE", "wrapped-hype", "HYPE"),
  ],
};

/**
 * Отслеживаемые Активы Tron. Адреса контрактов и их decimals проверены живыми
 * вызовами decimals() и symbol() на самих контрактах: у обоих шесть знаков,
 * а не восемнадцать — восемнадцатизначные TRC20 в Tron встречаются массово,
 * и брать шесть «по аналогии с USDT» для произвольного Актива нельзя.
 *
 * Помощник usd() здесь не годится: он строит ключ через toLowerCase, а в base58
 * регистр значащий — это часть записи Адреса, а не её оформление.
 *
 * Идентификаторы цен разрешены живой сверкой через /coins/tron/contract/{адрес}.
 * Внимание: верхнеуровневое поле contract_address того же ответа содержит
 * АДРЕС ETHEREUM, а не Tron; тронный адрес лежит только в detail_platforms.tron.
 */
export const tronTokens: TokenAsset[] = [
  {
    key: "tron:TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t",
    symbol: "USDT",
    decimals: 6,
    stable: true,
    base: "USDT",
    price: { kind: "coin", id: "tether" },
    contract: "TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t",
  },
  {
    key: "tron:TEkxiTehnzSmSe2XqrBj4w32RUN966rdz8",
    symbol: "USDC",
    decimals: 6,
    stable: true,
    base: "USDC",
    price: { kind: "coin", id: "usd-coin" },
    contract: "TEkxiTehnzSmSe2XqrBj4w32RUN966rdz8",
  },
];

/**
 * Отслеживаемые SPL-Активы. Здесь contract — это адрес mint, а standard —
 * программа токена, и она задаётся явно, потому что от неё зависит вывод
 * адреса ассоциированного токен-аккаунта. USDC и USDT на Solana сегодня
 * классические (spl-token), но PYUSD и почти всё новое живёт в Token-2022,
 * и вывод с чужой программой даёт валидный адрес несуществующего аккаунта:
 * узел ответит успехом с value:null, средства молча выпадут из суммы,
 * а Снимок останется полным. Стандарт и decimals проверены живым
 * getAccountInfo на самих mint: у обоих по шесть знаков.
 *
 * Внимание к числу знаков: перенести сюда строку из конфигурации BSC нельзя —
 * там у USDT и USDC по восемнадцать знаков, а здесь по шесть, и механическое
 * переиспользование занизило бы количество в 10^12 раз без единой ошибки.
 * Расхождение с чейном Источник теперь ловит сам, но лучше не полагаться.
 *
 * Помощник usd() здесь не годится: он строит ключ через toLowerCase, а в base58
 * регистр значащий — это часть записи адреса, а не её оформление.
 *
 * Идентификаторы цен разрешены живой сверкой через /coins/solana/contract/{mint}.
 * В отличие от EVM-Сетей, на Solana это канонические эмиссии, поэтому
 * идентификаторы совпадают с эфирными: "tether" и "usd-coin", а не usdt0
 * и не мостовые версии.
 */
export const solanaTokens: SolanaTokenAsset[] = [
  {
    key: "solana:Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB",
    symbol: "USDT",
    decimals: 6,
    stable: true,
    base: "USDT",
    price: { kind: "coin", id: "tether" },
    contract: "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB",
    standard: "spl-token",
  },
  {
    key: "solana:EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
    symbol: "USDC",
    decimals: 6,
    stable: true,
    base: "USDC",
    price: { kind: "coin", id: "usd-coin" },
    contract: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
    standard: "spl-token",
  },
  {
    // Программа-владелец mint — классический spl-token, а не Token-2022:
    // проверено getAccountInfo. Знаков ДЕВЯТЬ, а не восемнадцать, как
    // у того же Актива в EVM-Сетях.
    key: "solana:DEkqHyPN7GMRJ5cArtQFAWefqbZb33Hyf6s5iCwjEonT",
    symbol: "USDe",
    decimals: 9,
    stable: true,
    base: "USDe",
    price: { kind: "coin", id: "ethena-usde" },
    contract: "DEkqHyPN7GMRJ5cArtQFAWefqbZb33Hyf6s5iCwjEonT",
    standard: "spl-token",
  },
  {
    // Тот же USDe, внесённый в стейкинг: программа-владелец mint —
    // классический spl-token, знаков девять. Проверено getAccountInfo.
    key: "solana:Eh6XEPhSwoLv5wFApukmnaVSHQ6sAnoD9BmgmwQoN2sN",
    symbol: "sUSDe",
    decimals: 9,
    stable: true,
    pegged: false,
    price: { kind: "coin", id: "ethena-staked-usde" },
    contract: "Eh6XEPhSwoLv5wFApukmnaVSHQ6sAnoD9BmgmwQoN2sN",
    standard: "spl-token",
  },
  {
    // Обёрнутый SOL. Программа-владелец mint — классический spl-token,
    // знаков девять, как у самого SOL: проверено getAccountInfo.
    // Цена берётся по СВОЕМУ идентификатору wrapped-solana, а не по solana:
    // это разные записи в источнике цен, и подменять одну другой нельзя.
    key: "solana:So11111111111111111111111111111111111111112",
    symbol: "WSOL",
    decimals: 9,
    stable: false,
    base: "SOL",
    price: { kind: "coin", id: "wrapped-solana" },
    contract: "So11111111111111111111111111111111111111112",
    standard: "spl-token",
  },
];

/**
 * Отслеживаемые jetton-Активы TON. Здесь contract — это адрес jetton-мастера.
 * Ключ строится по сырой форме адреса мастера, а не по дружелюбной: EQ-запись
 * и UQ-запись — это один и тот же адрес, и ключ по строке разъехался бы на два.
 *
 * Помощник usd() здесь не годится: он строит ключ через toLowerCase, а
 * в дружелюбной записи регистр значащий — это часть самой записи.
 *
 * Внимание к числу знаков: у USDT на TON их ШЕСТЬ, а у самого TON — девять,
 * и оба Актива живут в одном Источнике. Взять «знаки Сети» значит занизить
 * USDT ровно в тысячу раз без единой ошибки. Шесть подтверждены двумя
 * независимыми источниками: jetton_content.decimals у мастера и метаданные
 * tonapi; Источник сверяет их с чейном сам и падает на расхождении.
 *
 * Цена берётся идентификатором монеты, а не адресом контракта: разрешено
 * живой сверкой через /coins/the-open-network/contract/{адрес мастера} →
 * id "tether". Контрактный путь для TON вдобавок неудобен тем, что CoinGecko
 * возвращает ключ в исходном смешанном регистре.
 *
 * Стабильность объявлена здесь, а не выведена из symbol: настоящий symbol
 * этого Актива — «USD₮» с символом U+20AE, и проверка symbol === "USDT"
 * тихо не сработала бы.
 */
export const tonTokens: TokenAsset[] = [
  {
    key: "ton:0:b113a994b5024a16719f69139328eb759596c38a25f59028b146fecdc3621dfe",
    symbol: "USDT",
    decimals: 6,
    stable: true,
    base: "USDT",
    price: { kind: "coin", id: "tether" },
    contract: "EQCxE6mUtQJKFnGfaROTKOt1lZbDiiX1kCixRv7Nw2Id_sDs",
  },
  {
    // На TON этот жетон называется tsUSDe — так его подписывает LayerZero
    // в метаданных мастера. Символ оставлен общий, sUSDe: это тот же Актив,
    // и цена у него та же. Шесть знаков подтверждены jetton_content.decimals.
    key: "ton:0:d0e545323c7acb7102653c073377f7e3c67f122eb94d430a250739f109d4a57d",
    symbol: "sUSDe",
    decimals: 6,
    stable: true,
    pegged: false,
    price: { kind: "coin", id: "ethena-staked-usde" },
    contract: "EQDQ5UUyPHrLcQJlPAczd_fjxn8SLrlNQwolBznxCdSlfQwr",
  },
  {
    // Шесть знаков подтверждены jetton_content.decimals у самого мастера;
    // Источник сверяет их с чейном и падает на расхождении.
    key: "ton:0:086fa2a675f74347b08dd4606a549b8fdb98829cb282bc1949d3b12fbaed9dcc",
    symbol: "USDe",
    decimals: 6,
    stable: true,
    base: "USDe",
    price: { kind: "coin", id: "ethena-usde" },
    contract: "EQAIb6KmdfdDR7CN1GBqVJuP25iCnLKCvBlJ07Evuu2dzP5f",
  },
  {
    // xRocket (XROCK): девять знаков по jetton_content.decimals мастера,
    // идентификатор разрешён /coins/the-open-network/contract/{мастер}.
    key: "ton:0:157c463688a4a91245218052c5580807792cf6347d9757e32f0ee88a179a6549",
    symbol: "XROCK",
    decimals: 9,
    stable: false,
    price: { kind: "coin", id: "xrocket" },
    contract: "EQAVfEY2iKSpEkUhgFLFWAgHeSz2NH2XV-MvDuiKF5plSbsU",
  },
  {
    // Storm Trade (STORM): девять знаков по jetton_content.decimals мастера,
    // идентификатор разрешён /coins/the-open-network/contract/{мастер}.
    // Метаданные у мастера внешние, symbol toncenter по нему не отдаёт, —
    // подпись и знаки сверены по jetton-кошельку и CoinGecko.
    key: "ton:0:6ca2c99c66b0fa1478a303ba9618bc39c28fda1fc50de37e618bddf98c9fd24c",
    symbol: "STORM",
    decimals: 9,
    stable: false,
    price: { kind: "coin", id: "storm-trade" },
    contract: "EQBsosmcZrD6FHijA7qWGLw5wo_aH8UN435hi935jJ_STORM",
  },
];


/**
 * Robinhood Chain — L2 Robinhood на стеке Arbitrum, chainId 4663. Узел —
 * официальный публичный (с ограничением частоты, одному мультиколлу на Снимок
 * его хватает). Multicall3 живёт по каноническому адресу, проверено eth_getCode.
 *
 * USDG — доллар Paxos, маржа Lighter Robinhood; адрес совпадает с тем, что
 * CoinGecko называет для платформы robinhood.
 *
 * Токены акций и фондов взяты не по догадке, а из первоисточника: это ровно
 * список залогов Lighter Robinhood (`l1_address` в его assetDetails). У всех
 * symbol() совпал и decimals() равен 18 на самом контракте, идентификатор
 * цены — сверкой /coins/robinhood/contract/{адрес} (2026-11-20). Полного
 * реестра токенов Robinhood нет, индексатора тоже (ADR-0002): новая акция
 * добавляется строкой сюда. PONS — не акция, а монета сети; в списке залогов
 * она есть, CoinGecko её знает, поэтому учитывается наравне.
 */
const robinhood: NetworkConfig = {
  id: "robinhood",
  title: "Robinhood Chain",
  rpcUrl: "https://rpc.mainnet.chain.robinhood.com",
  nativeAsset: {
    key: "coin:ethereum",
    symbol: "ETH",
    decimals: 18,
    stable: false,
    base: "ETH",
    price: { kind: "coin", id: "ethereum" },
  },
  tokens: [
    usd("robinhood", "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168", "USDG", 6, "global-dollar", "USDG"),
    volatile("robinhood", "0xaF3D76f1834A1d425780943C99Ea8A608f8a93f9", "AAPL", 18, "apple-robinhood-tokenized-stock"),
    volatile("robinhood", "0x12f190a9F9d7D37a250758b26824B97CE941bF54", "AMZN", 18, "amazon-robinhood-tokenized-stock"),
    volatile("robinhood", "0x2e0847E8910a9732eB3fb1bb4b70a580ADAD4FE3", "GOOGL", 18, "alphabet-class-a-robinhood-tokenized-stock"),
    volatile("robinhood", "0xc0D6457C16Cc70d6790Dd43521C899C87ce02f35", "META", 18, "meta-platforms-robinhood-tokenized-stock"),
    volatile("robinhood", "0xe93237C50D904957Cf27E7B1133b510C669c2e74", "MSFT", 18, "microsoft-robinhood-tokenized-stock"),
    volatile("robinhood", "0xd0601CE157Db5bdC3162BbaC2a2C8aF5320D9EEC", "NVDA", 18, "nvidia-robinhood-tokenized-stock"),
    volatile("robinhood", "0x322F0929c4625eD5bAd873c95208D54E1c003b2d", "TSLA", 18, "tesla-robinhood-tokenized-stock"),
    volatile("robinhood", "0xb0992820E760d836549ba69BC7598b4af75dEE03", "ORCL", 18, "oracle-robinhood-tokenized-stock"),
    volatile("robinhood", "0x4a0E65A3EcceC6dBe60AE065F2e7bb85Fae35eEa", "SPCX", 18, "spacex-robinhood-tokenized-stock"),
    volatile("robinhood", "0xad25Ac6C84D497db898fa1E8387bf6Af3532a1c4", "BABA", 18, "alibaba-robinhood-tokenized-stock"),
    volatile("robinhood", "0x822CC93fFD030293E9842c30BBD678F530701867", "BE", 18, "bloom-energy-robinhood-tokenized-stock"),
    volatile("robinhood", "0xd917B029C761D264c6A312BBbcDA868658eF86a6", "USAR", 18, "usa-rare-earth-robinhood-tokenized-stock"),
    volatile("robinhood", "0xa30FA36Db767ad9eD3f7a60fC79526fB4d56D344", "USO", 18, "united-states-oil-fund-robinhood-tokenized-stock"),
    volatile("robinhood", "0x6330D8C3178a418788dF01a47479c0ce7CCF450b", "COIN", 18, "coinbase-robinhood-tokenized-stock"),
    volatile("robinhood", "0xdF0992E440dD0be65BD8439b609d6D4366bf1CB5", "CRCL", 18, "circle-internet-group-robinhood-tokenized-stock"),
    volatile("robinhood", "0xD5f3879160bc7c32ebb4dC785F8a4F505888de68", "QQQ", 18, "invesco-qqq-robinhood-tokenized-stock"),
    volatile("robinhood", "0x117cc2133c37B721F49dE2A7a74833232B3B4C0C", "SPY", 18, "spdr-s-p-500-etf-trust-robinhood-tokenized-stock"),
    volatile("robinhood", "0x92FD66527192E3e61d4DDd13322Aa222DE86F9B5", "SGOV", 18, "ishares-0-3-month-treasury-bond-etf-robinhood-tokenized-stock"),
    volatile("robinhood", "0x411eFb0E7f985935DAec3D4C3ebaEa0d0AD7D89f", "SLV", 18, "ishares-silver-trust-robinhood-tokenized-stock"),
    volatile("robinhood", "0x86923f96303D656E4aa86D9d42D1e57ad2023fdC", "AMD", 18, "amd-robinhood-tokenized-stock"),
    volatile("robinhood", "0xc72b96e0E48ecd4DC75E1e45396e26300BC39681", "INTC", 18, "intel-robinhood-tokenized-stock"),
    volatile("robinhood", "0xfF080c8ce2E5feadaCa0Da81314Ae59D232d4afD", "MU", 18, "micron-technology-robinhood-tokenized-stock"),
    volatile("robinhood", "0xB90A19fF0Af67f7779afF50A882A9CfF42446400", "SNDK", 18, "sandisk-corporation-robinhood-tokenized-stock"),
    volatile("robinhood", "0x5f10A1C971B69e47e059e1dC91901B59b3fB49C3", "CRWV", 18, "coreweave-robinhood-tokenized-stock"),
    volatile("robinhood", "0x894E1EC2D74FFE5AEF8Dc8A9e84686acCB964F2A", "PLTR", 18, "palantir-technologies-robinhood-tokenized-stock"),
    volatile("robinhood", "0x39dBED3a2bd333467115dE45665cC57F813C4571", "PONS", 18, "pons"),
    volatile("robinhood", "0xbbB6c29bCc3a1028A2B54310DF73F4F7A3bcB373", "ANT", 18, "anthropic-pbc-robinhood-token"),
  ],
};

/**
 * Сети, опрашиваемые по умолчанию. Выключить лишнюю можно флагом enabled
 * в личной конфигурации — переписывать ради этого весь список не нужно.
 */
export const networks: NetworkConfig[] = [ethereum, arbitrum, base, bsc, polygon, optimism, abstract, hyperevm, robinhood];

/**
 * Активы перп-дексов приходят списком, которого мы не знаем заранее, поэтому
 * их стабильность объявляется здесь, а не угадывается по symbol. Регистр
 * значащий: Hyperliquid называет Ethena USDe символом USDE, а не USDe.
 * USDG — маржа Lighter Robinhood.
 */
export const stableSymbols: string[] = ["USDC", "USDT", "USDT0", "USDH", "USDE", "USDG"];

/**
 * Личная конфигурация — набор ПЕРЕОПРЕДЕЛЕНИЙ, а не полная копия. Всё, чего
 * она не назвала, берётся из выверенных справочных данных выше.
 *
 * Так сделано потому, что полная копия устаревает молча: Актив, добавленный
 * в репозиторий, до владельца не доезжает, и средства на нём просто перестают
 * считаться при формально полном Снимке.
 */
export type PersonalConfig = Partial<Omit<Config, "manualHoldings">>;

const ALL_PERP_DEXES = Object.fromEntries(PERP_DEX_IDS.map((dex) => [dex, true])) as Record<
  PerpDexId,
  boolean
>;

/** Справочная таблица и её человеческое название — для честного отчёта о подмене. */
const REFERENCE = [
  ["networks", "Сети"],
  ["tronTokens", "Активы Tron"],
  ["solanaTokens", "Активы Solana"],
  ["tonTokens", "Активы TON"],
  ["stableSymbols", "Стабильные Активы перп-дексов"],
] as const;

/**
 * Достраивает личную конфигурацию до полной справочными данными.
 *
 * Подменённые таблицы возвращаются отдельным списком: подмена — законный
 * приём (свой узел, выключенная Сеть), но она означает, что новые Активы
 * из репозитория в эту таблицу больше не попадут, и знать об этом владелец
 * должен, а не выяснять по пропавшим средствам.
 */
export function withReference(personal: PersonalConfig): {
  config: Config;
  overrides: string[];
} {
  return {
    config: {
      ...personal,
      // Адресов в личной конфигурации может не быть вовсе: Список отслеживания
      // ведётся в браузере, а файл для него — только зерно (ADR-0005).
      evmAddresses: personal.evmAddresses ?? [],
      networks: personal.networks ?? networks,
      tronTokens: personal.tronTokens ?? tronTokens,
      solanaTokens: personal.solanaTokens ?? solanaTokens,
      tonTokens: personal.tonTokens ?? tonTokens,
      stableSymbols: personal.stableSymbols ?? stableSymbols,
      // Перп-дексы читаются все, как Сети: площадку, которую забыли включить,
      // трекер пропустил бы молча вместе с деньгами на ней. Файл может
      // выключить отдельную площадку явным false.
      perpDexes: { ...ALL_PERP_DEXES, ...personal.perpDexes },
    },
    overrides: REFERENCE.filter(([field]) => personal[field] !== undefined).map(([, title]) => title),
  };
}
