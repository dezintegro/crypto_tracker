import type { Config, NetworkConfig, SolanaTokenAsset, TokenAsset } from "./domain/types";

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
const tronTokens: TokenAsset[] = [
  {
    key: "tron:TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t",
    symbol: "USDT",
    decimals: 6,
    stable: true,
    price: { kind: "coin", id: "tether" },
    contract: "TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t",
  },
  {
    key: "tron:TEkxiTehnzSmSe2XqrBj4w32RUN966rdz8",
    symbol: "USDC",
    decimals: 6,
    stable: true,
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
const solanaTokens: SolanaTokenAsset[] = [
  {
    key: "solana:Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB",
    symbol: "USDT",
    decimals: 6,
    stable: true,
    price: { kind: "coin", id: "tether" },
    contract: "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB",
    standard: "spl-token",
  },
  {
    key: "solana:EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
    symbol: "USDC",
    decimals: 6,
    stable: true,
    price: { kind: "coin", id: "usd-coin" },
    contract: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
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
const tonTokens: TokenAsset[] = [
  {
    key: "ton:0:b113a994b5024a16719f69139328eb759596c38a25f59028b146fecdc3621dfe",
    symbol: "USDT",
    decimals: 6,
    stable: true,
    price: { kind: "coin", id: "tether" },
    contract: "EQCxE6mUtQJKFnGfaROTKOt1lZbDiiX1kCixRv7Nw2Id_sDs",
  },
];

export const config: Config = {
  // Активы перп-дексов приходят списком, которого мы не знаем заранее,
  // поэтому их стабильность объявляется здесь, а не угадывается по symbol.
  stableSymbols: ["USDC", "USDT", "USDT0", "USDH"],

  /**
   * Отслеживаемые EVM-Адреса — СПИСОК: у владельца их обычно несколько
   * (холодный, торговый, отдельные под разное), и все они складываются в один
   * Портфель. Каждый Адрес объявляется ОДИН раз и проверяется во всех
   * включённых EVM-Сетях: дублировать его по Сетям не нужно.
   *
   * Ярлык Кошелька необязателен и нужен только для отображения — он подписывает
   * Адреса в раскрытиях разрезов и в подсчёт не входит (CONTEXT.md, «Кошелёк»).
   *
   * Число Источников от числа Адресов не растёт: Источник остаётся один на Сеть
   * и читает все Адреса одним мультиколлом, поэтому недоступный узел даёт одну
   * запись в Полноте на Сеть, а не по одной на Адрес. Пустой Адрес рядом
   * с непустым — это ноль Холдингов, а не недоступный Источник.
   */
  evmAddresses: [
    { address: "0x0000000000000000000000000000000000000000", wallet: "холодный" },
    // { address: "0x...", wallet: "торговый" },
  ],
  networks: [ethereum, arbitrum, base, bsc, polygon, optimism],

  /**
   * Отслеживаемые Адреса в Bitcoin: производные адреса из xpub не обходятся —
   * владелец перечисляет их сам. Пока строка закомментирована, Источник
   * выключен — в сумму он не входит и Полноту не портит. Остаток читается
   * у blockstream.info: ключей он не требует и отдаёт
   * Access-Control-Allow-Origin (ADR-0001). Батча у него нет, поэтому запрос
   * идёт на каждый Адрес по очереди.
   */
  // bitcoinAddresses: [{ address: "bc1q...", wallet: "холодный" }],

  /**
   * Отслеживаемые Адреса в Tron — свои, а не EVM-Адреса: Tron не EVM-Сеть.
   * Записывать их нужно в base58 (начинаются с T) либо в hex с префиксом 41.
   * Форма 0x не годится: TronGrid принимает её и отвечает успехом с пустым
   * состоянием, так что все средства выглядели бы как отсутствующие — поэтому
   * она отвергается явно, а EVM-Адреса сюда не подставляются.
   *
   * Пока строка закомментирована, Источник выключен — в сумму он не входит
   * и Полноту не портит. Читается TronGrid: ключей он не требует и отдаёт
   * Access-Control-Allow-Origin (ADR-0001). Без ключа лимит — ровно один
   * запрос в секунду, поэтому Tron опрашивается заметно медленнее остальных
   * Сетей: по запросу на TRX и на каждый Актив КАЖДОГО Адреса.
   */
  // tronAddresses: [{ address: "T...", wallet: "торговый" }],
  tronTokens,

  /**
   * Отслеживаемые Адреса в Solana — свои, а не EVM-Адреса: Solana не EVM-Сеть,
   * её Адрес записан в base58 из тридцати двух байт. Кошельков здесь может быть
   * столько же, сколько в EVM, и все они читаются одним Источником.
   *
   * Пока строка закомментирована, Источник выключен — в сумму он не входит
   * и Полноту не портит. Читается publicnode: ключей он не требует и отдаёт
   * Access-Control-Allow-Origin (ADR-0001).
   *
   * Перечисление токен-аккаунтов владельца этот узел блокирует вместе со всем
   * классом индексирующих запросов (getTokenAccountsByOwner,
   * getTokenAccountBalance, getTokenSupply — все HTTP 403), поэтому остаток
   * каждого Актива читается по выведенному адресу его ассоциированного
   * токен-аккаунта. Отсутствие такого аккаунта — это ноль, а не сбой.
   *
   * Что в сумму НЕ входит: делегированный SOL. getBalance отдаёт только
   * лампорты самого аккаунта, а стейк лежит в отдельных stake-аккаунтах,
   * найти которые без индексирующих методов нельзя. Если у владельца есть
   * стейк, сумма по Solana занижена на него.
   */
  // solanaAddresses: [{ address: "...", wallet: "холодный" }],
  solanaTokens,

  /**
   * Отслеживаемые Адреса в TON — свои, а не EVM-Адреса: TON не EVM-Сеть.
   * Записать их можно как угодно: сырой формой 0:<64 hex> либо дружелюбной,
   * EQ... или UQ... — это ОДИН и тот же Адрес, различается только флаг
   * возврата, и Источник приводит любую запись к сырой сам.
   *
   * Пока строка закомментирована, Источник выключен — в сумму он не входит
   * и Полноту не портит. Читается toncenter: ключей он не требует и отдаёт
   * Access-Control-Allow-Origin (ADR-0001). Берётся версия v3 и только она:
   * остатки приходят десятичными строками, а неинициализированный Адрес
   * и отсутствующий jetton-кошелёк — пустым списком с HTTP 200, то есть нулём
   * Холдингов, а не недоступностью. Смешивать v3 с v2 нельзя: v2 на том же
   * Адресе отвечает "0", и формы ответов несовместимы.
   *
   * Что в сумму НЕ входит: застейканный TON и средства в пулах — читается
   * только остаток самого Адреса и jetton-кошельки списка ниже.
   */
  // tonAddresses: [{ address: "UQ...", wallet: "основной" }],
  tonTokens,

  /**
   * Остаток на Bybit вписывается руками и в Базовой валюте: приватные эндпоинты
   * биржи требуют HMAC-подписи секретом, а секрету в браузере не место (ADR-0001).
   * Пока строка закомментирована, Источник выключен — в сумму он не входит
   * и Полноту не портит. Ключи Bybit тут не нужны и нигде не хранятся.
   */
  // bybitHoldingUsd: 1234.56,

  /**
   * Перп-дексы читаются по EVM-Адресам и без ключей: Hyperliquid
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
  perpDexes: {
    hyperliquid: true,
    lighter: true,

    /**
     * По каким EVM-Адресам спрашивать. Счёт на перп-дексе обычно привязан
     * к одному Адресу, поэтому перечислить его здесь дешевле: три Адреса дали
     * бы шесть обращений вместо двух, четыре из которых заведомо пустые.
     * Пока строка закомментирована, спрашиваются ВСЕ EVM-Адреса — безопасное
     * умолчание: при переезде средств конфигурацию править не придётся.
     * Ярлык Кошелька здесь не повторяется: он берётся у одноимённого
     * EVM-Адреса выше.
     */
    // addresses: ["0x0000000000000000000000000000000000000000"],
  },
};
