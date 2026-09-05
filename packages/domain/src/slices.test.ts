import { describe, expect, it } from "vitest";
import { byAddress, byAsset, bySource, bySourceKind, byStability } from "./slices";
import type { Asset, Holding, Snapshot } from "./types";

/**
 * Шов B: разрезы — чистые функции над готовым Снимком. На вход идёт литерал,
 * сети эти тесты не касаются вовсе.
 */

const eth: Asset = {
  key: "coin:ethereum",
  symbol: "ETH",
  decimals: 18,
  stable: false,
  base: "ETH",
  price: { kind: "coin", id: "ethereum" },
};

/** USDC в Сети: шесть знаков. */
const ethereumUsdc: Asset = {
  key: "ethereum:0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48",
  symbol: "USDC",
  decimals: 6,
  stable: true,
  price: { kind: "coin", id: "usd-coin" },
};

/**
 * Тот же symbol, но на Hyperliquid у Актива ВОСЕМЬ знаков — потому ключ
 * и несёт в себе Источник: складывать эти bigint с шестизначными нельзя.
 */
const hyperliquidUsdc: Asset = {
  key: "hyperliquid:USDC",
  symbol: "USDC",
  decimals: 8,
  stable: true,
  price: { kind: "coin", id: "usd-coin" },
};

/** Мостовой USDC — ДРУГОЙ Актив: владелец развёл его в конфигурации symbol'ом. */
const bridgedUsdc: Asset = {
  key: "arbitrum:0xff970a61a04b1ca14834a43f5de4533ebddb5cc8",
  symbol: "USDC.e",
  decimals: 6,
  stable: true,
  price: { kind: "coin", id: "usd-coin-ethereum-bridged" },
};

const usd: Asset = {
  key: "usd",
  symbol: "USD",
  decimals: 2,
  stable: true,
  price: { kind: "fixed", priceUsd: 1 },
};

const address = "0x1111111111111111111111111111111111111111";
/** Второй Кошелёк владельца: тот же EVM-Адрес объявлен один раз на все Сети. */
const secondAddress = "0x2222222222222222222222222222222222222222";

const holdings: Holding[] = [
  {
    sourceId: "ethereum",
    sourceTitle: "Ethereum",
    sourceKind: "onchain",
    address,
    asset: eth,
    amount: 1_500_000_000_000_000_000n,
    priceUsd: 2000,
    valueUsd: 3000,
  },
  {
    sourceId: "ethereum",
    sourceTitle: "Ethereum",
    sourceKind: "onchain",
    address,
    asset: ethereumUsdc,
    amount: 1_000_000_000n,
    priceUsd: 1,
    valueUsd: 1000,
  },
  {
    sourceId: "arbitrum",
    sourceTitle: "Arbitrum One",
    sourceKind: "onchain",
    address,
    asset: bridgedUsdc,
    amount: 500_000_000n,
    priceUsd: 1,
    valueUsd: 500,
  },
  {
    sourceId: "hyperliquid",
    sourceTitle: "Hyperliquid",
    sourceKind: "perp-dex",
    address,
    asset: hyperliquidUsdc,
    amount: 25_000_000_000n,
    priceUsd: 1,
    valueUsd: 250,
  },
  {
    // У биржи Адреса нет.
    sourceId: "bybit",
    sourceTitle: "Bybit",
    sourceKind: "exchange",
    asset: usd,
    amount: 25_000n,
    priceUsd: 1,
    valueUsd: 250,
  },
];

/** Полный Снимок: 3000 волатильных плюс 2000 стабильных. */
const snapshot: Snapshot = {
  at: new Date("2026-01-01T12:00:00Z"),
  holdings,
  totalValueUsd: 5000,
  unavailableSources: [],
  unpricedAssets: [], venuePricedAssets: [], priceFailures: [],
};

