import { describe, expect, it } from "vitest";
import { toDecimalNumber } from "./decimal";
import {
  DEFAULT_BASELINE_HORIZON_MS,
  chooseBaseline,
  diffSnapshots,
  type Comparison,
  type SnapshotDiff,
} from "./diff";
import type { Asset, Holding, Snapshot } from "./types";

/**
 * Дифф — чистая функция над двумя готовыми Снимками. На вход идут литералы,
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

/** Тот же symbol и та же котировка, но ДРУГОЙ Актив: восемь знаков и свой Источник. */
const hyperliquidUsdc: Asset = {
  key: "hyperliquid:USDC",
  symbol: "USDC",
  decimals: 8,
  stable: true,
  price: { kind: "coin", id: "usd-coin" },
};

/** Монета, которой в справочнике не было: цена появится только во втором Снимке. */
const pepe: Asset = {
  key: "ethereum:0x6982508145454ce325ddbe47a25d4ec3d2311933",
  symbol: "PEPE",
  decimals: 18,
  stable: false,
  price: { kind: "coin", id: "pepe" },
};

const address = "0x1111111111111111111111111111111111111111";

function holdingOf(
  asset: Asset,
  amount: bigint,
  priceUsd: number | undefined,
  extra: Partial<Holding> = {},
): Holding {
  // Стоимость считается ровно так же, как её считает сборка Снимка.
  const decimalAmount = toDecimalNumber(amount, asset.decimals);
  return {
    sourceId: "ethereum",
    sourceTitle: "Ethereum",
    sourceKind: "onchain",
    address,
    wallet: "холодный",
    asset,
    amount,
    priceUsd,
    valueUsd: priceUsd === undefined ? undefined : decimalAmount * priceUsd,
    ...extra,
  };
}

function snapshotOf(at: string, holdings: Holding[]): Snapshot {
  return {
    at: new Date(at),
    holdings,
    totalValueUsd: holdings.reduce((total, holding) => total + (holding.valueUsd ?? 0), 0),
    unavailableSources: [],
    unpricedAssets: [
      ...new Set(holdings.filter((h) => h.valueUsd === undefined).map((h) => h.asset.symbol)),
    ],
    venuePricedAssets: [],
    priceFailures: [],
  };
}

/** Дифф с Базой; разбор случая тут же и показывает, что типом их не спутать. */
function comparison(diff: SnapshotDiff): Comparison {
  if (diff.kind !== "diff") {
    throw new Error("Ожидался Дифф от Базы, а получено «сравнить не с чем»");
  }
  return diff;
}

const YESTERDAY = "2024-05-01T12:00:00.000Z";
const TODAY = "2024-05-02T12:00:00.000Z";

