import { describe, expect, it } from "vitest";
import { networks, solanaTokens, stableSymbols, tonTokens, tronTokens, withReference } from "./assets";
import { listSources } from "./sources";
import type { TokenAsset } from "./types";

/**
 * Справочные данные проверяются как данные: не «работает ли код», а «то ли
 * в таблицах написано». Молчаливо неверная таблица — самый дорогой класс
 * ошибки в этом проекте: Снимок остаётся полным, а средств в нём нет.
 */

const tokensOf = (id: string) => networks.find((network) => network.id === id)?.tokens ?? [];

describe("withReference", () => {
  it("достраивает личную конфигурацию, в которой таблиц Активов нет вовсе", () => {
    // Ровно эта дыра и съела USDT на Tron: личная конфигурация была
    // урезанной копией примера и таблицу Активов Tron не содержала,
    // поэтому у Адреса читался только TRX — без единой ошибки.
    const { config, overrides } = withReference({ evmAddresses: [] });

    expect(config.tronTokens?.length).toBeGreaterThan(0);
    expect(config.solanaTokens?.length).toBeGreaterThan(0);
    expect(config.tonTokens?.length).toBeGreaterThan(0);
    expect(config.networks.length).toBeGreaterThan(0);
    expect(overrides).toEqual([]);
  });

  it("называет каждую справочную таблицу, которую личная конфигурация подменила", () => {
    const { overrides } = withReference({ evmAddresses: [], networks: [], tronTokens: [] });
    expect(overrides).toEqual(["Сети", "Активы Tron"]);
  });

  it("оставляет подменённую таблицу как есть, а не сливает её со справочной", () => {
    // Слияние вернуло бы Актив, который владелец убрал намеренно.
    const { config } = withReference({ evmAddresses: [], tronTokens: [] });
    expect(config.tronTokens).toEqual([]);
  });

  it("даёт рабочую конфигурацию из одних только Адресов", () => {
    const { config } = withReference({
      evmAddresses: [{ address: "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045" }],
      tronAddresses: [{ address: "TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t" }],
    });
    expect(listSources(config).map((source) => source.id)).toContain("tron");
  });
});

describe("состав отслеживаемых Активов", () => {
  it("несёт USDT и USDC в Tron", () => {
    expect(tronTokens.map((token) => token.symbol).sort()).toEqual(["USDC", "USDT"]);
  });

  it("несёт стабильные Активы в каждом не-EVM семействе", () => {
    for (const table of [tronTokens, solanaTokens, tonTokens]) {
      expect(table.filter((token) => token.stable).length).toBeGreaterThan(0);
    }
  });

  it("несёт USDT и USDC в каждой EVM-Сети", () => {
    // По Базовому активу, а не по symbol: на Abstract нативного USDC нет,
    // только мостовой USDC.e, — и это те же доллары владельца.
    // Robinhood Chain — исключение: ни USDC, ни USDT у CoinGecko на платформе
    // robinhood нет (проверено 2026-11-20), доллар этой Сети — USDG.
    for (const network of networks.filter((candidate) => candidate.id !== "robinhood")) {
      const bases = network.tokens.map((token) => token.base);
      expect(bases).toContain("USDT");
      expect(bases).toContain("USDC");
    }
  });
});