describe("разрез на стабильные и волатильные", () => {
  it("даёт сумму, равную сумме стоимостей Холдингов", () => {
    const expected = holdings.reduce((total, holding) => total + (holding.valueUsd ?? 0), 0);

    expect(byStability(snapshot).totalValueUsd).toBe(expected);
    expect(byStability(snapshot).totalValueUsd).toBe(snapshot.totalValueUsd);
  });

  it("считает доли стабильных и волатильных от общей стоимости", () => {
    const slice = byStability(snapshot);

    expect(slice.rows.map((row) => [row.group, row.valueUsd, row.share])).toEqual([
      ["stable", 2000, 0.4],
      ["volatile", 3000, 0.6],
    ]);
  });

  it("оставляет обе строки даже у пустого Портфеля, а доли даёт нулями", () => {
    const slice = byStability({ ...snapshot, holdings: [], totalValueUsd: 0 });

    expect(slice.rows.map((row) => [row.group, row.valueUsd, row.share])).toEqual([
      ["stable", 0, 0],
      ["volatile", 0, 0],
    ]);
  });

  it("оставляет отвязавшийся Стабильный актив в стабильной категории", () => {
    const depegged: Snapshot = {
      ...snapshot,
      holdings: [
        holdings[0]!,
        // Тысяча USDC по $0.87: категория от котировки не меняется.
        { ...holdings[1]!, priceUsd: 0.87, valueUsd: 870 },
      ],
      totalValueUsd: 3870,
    };

    const slice = byStability(depegged);

    expect(slice.rows.map((row) => [row.group, row.valueUsd])).toEqual([
      ["stable", 870],
      ["volatile", 3000],
    ]);
  });

  it("несёт предупреждение об отвязке Стабильного актива", () => {
    const depegged: Snapshot = {
      ...snapshot,
      holdings: [{ ...holdings[1]!, priceUsd: 0.87, valueUsd: 870 }],
      totalValueUsd: 870,
    };

    const slice = byStability(depegged);

    expect(slice.depegged).toHaveLength(1);
    expect(slice.depegged[0]!.symbol).toBe("USDC");
    expect(slice.depegged[0]!.assetKey).toBe(ethereumUsdc.key);
    expect(slice.depegged[0]!.priceUsd).toBe(0.87);
    expect(slice.depegged[0]!.deviation).toBeCloseTo(0.13, 10);
    expect(slice.depegged[0]!.valueUsd).toBe(870);
  });

  it("не считает отвязкой обычный разброс котировки", () => {
    const noisy: Snapshot = {
      ...snapshot,
      holdings: [{ ...holdings[1]!, priceUsd: 0.999, valueUsd: 999 }],
      totalValueUsd: 999,
    };

    expect(byStability(noisy).depegged).toEqual([]);
  });

  it("не объявляет отвязанным Актив, у которого нет цены", () => {
    const unpriced: Snapshot = {
      ...snapshot,
      holdings: [{ ...holdings[1]!, priceUsd: undefined, valueUsd: undefined }],
      totalValueUsd: 0,
      unpricedAssets: ["USDC"],
    };

    expect(byStability(unpriced).depegged).toEqual([]);
  });

  it("сводит один отвязавшийся Актив из двух Источников в одно предупреждение", () => {
    const depegged: Snapshot = {
      ...snapshot,
      holdings: [
        { ...holdings[1]!, priceUsd: 0.87, valueUsd: 870 },
        {
          ...holdings[1]!,
          sourceId: "arbitrum",
          sourceTitle: "Arbitrum One",
          priceUsd: 0.87,
          valueUsd: 87,
        },
      ],
      totalValueUsd: 957,
    };

    const slice = byStability(depegged);

    expect(slice.depegged.map((depeg) => [depeg.symbol, depeg.valueUsd])).toEqual([["USDC", 957]]);
  });
});

describe("разрез по виду Источника", () => {
  it("разделяет он-чейн, перп-декс и биржу", () => {
    const slice = bySourceKind(snapshot);

    expect(slice.rows.map((row) => [row.kind, row.valueUsd, row.share])).toEqual([
      ["onchain", 4500, 0.9],
      ["perp-dex", 250, 0.05],
      ["exchange", 250, 0.05],
    ]);
  });

  it("не заводит строку виду Источника, в котором средств нет", () => {
    const slice = bySourceKind({
      ...snapshot,
      holdings: [holdings[0]!],
      totalValueUsd: 3000,
    });

    expect(slice.rows.map((row) => row.kind)).toEqual(["onchain"]);
  });
});

