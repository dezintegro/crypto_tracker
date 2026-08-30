import { describe, expect, it } from "vitest";
import { byAsset, bySource, bySourceKind, byStability } from "./slices";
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
  unpricedAssets: [],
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
});

/** Снимок из произвольных Холдингов: разрезы — чистые функции над ним. */
function snapshotOf(list: Holding[]): Snapshot {
  return {
    at: new Date("2026-01-01T12:00:00Z"),
    holdings: list,
    totalValueUsd: list.reduce((total, holding) => total + (holding.valueUsd ?? 0), 0),
    unavailableSources: [],
    unpricedAssets: [],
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