describe("USDe", () => {
  const usde = (tokens: TokenAsset[]): TokenAsset[] =>
    tokens.filter((token) => token.symbol === "USDe");

  it("объявлен в тех Сетях, где он проверен живым вызовом", () => {
    for (const id of ["ethereum", "arbitrum", "base", "bsc", "optimism", "hyperevm"]) {
      expect(usde(tokensOf(id))).toHaveLength(1);
    }
  });

  it("НЕ объявлен на Polygon и Abstract: контракта там не существует", () => {
    // eth_call к адресу, по которому USDe живёт на других Сетях, возвращает
    // здесь пустой результат. Объявленный «на всякий случай» Актив читал бы
    // пустоту и показывал ноль там, где Актива нет вовсе.
    expect(usde(tokensOf("polygon"))).toEqual([]);
    expect(usde(tokensOf("abstract"))).toEqual([]);
  });

  it("объявлен в Solana и TON", () => {
    expect(usde(solanaTokens)).toHaveLength(1);
    expect(usde(tonTokens)).toHaveLength(1);
  });

  it("несёт СВОЁ число знаков в каждом семействе", () => {
    // Восемнадцать в EVM, девять в Solana, шесть в TON. Перенос строки между
    // семействами не сломал бы ничего заметного — количество просто уехало бы
    // на девять или двенадцать порядков.
    expect(usde(tokensOf("ethereum"))[0]?.decimals).toBe(18);
    expect(usde(tokensOf("bsc"))[0]?.decimals).toBe(18);
    expect(usde(solanaTokens)[0]?.decimals).toBe(9);
    expect(usde(tonTokens)[0]?.decimals).toBe(6);
  });

  it("берёт цену по одному идентификатору во всех семействах", () => {
    // В отличие от USDT и USDC, у которых на каждой Сети своя мостовая
    // эмиссия со своей котировкой, USDe везде один и тот же Актив.
    const all = [...networks.flatMap((network) => network.tokens), ...solanaTokens, ...tonTokens];
    for (const token of usde(all)) {
      expect(token.price).toEqual({ kind: "coin", id: "ethena-usde" });
      expect(token.stable).toBe(true);
    }
  });

  it("объявлен стабильным и на перп-дексах, где он приходит символом USDE", () => {
    // Регистр значащий: Hyperliquid называет его USDE, а не USDe.
    expect(stableSymbols).toContain("USDE");
  });
});

describe("sUSDe", () => {
  const susde = (tokens: TokenAsset[]): TokenAsset[] =>
    tokens.filter((token) => token.symbol === "sUSDe");

  it("объявлен там, где проверен, и не объявлен на Polygon и Abstract", () => {
    for (const id of ["ethereum", "arbitrum", "base", "bsc", "optimism", "hyperevm"]) {
      expect(susde(tokensOf(id))).toHaveLength(1);
    }
    expect(susde(tokensOf("polygon"))).toEqual([]);
    expect(susde(tokensOf("abstract"))).toEqual([]);
    expect(susde(solanaTokens)).toHaveLength(1);
    expect(susde(tonTokens)).toHaveLength(1);
  });

  it("объявлен долларовым, но НЕ привязанным к доллару", () => {
    // Он законно стоит дороже доллара и дорожает дальше: это накопленная
    // доходность, а не отвязка. В стабильную долю он входит, а на отвязку
    // не проверяется — иначе тревога звучала бы всегда.
    const all = [...networks.flatMap((network) => network.tokens), ...solanaTokens, ...tonTokens];
    for (const token of susde(all)) {
      expect(token.stable).toBe(true);
      expect(token.pegged).toBe(false);
      expect(token.price).toEqual({ kind: "coin", id: "ethena-staked-usde" });
    }
  });

  it("отличается от USDe контрактом, ценой и числом знаков по семействам", () => {
    // Один и тот же symbol у разных Активов — обычное дело; здесь разные
    // и Активы, и цены, поэтому идентификаторы обязаны различаться.
    const usdeEth = tokensOf("ethereum").find((token) => token.symbol === "USDe");
    const susdeEth = susde(tokensOf("ethereum"))[0];
    expect(susdeEth?.contract).not.toBe(usdeEth?.contract);
    expect(susdeEth?.price).not.toEqual(usdeEth?.price);

    expect(susde(tokensOf("ethereum"))[0]?.decimals).toBe(18);
    expect(susde(solanaTokens)[0]?.decimals).toBe(9);
    expect(susde(tonTokens)[0]?.decimals).toBe(6);
  });
});