describe("разрез по Источнику", () => {
  it("даёт стоимость каждого Источника", () => {
    const slice = bySource(snapshot);

    expect(slice.rows.map((row) => [row.sourceId, row.valueUsd])).toEqual([
      // Ethereum — это ETH плюс USDC на одном Адресе.
      ["ethereum", 4000],
      ["arbitrum", 500],
      ["hyperliquid", 250],
      ["bybit", 250],
    ]);
  });

  it("несёт название и вид Источника, а не один его идентификатор", () => {
    const slice = bySource(snapshot);

    expect(slice.rows.map((row) => [row.title, row.kind])).toEqual([
      ["Ethereum", "onchain"],
      ["Arbitrum One", "onchain"],
      ["Hyperliquid", "perp-dex"],
      ["Bybit", "exchange"],
    ]);
  });

  it("складывает доли Источников в единицу", () => {
    const slice = bySource(snapshot);

    expect(slice.rows.reduce((total, row) => total + row.share, 0)).toBeCloseTo(1, 10);
  });

  it("показывает в раскрытии Адрес каждой строки", () => {
    // Источник читает все Адреса своей Сети сразу: без раскрытия холодный
    // и торговый Кошелёк в одной Сети слиплись бы в одну строку.
    const slice = bySource(
      snapshotOf([
        { ...holdings[1]!, wallet: "холодный" },
        {
          ...holdings[1]!,
          address: secondAddress,
          wallet: "торговый",
          amount: 250_000_000n,
          valueUsd: 250,
        },
      ]),
    );

    expect(slice.rows).toHaveLength(1);
    expect(slice.rows[0]!.places.map((place) => [place.address, place.wallet, place.valueUsd])).toEqual([
      [address, "холодный", 1000],
      [secondAddress, "торговый", 250],
    ]);
  });

  it("несёт в раскрытии Актив и количество, а не одну стоимость", () => {
    const slice = bySource(snapshot);
    const ethereum = slice.rows.find((row) => row.sourceId === "ethereum")!;

    expect(ethereum.places.map((place) => [place.symbol, place.amount, place.decimals])).toEqual([
      ["ETH", 1_500_000_000_000_000_000n, 18],
      ["USDC", 1_000_000_000n, 6],
    ]);
  });

  it("оставляет строку биржи без Адреса, а не с пустым", () => {
    const slice = bySource(snapshot);
    const bybit = slice.rows.find((row) => row.sourceId === "bybit")!;

    expect(bybit.places.every((place) => place.address === undefined)).toBe(true);
  });
});

describe("разрез по Активу", () => {
  it("сводит один Актив из нескольких Источников в одну строку по стоимости", () => {
    const slice = byAsset(snapshot);
    const usdc = slice.rows.find((row) => row.symbol === "USDC")!;

    // 1000 в Сети плюс 250 на перп-дексе, хотя знаков у них шесть и восемь.
    expect(usdc.valueUsd).toBe(1250);
    expect(usdc.share).toBe(0.25);
    expect(usdc.stable).toBe(true);
  });

  it("сохраняет раскрытие: где Актив лежит и сколько его там", () => {
    const slice = byAsset(snapshot);
    const usdc = slice.rows.find((row) => row.symbol === "USDC")!;

    // Количества показываются по Источникам: у каждого своё число знаков,
    // и сведение их в одно число было бы вымыслом.
    expect(usdc.places).toEqual([
      {
        sourceId: "ethereum",
        sourceTitle: "Ethereum",
        sourceKind: "onchain",
        address,
        assetKey: ethereumUsdc.key,
        symbol: "USDC",
        amount: 1_000_000_000n,
        decimals: 6,
        priceUsd: 1,
        valueUsd: 1000,
      },
      {
        sourceId: "hyperliquid",
        sourceTitle: "Hyperliquid",
        sourceKind: "perp-dex",
        address,
        assetKey: hyperliquidUsdc.key,
        symbol: "USDC",
        amount: 25_000_000_000n,
        decimals: 8,
        priceUsd: 1,
        valueUsd: 250,
      },
    ]);
  });

  it("не сводит в одну строку Активы, которые владелец развёл в конфигурации", () => {
    const slice = byAsset(snapshot);

    // Нативный и мостовой USDC — разные Активы с разными котировками.
    expect(slice.rows.map((row) => [row.symbol, row.valueUsd])).toEqual([
      ["ETH", 3000],
      ["USDC", 1250],
      ["USDC.e", 500],
      ["USD", 250],
    ]);
  });

  it("оставляет Актив без цены в строке с количеством и помечает её", () => {
    const slice = byAsset({
      ...snapshot,
      holdings: [
        holdings[1]!,
        { ...holdings[3]!, priceUsd: undefined, valueUsd: undefined },
      ],
      totalValueUsd: 1000,
      unpricedAssets: ["USDC"],
    });
    const usdc = slice.rows.find((row) => row.symbol === "USDC")!;

    expect(usdc.hasUnpriced).toBe(true);
    // Стоимость строки занижена ровно на Холдинг без цены, а не выдумана.
    expect(usdc.valueUsd).toBe(1000);
    expect(usdc.places.map((place) => place.amount)).toEqual([1_000_000_000n, 25_000_000_000n]);
  });

  it("складывает доли Активов в единицу", () => {
    const slice = byAsset(snapshot);

    expect(slice.rows.reduce((total, row) => total + row.share, 0)).toBeCloseTo(1, 10);
  });

  it("сводит один Актив с нескольких Адресов в строку, показывая Адреса в раскрытии", () => {
    // У владельца несколько Кошельков в одной Сети: строка Актива должна быть
    // одна, а раскрытие — показывать, на каком Адресе сколько лежит.
    const second = secondAddress;
    const slice = byAsset({
      ...snapshot,
      holdings: [
        { ...holdings[1]!, wallet: "холодный" },
        {
          ...holdings[1]!,
          address: second,
          wallet: "торговый",
          amount: 250_000_000n,
          valueUsd: 250,
        },
      ],
      totalValueUsd: 1250,
    });

    expect(slice.rows).toHaveLength(1);
    const usdc = slice.rows[0]!;
    expect(usdc.valueUsd).toBe(1250);
    // Ярлык Кошелька доехал из Холдинга: разрезу незачем заглядывать
    // в конфигурацию, чтобы подписать Адрес словами владельца.
    expect(usdc.places.map((place) => [place.address, place.wallet, place.amount])).toEqual([
      [address, "холодный", 1_000_000_000n],
      [second, "торговый", 250_000_000n],
    ]);
  });

  it("оставляет место без ярлыка, когда владелец его не дал", () => {
    const slice = byAsset(snapshot);
    const usdc = slice.rows.find((row) => row.symbol === "USDC")!;

    // Ярлык необязателен: без него раскрытие показывает сам Адрес.
    expect(usdc.places.every((place) => place.wallet === undefined)).toBe(true);
  });
});