describe("diffSnapshots", () => {
  it("показывает изменение стоимости и количества по Активу", () => {
    const baseline = snapshotOf(YESTERDAY, [holdingOf(eth, 1_500_000_000_000_000_000n, 2000)]);
    const snapshot = snapshotOf(TODAY, [holdingOf(eth, 2_000_000_000_000_000_000n, 2200)]);

    const diff = comparison(diffSnapshots(snapshot, baseline));

    expect(diff.total.changeUsd).toBeCloseTo(1400, 6);
    expect(diff.assets).toHaveLength(1);
    const [row] = diff.assets;
    expect(row?.assetKey).toBe("coin:ethereum");
    expect(row?.amount.change).toBe(500_000_000_000_000_000n);
    expect(row?.baselinePriceUsd).toBe(2000);
    expect(row?.snapshotPriceUsd).toBe(2200);
    expect(row?.changeUsd).toBeCloseTo(1400, 6);
  });

  it("делит изменение на количество, цену и неделимый остаток", () => {
    const baseline = snapshotOf(YESTERDAY, [holdingOf(eth, 1_500_000_000_000_000_000n, 2000)]);
    const snapshot = snapshotOf(TODAY, [holdingOf(eth, 2_000_000_000_000_000_000n, 2200)]);

    const { total } = comparison(diffSnapshots(snapshot, baseline));

    // Прибавилось пол-эфира по старой цене — тысяча.
    expect(total.byQuantityUsd).toBeCloseTo(1000, 6);
    // Полтора эфира, которые уже лежали, подорожали на две сотни — триста.
    expect(total.byPriceUsd).toBeCloseTo(300, 6);
    // Пол-эфира, купленные и тут же подорожавшие: чьи это деньги — не решить.
    expect(total.byBothUsd).toBeCloseTo(100, 6);
    expect(total.byQuantityUsd + total.byPriceUsd + total.byBothUsd).toBeCloseTo(
      total.changeUsd,
      6,
    );
  });

  it("считает изменение поактивно: итог равен сумме строк", () => {
    const baseline = snapshotOf(YESTERDAY, [
      holdingOf(eth, 1_000_000_000_000_000_000n, 2000),
      holdingOf(ethereumUsdc, 5_000_000_000n, 1),
    ]);
    const snapshot = snapshotOf(TODAY, [
      holdingOf(eth, 1_000_000_000_000_000_000n, 1800),
      holdingOf(ethereumUsdc, 7_000_000_000n, 1),
    ]);

    const diff = comparison(diffSnapshots(snapshot, baseline));
    const sum = diff.assets.reduce((total, row) => total + row.changeUsd, 0);

    expect(sum).toBeCloseTo(diff.total.changeUsd, 6);
    // Эфир подешевел на двести, стабильных прибавилось на две тысячи.
    expect(diff.total.changeUsd).toBeCloseTo(1800, 6);
    expect(diff.total.byPriceUsd).toBeCloseTo(-200, 6);
    expect(diff.total.byQuantityUsd).toBeCloseTo(2000, 6);
  });

  it("Актив, впервые получивший цену, идёт отдельной категорией, а не приростом", () => {
    const amount = 1_000_000_000_000_000_000_000n;
    const baseline = snapshotOf(YESTERDAY, [
      holdingOf(eth, 1_000_000_000_000_000_000n, 2000),
      holdingOf(pepe, amount, undefined),
    ]);
    const snapshot = snapshotOf(TODAY, [
      holdingOf(eth, 1_000_000_000_000_000_000n, 2000),
      holdingOf(pepe, amount, 0.5),
    ]);

    const diff = comparison(diffSnapshots(snapshot, baseline));

    expect(diff.total.changeUsd).toBeCloseTo(0, 6);
    expect(diff.total.enteredMeasurementUsd).toBeCloseTo(500, 6);
    expect(diff.enteredMeasurement).toHaveLength(1);
    const [entry] = diff.enteredMeasurement;
    expect(entry?.symbol).toBe("PEPE");
    expect(entry?.reason).toBe("unpriced");
    // Монета лежала на Адресе и до того, как её вписали в справочник.
    expect(entry?.amount.change).toBe(0n);
    expect(diff.assets.map((row) => row.assetKey)).not.toContain(pepe.key);
  });

  it("Актив, потерявший цену, уходит из измерения, а не показывается убытком", () => {
    const amount = 1_000_000_000_000_000_000_000n;
    const baseline = snapshotOf(YESTERDAY, [
      holdingOf(eth, 1_000_000_000_000_000_000n, 2000),
      holdingOf(pepe, amount, 0.5),
    ]);
    const snapshot = snapshotOf(TODAY, [
      holdingOf(eth, 1_000_000_000_000_000_000n, 2000),
      holdingOf(pepe, amount, undefined),
    ]);

    const diff = comparison(diffSnapshots(snapshot, baseline));

    expect(diff.total.changeUsd).toBeCloseTo(0, 6);
    expect(diff.total.leftMeasurementUsd).toBeCloseTo(500, 6);
    expect(diff.leftMeasurement[0]?.reason).toBe("unpriced");
    expect(diff.enteredMeasurement).toHaveLength(0);
  });

  it("Актив, которого в Базе не читали вовсе, помечается как непрочитанный, а не как подорожавший", () => {
    const baseline = snapshotOf(YESTERDAY, [holdingOf(eth, 1_000_000_000_000_000_000n, 2000)]);
    const snapshot = snapshotOf(TODAY, [
      holdingOf(eth, 1_000_000_000_000_000_000n, 2000),
      holdingOf(ethereumUsdc, 3_000_000_000n, 1),
    ]);

    const diff = comparison(diffSnapshots(snapshot, baseline));

    expect(diff.total.changeUsd).toBeCloseTo(0, 6);
    expect(diff.total.enteredMeasurementUsd).toBeCloseTo(3000, 6);
    expect(diff.enteredMeasurement[0]?.reason).toBe("absent");
    expect(diff.enteredMeasurement[0]?.amount.baseline).toBe(0n);
  });

  it("исчезнувший Актив уходит из измерения, а не проваливается в убыток", () => {
    const baseline = snapshotOf(YESTERDAY, [
      holdingOf(eth, 1_000_000_000_000_000_000n, 2000),
      holdingOf(ethereumUsdc, 3_000_000_000n, 1),
    ]);
    const snapshot = snapshotOf(TODAY, [holdingOf(eth, 1_000_000_000_000_000_000n, 2000)]);

    const diff = comparison(diffSnapshots(snapshot, baseline));

    expect(diff.total.changeUsd).toBeCloseTo(0, 6);
    expect(diff.total.leftMeasurementUsd).toBeCloseTo(3000, 6);
    expect(diff.leftMeasurement[0]?.reason).toBe("absent");
    expect(diff.leftMeasurement[0]?.amount.snapshot).toBe(0n);
  });

  it("разница итогов сходится с изменением денег и обеими категориями измерения", () => {
    const baseline = snapshotOf(YESTERDAY, [
      holdingOf(eth, 1_000_000_000_000_000_000n, 2000),
      holdingOf(pepe, 1_000_000_000_000_000_000_000n, undefined),
      holdingOf(hyperliquidUsdc, 400_000_000_00n, 1),
    ]);
    const snapshot = snapshotOf(TODAY, [
      holdingOf(eth, 1_200_000_000_000_000_000n, 2100),
      holdingOf(pepe, 1_000_000_000_000_000_000_000n, 0.5),
    ]);

    const { total } = comparison(diffSnapshots(snapshot, baseline));

    expect(total.baselineValueUsd).toBeCloseTo(baseline.totalValueUsd, 6);
    expect(total.snapshotValueUsd).toBeCloseTo(snapshot.totalValueUsd, 6);
    expect(total.snapshotValueUsd - total.baselineValueUsd).toBeCloseTo(
      total.changeUsd + total.enteredMeasurementUsd - total.leftMeasurementUsd,
      6,
    );
  });

  it("не сводит в одну строку Активы с одинаковым символом и разными ключами", () => {
    const baseline = snapshotOf(YESTERDAY, [
      holdingOf(ethereumUsdc, 1_000_000_000n, 1),
      holdingOf(hyperliquidUsdc, 100_000_000_000n, 1, {
        sourceId: "hyperliquid",
        sourceTitle: "Hyperliquid",
        sourceKind: "perp-dex",
      }),
    ]);
    const snapshot = snapshotOf(TODAY, [
      holdingOf(ethereumUsdc, 400_000_000n, 1),
      holdingOf(hyperliquidUsdc, 160_000_000_000n, 1, {
        sourceId: "hyperliquid",
        sourceTitle: "Hyperliquid",
        sourceKind: "perp-dex",
      }),
    ]);

    const diff = comparison(diffSnapshots(snapshot, baseline));
    const rows = new Map(diff.assets.map((row) => [row.assetKey, row]));

    expect(diff.assets).toHaveLength(2);
    // Шестьсот долларов уехали из Сети на перп-декс: сумма не изменилась,
    // но слипшаяся строка показала бы ноль вместо двух движений.
    expect(rows.get(ethereumUsdc.key)?.changeUsd).toBeCloseTo(-600, 6);
    expect(rows.get(hyperliquidUsdc.key)?.changeUsd).toBeCloseTo(600, 6);
    expect(diff.total.changeUsd).toBeCloseTo(0, 6);
  });

  it("сравнивает количества точно, целыми числами минимальных единиц", () => {
    const before = 12_345_678_901_234_567_890n;
    const baseline = snapshotOf(YESTERDAY, [holdingOf(eth, before, 2000)]);
    const snapshot = snapshotOf(TODAY, [holdingOf(eth, before + 1n, 2000)]);

    const diff = comparison(diffSnapshots(snapshot, baseline));

    // Через число с плавающей точкой эта разница была бы нулём.
    expect(diff.assets[0]?.amount.change).toBe(1n);
    expect(diff.assets[0]?.amount.baseline).toBe(before);
    expect(diff.assets[0]?.amount.snapshot).toBe(before + 1n);
  });

  it("сводит количества к общему масштабу, если у Актива изменилось число знаков", () => {
    // Монета биржи вне справочника живёт с рабочими восемнадцатью знаками,
    // а после вписывания получает настоящие шесть. Ключ при этом тот же.
    const rough: Asset = { ...pepe, decimals: 18 };
    const exact: Asset = { ...pepe, decimals: 6 };
    const baseline = snapshotOf(YESTERDAY, [holdingOf(rough, 5_000_000_000_000_000_000n, 2)]);
    const snapshot = snapshotOf(TODAY, [holdingOf(exact, 7_000_000n, 2)]);

    const diff = comparison(diffSnapshots(snapshot, baseline));

    expect(diff.assets[0]?.amount.decimals).toBe(18);
    expect(diff.assets[0]?.amount.change).toBe(2_000_000_000_000_000_000n);
    expect(diff.assets[0]?.byQuantityUsd).toBeCloseTo(4, 6);
  });

  it("Актив без цены с обеих сторон показывает изменение количества и нулевые деньги", () => {
    // Ни в Базе, ни в Снимке цены нет: монеты стало вдвое больше, но сказать,
    // сколько это денег, не из чего. Молчать об этом не за чем — строка есть,
    // просто денежные поля в ней нулевые.
    const baseline = snapshotOf(YESTERDAY, [holdingOf(pepe, 1_000_000_000_000_000_000n, undefined)]);
    const snapshot = snapshotOf(TODAY, [holdingOf(pepe, 2_000_000_000_000_000_000n, undefined)]);

    const diff = comparison(diffSnapshots(snapshot, baseline));

    expect(diff.enteredMeasurement).toHaveLength(0);
    expect(diff.leftMeasurement).toHaveLength(0);
    expect(diff.assets).toHaveLength(1);
    expect(diff.assets[0]?.amount.change).toBe(1_000_000_000_000_000_000n);
    expect(diff.assets[0]?.snapshotPriceUsd).toBeUndefined();
    expect(diff.assets[0]?.changeUsd).toBe(0);
    expect(diff.total.changeUsd).toBe(0);
    expect(diff.total.enteredMeasurementUsd).toBe(0);
  });

  it("несёт момент Базы и срок, за который посчитан", () => {
    const baseline = snapshotOf(YESTERDAY, [holdingOf(eth, 1_000_000_000_000_000_000n, 2000)]);
    const snapshot = snapshotOf(TODAY, [holdingOf(eth, 1_000_000_000_000_000_000n, 2100)]);

    const diff = comparison(diffSnapshots(snapshot, baseline));

    expect(diff.baselineAt).toEqual(new Date(YESTERDAY));
    expect(diff.at).toEqual(new Date(TODAY));
    expect(diff.spanMs).toBe(24 * 60 * 60 * 1000);
  });

  it("без Базы отвечает «сравнить не с чем», а не нулями", () => {
    const snapshot = snapshotOf(TODAY, [holdingOf(eth, 1_000_000_000_000_000_000n, 2000)]);

    const diff = diffSnapshots(snapshot, undefined);

    expect(diff.kind).toBe("no-baseline");
    expect(diff.at).toEqual(new Date(TODAY));
    // Нулевого изменения в этом ответе нет вовсе: перепутать его
    // с «не изменилось» не даст тип.
    expect("total" in diff).toBe(false);
  });

  it("показывает изменение по каждому Источнику", () => {
    const bybit = {
      sourceId: "bybit",
      sourceTitle: "Bybit",
      sourceKind: "exchange",
      address: undefined,
      wallet: undefined,
    } as const;
    const baseline = snapshotOf(YESTERDAY, [
      holdingOf(eth, 1_000_000_000_000_000_000n, 2000),
      holdingOf(ethereumUsdc, 1_000_000_000n, 1, bybit),
    ]);
    const snapshot = snapshotOf(TODAY, [
      holdingOf(eth, 1_000_000_000_000_000_000n, 2200),
      holdingOf(ethereumUsdc, 500_000_000n, 1, bybit),
    ]);

    const diff = comparison(diffSnapshots(snapshot, baseline));
    const rows = new Map(diff.sources.map((row) => [row.sourceId, row]));

    expect(rows.get("ethereum")?.changeUsd).toBeCloseTo(200, 6);
    expect(rows.get("ethereum")?.byPriceUsd).toBeCloseTo(200, 6);
    expect(rows.get("bybit")?.changeUsd).toBeCloseTo(-500, 6);
    expect(rows.get("bybit")?.byQuantityUsd).toBeCloseTo(-500, 6);
    expect(rows.get("bybit")?.title).toBe("Bybit");
    expect(rows.get("bybit")?.kind).toBe("exchange");
  });

  it("показывает изменение по Адресам и по стабильности", () => {
    const second = { address: "0x2222222222222222222222222222222222222222", wallet: "торговый" };
    const baseline = snapshotOf(YESTERDAY, [
      holdingOf(eth, 1_000_000_000_000_000_000n, 2000),
      holdingOf(ethereumUsdc, 1_000_000_000n, 1, second),
    ]);
    const snapshot = snapshotOf(TODAY, [
      holdingOf(eth, 1_000_000_000_000_000_000n, 2500),
      holdingOf(ethereumUsdc, 1_200_000_000n, 1, second),
    ]);

    const diff = comparison(diffSnapshots(snapshot, baseline));
    const addresses = new Map(diff.addresses.map((row) => [row.key, row]));
    const stability = new Map(diff.stability.map((row) => [row.group, row]));

    expect(addresses.get(address)?.changeUsd).toBeCloseTo(500, 6);
    expect(addresses.get(address)?.title).toBe("холодный");
    expect(addresses.get(second.address)?.changeUsd).toBeCloseTo(200, 6);
    expect(stability.get("volatile")?.changeUsd).toBeCloseTo(500, 6);
    expect(stability.get("stable")?.changeUsd).toBeCloseTo(200, 6);
  });

  it("несёт Полноту обеих сторон: не ответивший Источник даёт просадку, которой не было", () => {
    const baseline = snapshotOf(YESTERDAY, [holdingOf(eth, 1_000_000_000_000_000_000n, 2000)]);
    const snapshot: Snapshot = {
      ...snapshotOf(TODAY, [holdingOf(eth, 1_000_000_000_000_000_000n, 2000)]),
      unavailableSources: [{ sourceId: "ton", title: "TON", reason: "таймаут" }],
    };

    const diff = comparison(diffSnapshots(snapshot, baseline));

    expect(diff.completeness.snapshot.unavailableSources).toHaveLength(1);
    expect(diff.completeness.baseline.unavailableSources).toHaveLength(0);
  });
});