describe("обёрнутые нативные монеты", () => {
  const wrappedOf = (id: string): TokenAsset[] =>
    tokensOf(id).filter((token) => /^W/.test(token.symbol));

  it("объявлены в каждой EVM-Сети — своя обёртка своей монеты", () => {
    // На Polygon обёртка нативной монеты называется WPOL, а не WETH,
    // а на BSC — WBNB. Подставить WETH «как везде» значило бы объявить
    // Актив, которым владелец не владеет, и не объявить тот, которым владеет.
    expect(wrappedOf("ethereum").map((token) => token.symbol)).toEqual(["WETH"]);
    expect(wrappedOf("arbitrum").map((token) => token.symbol)).toEqual(["WETH"]);
    expect(wrappedOf("base").map((token) => token.symbol)).toEqual(["WETH"]);
    expect(wrappedOf("optimism").map((token) => token.symbol)).toEqual(["WETH"]);
    expect(wrappedOf("polygon").map((token) => token.symbol)).toEqual(["WPOL", "WETH"]);
    expect(wrappedOf("bsc").map((token) => token.symbol)).toEqual(["WBNB", "WETH"]);
    expect(wrappedOf("abstract").map((token) => token.symbol)).toEqual(["WETH"]);
    expect(wrappedOf("hyperevm").map((token) => token.symbol)).toEqual(["WHYPE"]);
  });

  it("объявлен WSOL в Solana", () => {
    expect(solanaTokens.filter((token) => token.symbol === "WSOL")).toHaveLength(1);
  });

  it("не считаются стабильными: это та же волатильная монета в виде токена", () => {
    for (const network of networks) {
      for (const token of wrappedOf(network.id)) {
        expect(token.stable).toBe(false);
      }
    }
    expect(solanaTokens.find((token) => token.symbol === "WSOL")?.stable).toBe(false);
  });

  it("берут цену КАЖДЫЙ по своему идентификатору", () => {
    // Главная ловушка: WETH на Arbitrum, Base, Optimism, Polygon и BSC —
    // разные мостовые эмиссии со своими котировками. Один идентификатор
    // на всех показывал бы цену не того Актива, которым владеешь, —
    // и отвязка любой из эмиссий осталась бы невидимой.
    const ids = networks
      .flatMap((network) => wrappedOf(network.id))
      .map((token) => (token.price.kind === "coin" ? token.price.id : token.price.kind));

    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).not.toContain("ethereum");
  });

  it("несут восемнадцать знаков в EVM и девять в Solana", () => {
    for (const network of networks) {
      for (const token of wrappedOf(network.id)) {
        expect(token.decimals).toBe(18);
      }
    }
    expect(solanaTokens.find((token) => token.symbol === "WSOL")?.decimals).toBe(9);
  });
});

describe("ключи Активов", () => {
  it("различают Активы внутри каждой таблицы", () => {
    // Ключ — единица агрегации поперёк Источников: совпадение ключей
    // склеило бы два разных Актива в один Холдинг.
    for (const table of [...networks.map((network) => network.tokens), tronTokens, solanaTokens, tonTokens]) {
      const keys = table.map((token) => token.key);
      expect(new Set(keys).size).toBe(keys.length);
    }
  });

  it("не повторяются между Сетями: один symbol в разных Сетях — разные Активы", () => {
    const keys = networks.flatMap((network) => network.tokens.map((token) => token.key));
    expect(new Set(keys).size).toBe(keys.length);
  });
});

describe("Robinhood Chain", () => {
  const robinhood = () => networks.find((network) => network.id === "robinhood");
  const token = (symbol: string) => tokensOf("robinhood").find((t) => t.symbol === symbol);

  it("опрашивается по умолчанию через публичный узел, нативная — ETH", () => {
    const network = robinhood();
    expect(network?.rpcUrl).toBe("https://rpc.mainnet.chain.robinhood.com");
    expect(network?.nativeAsset.key).toBe("coin:ethereum");
    expect(network?.nativeAsset.base).toBe("ETH");
  });

  it("знает USDG — маржу Lighter Robinhood", () => {
    expect(token("USDG")).toMatchObject({
      contract: "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168",
      decimals: 6,
      stable: true,
      base: "USDG",
      price: { kind: "coin", id: "global-dollar" },
    });
  });

  it("знает токены акций с их собственной котировкой", () => {
    expect(token("NVDA")).toMatchObject({
      contract: "0xd0601CE157Db5bdC3162BbaC2a2C8aF5320D9EEC",
      decimals: 18,
      stable: false,
      price: { kind: "coin", id: "nvidia-robinhood-tokenized-stock" },
    });
  });

  it("не повторяет ключей и ставит Сеть в каждый ключ", () => {
    const keys = tokensOf("robinhood").map((t) => t.key);
    expect(keys.length).toBeGreaterThan(2);
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys.every((key) => key.startsWith("robinhood:"))).toBe(true);
  });
});

describe("перп-дексы по умолчанию", () => {
  it("читаются все, как Сети, если файл не сказал иначе", () => {
    expect(withReference({}).config.perpDexes).toEqual({
      hyperliquid: true,
      lighter: true,
      "lighter-rh": true,
    });
  });

  it("файл может выключить отдельную площадку и задать Адреса", () => {
    const { config } = withReference({ perpDexes: { lighter: false, addresses: ["0x01"] } });
    expect(config.perpDexes).toEqual({
      hyperliquid: true,
      lighter: false,
      "lighter-rh": true,
      addresses: ["0x01"],
    });
  });
});