/** Один EVM-Адрес во всех шести включённых EVM-Сетях: объявлен однократно. */
const sixNetworks: Holding[] = [
  ["ethereum", "Ethereum", 600],
  ["arbitrum", "Arbitrum One", 500],
  ["base", "Base", 400],
  ["bsc", "BNB Chain", 300],
  ["polygon", "Polygon", 200],
  ["optimism", "Optimism", 100],
].map(([sourceId, sourceTitle, valueUsd]) => ({
  sourceId: sourceId as string,
  sourceTitle: sourceTitle as string,
  sourceKind: "onchain",
  address,
  asset: eth,
  amount: 1_000_000_000_000_000_000n,
  priceUsd: valueUsd as number,
  valueUsd: valueUsd as number,
}));

describe("разрез по Адресу", () => {
  it("даёт стоимость каждого Адреса по убыванию", () => {
    const slice = byAddress(
      snapshotOf([
        { ...holdings[1]!, address: secondAddress, valueUsd: 250 },
        holdings[0]!,
        holdings[1]!,
      ]),
    );

    expect(slice.rows.map((row) => [row.address, row.valueUsd])).toEqual([
      // 3000 ETH плюс 1000 USDC на первом Адресе против 250 на втором.
      [address, 4000],
      [secondAddress, 250],
    ]);
    expect(slice.rows.map((row) => row.share)).toEqual([4000 / 4250, 250 / 4250]);
  });

  it("подписывает Адрес ярлыком Кошелька, когда владелец его задал", () => {
    const slice = byAddress(
      snapshotOf([
        { ...holdings[1]!, wallet: "холодный" },
        { ...holdings[1]!, address: secondAddress, wallet: "торговый", valueUsd: 250 },
      ]),
    );

    expect(slice.rows.map((row) => [row.wallet, row.title])).toEqual([
      ["холодный", "холодный"],
      ["торговый", "торговый"],
    ]);
  });

  it("оставляет Адрес без ярлыка и подписывает строку им самим", () => {
    const slice = byAddress(snapshotOf([holdings[1]!]));

    expect(slice.rows[0]!.wallet).toBeUndefined();
    // Сокращать Адрес — дело границы отображения, а не разреза.
    expect(slice.rows[0]!.title).toBe(address);
    expect(slice.rows[0]!.address).toBe(address);
  });

  it("сводит один EVM-Адрес, встреченный в шести Сетях, в одну строку", () => {
    const slice = byAddress(snapshotOf(sixNetworks));

    // Строка про Адрес, а не про пару Адрес—Сеть: шесть Холдингов, одна строка.
    expect(slice.rows).toHaveLength(1);
    expect(slice.rows[0]!.address).toBe(address);
    expect(slice.rows[0]!.valueUsd).toBe(2100);
  });

  it("показывает в раскрытии, в каких Сетях Адрес набрался", () => {
    const slice = byAddress(snapshotOf(sixNetworks));

    expect(slice.rows[0]!.sources.map((source) => [source.title, source.valueUsd])).toEqual([
      ["Ethereum", 600],
      ["Arbitrum One", 500],
      ["Base", 400],
      ["BNB Chain", 300],
      ["Polygon", 200],
      ["Optimism", 100],
    ]);
  });

  it("показывает в раскрытии Активы на Адресе и их стоимости", () => {
    const slice = byAddress(
      snapshotOf([holdings[0]!, holdings[1]!, { ...holdings[3]!, address }]),
    );
    const row = slice.rows[0]!;

    expect(row.assets.map((asset) => [asset.symbol, asset.valueUsd, asset.share])).toEqual([
      ["ETH", 3000, 3000 / 4250],
      // USDC Сети и USDC перп-декса — один Актив по котировке, две записи
      // раскрытия: знаков у них шесть и восемь, количества не складываются.
      ["USDC", 1250, 1250 / 4250],
    ]);
    expect(row.assets[1]!.places.map((place) => [place.sourceTitle, place.amount, place.decimals])).toEqual([
      ["Ethereum", 1_000_000_000n, 6],
      ["Hyperliquid", 25_000_000_000n, 8],
    ]);
  });

  it("даёт Источнику без Адреса свою строку, подписанную им самим", () => {
    const slice = byAddress(snapshot);

    // Ни пустой строки вместо Адреса, ни потерянных денег: сумма строк
    // разреза равна сумме Портфеля. Биржа стоит рядом с Кошельками.
    expect(slice.rows.map((row) => [row.address, row.title, row.sourceKind, row.valueUsd])).toEqual([
      [address, address, undefined, 4750],
      [undefined, "Bybit", "exchange", 250],
    ]);
    expect(slice.rows[1]!.key).toBe("source:bybit");
    expect(slice.rows.reduce((total, row) => total + row.valueUsd, 0)).toBe(
      snapshot.totalValueUsd,
    );
  });

  it("две биржи — две строки, а не одна группа", () => {
    const slice = byAddress(
      snapshotOf([
        holdings[4]!,
        { ...holdings[4]!, sourceId: "okx", sourceTitle: "OKX", valueUsd: 100 },
      ]),
    );

    expect(slice.rows.map((row) => [row.title, row.valueUsd])).toEqual([
      ["Bybit", 250],
      ["OKX", 100],
    ]);
  });

  it("не заводит строк без Адреса, когда таких Холдингов нет", () => {
    const slice = byAddress(snapshotOf([holdings[0]!]));

    expect(slice.rows.map((row) => row.title)).toEqual([address]);
  });

  it("складывает доли Адресов в единицу", () => {
    const slice = byAddress(snapshot);

    expect(slice.rows.reduce((total, row) => total + row.share, 0)).toBeCloseTo(1, 10);
  });

  it("помечает Адрес, часть Активов которого осталась без цены", () => {
    const slice = byAddress(
      snapshotOf([
        holdings[1]!,
        { ...holdings[0]!, priceUsd: undefined, valueUsd: undefined },
      ]),
    );

    expect(slice.rows[0]!.hasUnpriced).toBe(true);
    // Стоимость занижена ровно на Холдинг без цены, а не выдумана.
    expect(slice.rows[0]!.valueUsd).toBe(1000);
  });
});