describe("chooseBaseline", () => {
  const at = new Date(TODAY);
  const older = { at: new Date("2024-04-28T12:00:00.000Z") };
  const yesterday = { at: new Date("2024-05-01T09:00:00.000Z") };
  const anHourAgo = { at: new Date("2024-05-02T11:00:00.000Z") };

  it("берёт последний Снимок старше суток, а не предыдущий", () => {
    expect(chooseBaseline([older, yesterday, anHourAgo], { at })).toBe(yesterday);
  });

  it("из нескольких подходящих берёт самый свежий, в каком бы порядке они ни пришли", () => {
    expect(chooseBaseline([yesterday, anHourAgo, older], { at })).toBe(yesterday);
    expect(chooseBaseline([anHourAgo, older, yesterday], { at })).toBe(yesterday);
  });

  it("если все Снимки моложе горизонта, Базы нет", () => {
    expect(chooseBaseline([anHourAgo], { at })).toBeUndefined();
  });

  it("на пустой истории Базы нет", () => {
    expect(chooseBaseline([], { at })).toBeUndefined();
  });

  it("Снимок ровно на горизонте подходит: он не моложе суток", () => {
    const exactly = { at: new Date(at.getTime() - DEFAULT_BASELINE_HORIZON_MS) };
    expect(chooseBaseline([exactly], { at })).toBe(exactly);
  });

  it("горизонт задаётся параметром", () => {
    expect(chooseBaseline([older, yesterday, anHourAgo], { at, horizonMs: 30 * 60 * 1000 })).toBe(
      anHourAgo,
    );
  });

  it("горизонт отсчитывается от момента Снимка, а не от «сейчас»", () => {
    // Для Снимка следующей недели суток старше — оба, берётся свежий.
    expect(chooseBaseline([older, yesterday], { at: new Date("2024-05-08T12:00:00.000Z") })).toBe(
      yesterday,
    );
    // А для Снимка тридцатого апреля майский ещё не наступил: База — апрельский.
    expect(chooseBaseline([older, yesterday], { at: new Date("2024-04-30T00:00:00.000Z") })).toBe(
      older,
    );
  });

  it("выбранная База и есть та, от которой считается Дифф", () => {
    const history = [
      snapshotOf("2024-04-28T12:00:00.000Z", [holdingOf(eth, 1_000_000_000_000_000_000n, 1000)]),
      snapshotOf(YESTERDAY, [holdingOf(eth, 1_000_000_000_000_000_000n, 2000)]),
    ];
    const snapshot = snapshotOf(TODAY, [holdingOf(eth, 1_000_000_000_000_000_000n, 2200)]);

    const diff = comparison(
      diffSnapshots(snapshot, chooseBaseline(history, { at: snapshot.at })),
    );

    expect(diff.baselineAt).toEqual(new Date(YESTERDAY));
    expect(diff.total.changeUsd).toBeCloseTo(200, 6);
  });
});
