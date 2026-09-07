import { describe, expect, it } from "vitest";
import {
  networks,
  restoreAsset,
  solanaTokens,
  stableSymbols,
  tonTokens,
  tronTokens,
  withReference,
} from "./assets";
import { byAsset } from "./slices";
import { listSources } from "./sources";
import type { Asset, Holding, Snapshot, TokenAsset } from "./types";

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
    for (const network of networks) {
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

/**
 * Холдинг из готового Актива. Разрезу нужны Источник, стоимость и сам Актив;
 * количество здесь роли не играет — по местам оно не складывается.
 */
function holdingOf(sourceId: string, asset: Asset, valueUsd: number): Holding {
  return {
    sourceId,
    sourceTitle: sourceId,
    sourceKind: sourceId === "bybit" ? "exchange" : "onchain",
    asset,
    amount: 1n,
    priceUsd: valueUsd,
    valueUsd,
  };
}

/** Полный Снимок из готовых Холдингов: истории и Полноте здесь взяться неоткуда. */
function snapshotOf(holdings: Holding[]): Snapshot {
  return {
    at: new Date("2026-03-01T12:00:00.000Z"),
    holdings,
    totalValueUsd: holdings.reduce((total, holding) => total + (holding.valueUsd ?? 0), 0),
    unavailableSources: [],
    unpricedAssets: [],
    venuePricedAssets: [],
    priceFailures: [],
  };
}

describe("восстановление Актива по ключу", () => {
  it("Актив из справочника восстанавливается целиком, а масштаб берётся снаружи", () => {
    // Масштаб приходит от того, кто прочитал количество: в истории он общий
    // для всех Холдингов, и справочный перекрыл бы его чужим.
    const eth = restoreAsset("coin:ethereum", "ETH", 18);

    expect(eth.price).toEqual({ kind: "coin", id: "ethereum" });
    expect(eth.base).toBe("ETH");
    expect(restoreAsset("coin:ethereum", "ETH", 8).decimals).toBe(8);
  });

  it("стабильность Актива вне справочника ставится по символу, а не пустой", () => {
    // Монет биржи в справочнике почти нет, и пустая стабильность занижает
    // стабильную долю Портфеля на весь USDT с биржи — в истории и в Диффе.
    expect(restoreAsset("bybit:USDT", "USDT", 18).stable).toBe(true);
    expect(restoreAsset("hyperliquid:USDE", "USDE", 18).stable).toBe(true);
    expect(restoreAsset("bybit:XYZ", "XYZ", 18).stable).toBe(false);
  });

  it("Базовый актив вне справочника ставится по символу тем же правилом, что при съёмке", () => {
    // Иначе формы одной монеты разъезжаются по разным строкам разреза
    // (ADR-0007) ровно тогда, когда Снимок прочитан из истории.
    expect(restoreAsset("bybit:BTC", "BTC", 18).base).toBe("BTC");
    expect(restoreAsset("hyperliquid:USDT0", "USDT0", 18).base).toBe("USDT");
    expect(restoreAsset("bybit:XYZ", "XYZ", 18).base).toBeUndefined();
  });

  it("котировка вне справочника восстанавливается: тождественность Актива держится на ней", () => {
    // Без котировки отождествление падает на ключ, и BTC биржи отделяется
    // от BTC в Сети — тот же Портфель выглядит по-разному в зависимости
    // от того, свежий Снимок или перечитанный.
    expect(restoreAsset("bybit:BTC", "BTC", 18).price).toEqual({ kind: "coin", id: "bitcoin" });
    expect(restoreAsset("hyperliquid:HYPE", "HYPE", 8).price).toEqual({
      kind: "coin",
      id: "hyperliquid",
    });
  });

  it("BTC биржи из истории встаёт в одну строку раскрытия с BTC в Сети", () => {
    // Это та же проверка деньгами: две формы вместо одной — это два места
    // одного и того же биткойна, показанные владельцу как разные Активы.
    const restored = holdingOf("bybit", restoreAsset("bybit:BTC", "BTC", 18), 100);
    const onchain = holdingOf("bitcoin", restoreAsset("coin:bitcoin", "BTC", 8), 100);
    const rows = byAsset(snapshotOf([restored, onchain])).rows;

    expect(rows).toHaveLength(1);
    expect(rows[0]?.symbol).toBe("BTC");
    expect(rows[0]?.forms).toHaveLength(1);
  });

  it("монеты, объявленные поимённо, тоже в справочнике: BTC Сети восстанавливается целиком", () => {
    // Нативные монеты Bitcoin, Tron, Solana и TON объявлены не таблицей,
    // а по одной, и в справочник по ключу попадают отдельной строкой.
    // Забытые там, они поднимались бы из истории без котировки и Базового
    // актива — то есть отваливались бы в разрезе в собственную строку.
    expect(restoreAsset("coin:bitcoin", "BTC", 8).base).toBe("BTC");
    expect(restoreAsset("coin:solana", "SOL", 9).price).toEqual({ kind: "coin", id: "solana" });
    expect(restoreAsset("coin:tron", "TRX", 6).base).toBe("TRX");
    expect(restoreAsset("coin:the-open-network", "TON", 9).base).toBe("TON");
    // Доллар ручного ввода: потерянная стабильность выкинула бы его
    // из стабильной доли Портфеля при перечитывании Снимка.
    expect(restoreAsset("usd", "USD", 18).stable).toBe(true);
  });

  it("правило Источника не растекается на соседей: BTC перп-декса — не биткойн биржи", () => {
    // Спот перп-декса — не витрина биржи: тикер там занимает тот, кто его
    // занял, и «одна единица равна одной единице» без сверки было бы
    // догадкой, складывающей в одну строку разные деньги.
    expect(restoreAsset("hyperliquid:BTC", "BTC", 8).base).toBeUndefined();
    expect(restoreAsset("hyperliquid:BTC", "BTC", 8).price).toEqual({ kind: "unknown" });
    expect(restoreAsset("lighter:BTC", "BTC", 6).base).toBeUndefined();
  });

  it("не выдумывает цену: Актив вне справочника виден количеством без стоимости", () => {
    // Котировка по символу показала бы чужую цену при формально полном Снимке.
    expect(restoreAsset("bybit:XYZ", "XYZ", 8)).toEqual({
      key: "bybit:XYZ",
      symbol: "XYZ",
      decimals: 8,
      stable: false,
      price: { kind: "unknown" },
    });
    // Котировку Lighter отдаёт вместе с остатком, и в истории её нет:
    // справочных идентификаторов у этого Источника не заведено вовсе.
    expect(restoreAsset("lighter:USDC", "USDC", 6).price).toEqual({ kind: "unknown" });
  });

  it("Источник, которого система не знает, толкуется пустым, а не чужими таблицами", () => {
    // Ключ несёт Источник первым сегментом. Незнакомый — это Источник,
    // выключённый или ещё не написанный: его строка истории остаётся строкой
    // с количеством, а не получает Базовый актив от тёзки с биржи.
    expect(restoreAsset("okx:BTC", "BTC", 8)).toEqual({
      key: "okx:BTC",
      symbol: "BTC",
      decimals: 8,
      stable: false,
      price: { kind: "unknown" },
    });
  });
});