describe("Полнота разрезов", () => {
  const incomplete: Snapshot = {
    ...snapshot,
    unavailableSources: [{ sourceId: "polygon", title: "Polygon", reason: "узел не ответил" }],
    unpricedAssets: ["HYPE"],
  };

  it("несёт ту же Полноту, что и сам Снимок", () => {
    for (const slice of [
      byStability(incomplete),
      bySourceKind(incomplete),
      bySource(incomplete),
      byAsset(incomplete),
      byAddress(incomplete),
    ]) {
      expect(slice.unavailableSources).toEqual(incomplete.unavailableSources);
      expect(slice.unpricedAssets).toEqual(incomplete.unpricedAssets);
    }
  });

  it("не выдаёт неполный Снимок за полный, даже когда все строки на месте", () => {
    const slice = bySource(incomplete);

    expect(slice.rows).toHaveLength(4);
    expect(slice.unavailableSources.map((source) => source.title)).toEqual(["Polygon"]);
  });

  it("не выдаёт неполный разрез по Адресу за полный", () => {
    // Недоступная Сеть могла держать средства на этих же Адресах: строки
    // на месте, но суммы у них занижены — и Полнота едет вместе с ними.
    const slice = byAddress(incomplete);

    expect(slice.rows.map((row) => row.title)).toEqual([address, "Bybit"]);
    expect(slice.unavailableSources.map((source) => source.title)).toEqual(["Polygon"]);
    expect(slice.unpricedAssets).toEqual(["HYPE"]);
  });
});

/** Снимок из произвольных Холдингов: разрезы — чистые функции над ним. */
function snapshotOf(list: Holding[]): Snapshot {
  return {
    at: new Date("2026-01-01T12:00:00Z"),
    holdings: list,
    totalValueUsd: list.reduce((total, holding) => total + (holding.valueUsd ?? 0), 0),
    unavailableSources: [],
    unpricedAssets: [], venuePricedAssets: [], priceFailures: [],
  };
}

describe("предупреждение об отвязке", () => {
  it("называет Источники, в которых лежит отвязавшийся Актив", () => {
    const depegged: Asset = { ...ethereumUsdc, price: { kind: "coin", id: "usd-coin" } };
    const slice = byStability(
      snapshotOf([
        { ...holdings[1]!, asset: depegged, priceUsd: 0.87, valueUsd: 870 },
        {
          ...holdings[1]!,
          sourceId: "base",
          sourceTitle: "Base",
          asset: depegged,
          priceUsd: 0.87,
          valueUsd: 435,
        },
      ]),
    );

    expect(slice.depegged).toHaveLength(1);
    expect(slice.depegged[0]!.sourceTitles).toEqual(["Ethereum", "Base"]);
    expect(slice.depegged[0]!.valueUsd).toBe(1305);
  });
});

describe("byAsset: тождественность Актива", () => {
  const tetherOnEthereum: Asset = {
    key: "ethereum:0xdac17f958d2ee523a2206206994597c13d831ec7",
    symbol: "USDT",
    decimals: 6,
    stable: true,
    price: { kind: "coin", id: "tether" },
  };

  const bscPeggedUsdt: Asset = {
    key: "binance-smart-chain:0x55d398326f99059ff775485246999027b3197955",
    symbol: "USDT",
    decimals: 18,
    stable: true,
    // Расписка Binance-Peg, а не эмиссия Tether: своя котировка.
    price: { kind: "coin", id: "binance-bridged-usdt-bnb-smart-chain" },
  };

  const baseUsdc: Asset = {
    key: "base:0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
    symbol: "USDC",
    decimals: 6,
    stable: true,
    price: { kind: "coin", id: "usd-coin" },
  };

  function holding(asset: Asset, sourceId: string, amount: bigint, valueUsd: number): Holding {
    return {
      sourceId,
      sourceTitle: sourceId,
      sourceKind: "onchain",
      address,
      asset,
      amount,
      priceUsd: valueUsd / 1000,
      valueUsd,
    };
  }

  it("сводит один Актив из разных Сетей в одну строку", () => {
    const rows = byAsset(
      snapshotOf([
        holding(ethereumUsdc, "ethereum", 1_000_000_000n, 1000),
        holding(baseUsdc, "base", 400_000_000n, 400),
      ]),
    ).rows;

    expect(rows).toHaveLength(1);
    expect(rows[0]!.symbol).toBe("USDC");
    expect(rows[0]!.valueUsd).toBe(1400);
    expect(rows[0]!.places.map((place) => place.sourceId)).toEqual(["ethereum", "base"]);
  });

  it("не сводит Активы с разной котировкой, даже когда symbol у них один", () => {
    // Обе строки называются USDT, но на BSC это расписка Binance-Peg
    // с собственной котировкой, а не эмиссия Tether. Схлопнуть их значило бы
    // скрыть отвязку одной из них за суммой другой.
    const rows = byAsset(
      snapshotOf([
        holding(tetherOnEthereum, "ethereum", 1_000_000n, 1000),
        holding(bscPeggedUsdt, "bsc", 1_000_000_000_000_000_000_000n, 600),
      ]),
    ).rows;

    expect(rows).toHaveLength(2);
    expect(rows.map((row) => row.valueUsd)).toEqual([1000, 600]);
  });

  it("не сводит Активы, у которых совпала лишь цена", () => {
    // Обеспечение перп-счёта выражено в долларах, а остаток на Lighter —
    // в USDC, и котировку Lighter отдаёт числом. Обе цены равны единице,
    // но это РАЗНЫЕ Активы: сведённая строка называлась бы символом того,
    // кто прочитался последним, и утверждала бы 233 USDC там, где 200 из них
    // — вовсе не USDC.
    const lighterUsdc: Asset = {
      key: "lighter:USDC",
      symbol: "USDC",
      decimals: 6,
      stable: true,
      price: { kind: "fixed", priceUsd: 1 },
    };

    const rows = byAsset(
      snapshotOf([
        holding(usd, "hyperliquid", 20_000n, 200),
        holding(lighterUsdc, "lighter", 33_000_000n, 33),
      ]),
    ).rows;

    expect(rows.map((row) => row.symbol)).toEqual(["USD", "USDC"]);
    expect(rows.map((row) => row.valueUsd)).toEqual([200, 33]);
  });

  it("не сводит нативный и мостовой USDC, которые владелец развёл в конфигурации", () => {
    const rows = byAsset(
      snapshotOf([
        holding(ethereumUsdc, "ethereum", 1_000_000_000n, 1000),
        holding(bridgedUsdc, "arbitrum", 500_000_000n, 500),
      ]),
    ).rows;

    expect(rows.map((row) => row.symbol)).toEqual(["USDC", "USDC.e"]);
  });
});

describe("byAsset: формы Базового актива", () => {
  /** Нативная монета Solana: девять знаков. */
  const sol: Asset = {
    key: "coin:solana",
    symbol: "SOL",
    decimals: 9,
    stable: false,
    base: "SOL",
    price: { kind: "coin", id: "solana" },
  };

  /** Обёртка: один WSOL — это один SOL, но котировка у неё СВОЯ. */
  const wsol: Asset = {
    key: "solana:So11111111111111111111111111111111111111112",
    symbol: "WSOL",
    decimals: 9,
    stable: false,
    base: "SOL",
    price: { kind: "coin", id: "wrapped-solana" },
  };

  /** Мостовой эфир на Polygon: тоже расписка на один ETH, со своей котировкой. */
  const polygonWeth: Asset = {
    key: "polygon-pos:0x7ceb23fd6bc0add59e62ac25578270cff1b9f619",
    symbol: "WETH",
    decimals: 18,
    stable: false,
    base: "ETH",
    price: { kind: "coin", id: "polygon-pos-bridged-weth-polygon-pos" },
  };

  /** sUSDe Базового актива НЕ имеет: один sUSDe — это 1,25 USDe. */
  const susde: Asset = {
    key: "ethereum:0x9d39a5de30e57443bff2a8307a4256c8797a3497",
    symbol: "sUSDe",
    decimals: 18,
    stable: true,
    pegged: false,
    price: { kind: "coin", id: "ethena-staked-usde" },
  };

  const usde: Asset = {
    key: "ethereum:0x5d3a1ff2b6bab83b63cd9ad0787074081a52ef34",
    symbol: "USDe",
    decimals: 18,
    stable: true,
    base: "USDe",
    price: { kind: "coin", id: "ethena-usde" },
  };

  function holding(asset: Asset, sourceId: string, amount: bigint, valueUsd: number): Holding {
    return {
      sourceId,
      sourceTitle: sourceId,
      sourceKind: "onchain",
      address,
      asset,
      amount,
      priceUsd: 1,
      valueUsd,
    };
  }

  it("сводит обёртку с её монетой в одну строку", () => {
    const rows = byAsset(
      snapshotOf([
        holding(sol, "solana", 11_899_602_000n, 1270),
        holding(wsol, "solana", 7_659_957_000n, 818),
      ]),
    ).rows;

    expect(rows).toHaveLength(1);
    expect(rows[0]!.symbol).toBe("SOL");
    expect(rows[0]!.valueUsd).toBe(2088);
  });

  it("оставляет каждой форме её собственную котировку", () => {
    // Просадка мостовой эмиссии обязана быть видна: сложена стоимость,
    // а котировки не смешиваются.
    const rows = byAsset(
      snapshotOf([
        holding(sol, "solana", 1_000_000_000n, 200),
        holding(wsol, "solana", 1_000_000_000n, 150),
      ]),
    ).rows;

    expect(rows[0]!.forms.map((form) => [form.symbol, form.valueUsd])).toEqual([
      ["SOL", 200],
      ["WSOL", 150],
    ]);
  });

  it("складывает количество форм: одна единица формы равна одной единице Базового актива", () => {
    const rows = byAsset(
      snapshotOf([
        holding(sol, "solana", 11_899_602_000n, 1270),
        holding(wsol, "solana", 7_659_957_000n, 818),
      ]),
    ).rows;

    // Разные знаки у форм тут совпали, а суммировать нужно уметь и разные:
    // складываются места, каждое со своим decimals.
    expect(rows[0]!.places.map((place) => [place.symbol, place.amount])).toEqual([
      ["SOL", 11_899_602_000n],
      ["WSOL", 7_659_957_000n],
    ]);
  });

  it("сводит мостовую расписку с монетой, которой она обеспечена", () => {
    const rows = byAsset(
      snapshotOf([
        holding(eth, "ethereum", 1_000_000_000_000_000_000n, 2500),
        holding(polygonWeth, "polygon", 1_000_000_000_000_000_000n, 2490),
      ]),
    ).rows;

    expect(rows).toHaveLength(1);
    expect(rows[0]!.symbol).toBe("ETH");
    expect(rows[0]!.forms.map((form) => form.symbol)).toEqual(["ETH", "WETH"]);
  });

  it("не сводит Актив, отношение которого к Базовому не один к одному", () => {
    // Один sUSDe — это 1,25 USDe. Сложенное количество было бы выдумкой,
    // поэтому Базового актива у sUSDe нет вовсе.
    const rows = byAsset(
      snapshotOf([
        holding(usde, "ethereum", 1_000_000_000_000_000_000n, 1000),
        holding(susde, "ethereum", 1_000_000_000_000_000_000n, 1250),
      ]),
    ).rows;

    expect(rows.map((row) => row.symbol)).toEqual(["sUSDe", "USDe"]);
  });

  it("оставляет одну форму без лишнего уровня: Актив без обёрток — сам себе строка", () => {
    const rows = byAsset(snapshotOf([holding(sol, "solana", 1_000_000_000n, 200)])).rows;

    expect(rows[0]!.forms).toHaveLength(1);
    expect(rows[0]!.forms[0]!.symbol).toBe("SOL");
  });
});

describe("долларовый Актив без привязки к доллару", () => {
  /** sUSDe: законно дороже доллара — это накопленная доходность, а не отвязка. */
  const susde: Asset = {
    key: "ethereum:0x9d39a5de30e57443bff2a8307a4256c8797a3497",
    symbol: "sUSDe",
    decimals: 18,
    stable: true,
    pegged: false,
    price: { kind: "coin", id: "ethena-staked-usde" },
  };

  const holding = (asset: Asset, priceUsd: number, valueUsd: number): Holding => ({
    sourceId: "ethereum",
    sourceTitle: "Ethereum",
    sourceKind: "onchain",
    asset,
    amount: 1_000_000_000_000_000_000n,
    priceUsd,
    valueUsd,
  });

  const snapshotOf = (holdings: Holding[]): Snapshot => ({
    at: new Date("2026-08-30T10:00:00Z"),
    holdings,
    totalValueUsd: holdings.reduce((sum, one) => sum + (one.valueUsd ?? 0), 0),
    unavailableSources: [],
    unpricedAssets: [], venuePricedAssets: [], priceFailures: [],
  });

  it("входит в стабильную долю целиком", () => {
    const slice = byStability(snapshotOf([holding(susde, 1.25, 1.25)]));
    expect(slice.rows.find((row) => row.group === "stable")?.valueUsd).toBe(1.25);
  });

  it("не поднимает тревогу об отвязке, как бы далеко от доллара ни стоил", () => {
    // Тревога, которая звучит всегда, не значит ничего.
    expect(byStability(snapshotOf([holding(susde, 1.25, 1.25)])).depegged).toEqual([]);
  });

  it("не отменяет проверку для настоящего стабильного Актива рядом", () => {
    const usdc: Asset = {
      key: "ethereum:0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48",
      symbol: "USDC",
      decimals: 6,
      stable: true,
      price: { kind: "coin", id: "usd-coin" },
    };
    const slice = byStability(snapshotOf([holding(susde, 1.25, 1.25), holding(usdc, 0.87, 0.87)]));
    expect(slice.depegged.map((depeg) => depeg.symbol)).toEqual(["USDC"]);
  });
});
