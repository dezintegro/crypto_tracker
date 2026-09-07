import { describe, expect, it } from "vitest";
import { diffSnapshots } from "./diff";
import { byAsset, byStability } from "./slices";
import {
  WireParseError,
  fromWireDiff,
  fromWireSnapshot,
  toWireDiff,
  toWireSnapshot,
} from "./snapshotWire";
import type { Asset, Holding, Snapshot } from "./types";

/**
 * Круговой проход: домен → провода → JSON → домен. JSON здесь не для красоты —
 * именно он ловит `bigint`, просочившийся на провода, и он же превращает
 * ответ в то, что на самом деле приезжает клиенту: голый `unknown`.
 */
function roundTrip(snapshot: Snapshot): Snapshot {
  return fromWireSnapshot(JSON.parse(JSON.stringify(toWireSnapshot(snapshot))));
}

/** Актив из справочника: у него есть и котировка, и Базовый актив. */
const eth: Asset = {
  key: "coin:ethereum",
  symbol: "ETH",
  decimals: 18,
  stable: false,
  base: "ETH",
  price: { kind: "coin", id: "ethereum" },
};

/**
 * Монета биржи вне справочника: цену ей дала сама площадка, Базового актива
 * у неё нет. Таких на живом счёте большинство.
 */
const venueCoin: Asset = {
  key: "bybit:XYZ",
  symbol: "XYZ",
  decimals: 8,
  stable: false,
  price: { kind: "fixed", priceUsd: 2, venue: "Bybit" },
};

/**
 * Стабильная монета биржи, которой справочные таблицы НЕ ЗНАЮТ: долларовым
 * FDUSD объявил владелец — `stableSymbols` переопределяется личной
 * конфигурацией (см. withReference), — а не строка справочника.
 *
 * Фикстура выбрана именно такой намеренно. Возьми мы здесь USDT биржи,
 * тест прошёл бы и с пустыми проводами: USDT в справочных таблицах есть,
 * и стабильность ему поставил бы разбор по символу — то есть тест сторожил бы
 * не тот стык.
 */
const venueStable: Asset = {
  key: "bybit:FDUSD",
  symbol: "FDUSD",
  decimals: 18,
  stable: true,
  price: { kind: "fixed", priceUsd: 1, venue: "Bybit" },
};

/**
 * Форма Базового актива вне справочника: обёрнутый биткойн биржи. Один WBTC —
 * это один BTC, и в разрезе по Активу он обязан встать в строку BTC.
 *
 * Символа WBTC нет ни в одной справочной таблице — потому фикстура и годится:
 * Базовый актив у неё может приехать ТОЛЬКО с проводов.
 */
const venueWrapped: Asset = {
  key: "bybit:WBTC",
  symbol: "WBTC",
  decimals: 18,
  stable: false,
  base: "BTC",
  price: { kind: "fixed", priceUsd: 90000, venue: "Bybit" },
};

/** Стабильный Актив без привязки: sUSDe законно дороже доллара (см. Asset.pegged). */
const unpegged: Asset = {
  key: "ethereum:0x9d39a5de30e57443bff2a8307a4256c8797a3497",
  symbol: "sUSDe",
  decimals: 18,
  stable: true,
  pegged: false,
  price: { kind: "contract", platform: "ethereum", contract: "0x9D39A5DE30E57443BfF2A8307A4256c8797A3497" },
};

function holdingOf(asset: Asset, amount: bigint, extra: Partial<Holding> = {}): Holding {
  return {
    sourceId: "ethereum",
    sourceTitle: "Ethereum",
    sourceKind: "onchain",
    address: "0x1111111111111111111111111111111111111111",
    wallet: "холодный",
    asset,
    amount,
    priceUsd: 2000,
    valueUsd: 42,
    ...extra,
  };
}

function snapshotOf(holdings: Holding[], extra: Partial<Snapshot> = {}): Snapshot {
  return {
    at: new Date("2026-03-01T12:00:00.000Z"),
    holdings,
    totalValueUsd: 42,
    unavailableSources: [],
    unpricedAssets: [],
    venuePricedAssets: [],
    priceFailures: [],
    ...extra,
  };
}

describe("Снимок по проводам", () => {
  it("восемнадцать значащих знаков возвращаются той же минимальной единицей", () => {
    // Столько знаков в число с плавающей точкой не помещается: любое
    // приведение к Number по пути потеряет младшие разряды.
    const amount = 1234567890123456789n;
    const parsed = roundTrip(snapshotOf([holdingOf(eth, amount)]));

    expect(parsed.holdings[0]?.amount).toBe(amount);
  });

  it("пыль ниже миллионной доли не теряется", () => {
    // 0,0000001 ETH — ниже той доли, на которой обрывается запись «шести
    // знаков», и ровно та величина, что оседает на счетах.
    const dust = 100000000000n;
    const parsed = roundTrip(snapshotOf([holdingOf(eth, dust)]));

    expect(parsed.holdings[0]?.amount).toBe(dust);
    expect(toWireSnapshot(snapshotOf([holdingOf(eth, dust)])).holdings[0]?.amount.decimal).toBe(
      "0.0000001",
    );
  });

  it("масштаб Актива переживает проход: восемь знаков не становятся восемнадцатью", () => {
    const parsed = roundTrip(snapshotOf([holdingOf(venueCoin, 12345678n)]));

    expect(parsed.holdings[0]?.amount).toBe(12345678n);
    expect(parsed.holdings[0]?.asset.decimals).toBe(8);
  });

  it("нулевое количество разбирается так же, как любое другое", () => {
    const parsed = roundTrip(snapshotOf([holdingOf(eth, 0n)]));

    expect(parsed.holdings[0]?.amount).toBe(0n);
  });

  it("Актив из справочника доезжает целиком, вместе с котировкой и Базовым активом", () => {
    // Проверка круговой сборки, а не самодостаточности: этот Актив
    // справочник знает, и восстановить его по ключу можно было бы и без
    // проводов. Самодостаточность сторожат три теста ниже — там взяты
    // Активы, которых справочник не знает.
    const parsed = roundTrip(snapshotOf([holdingOf(eth, 1n)]));

    expect(parsed.holdings[0]?.asset).toEqual(eth);
  });

  it("стабильность едет по проводам, а не выводится из справочника заново", () => {
    // Стабильность — объявление владельца, и справочные таблицы про FDUSD
    // не знают: приехать она может только с проводов. Потерянная, она
    // выкидывает Актив из стабильной доли Портфеля целиком.
    const parsed = roundTrip(snapshotOf([holdingOf(venueStable, 1n)]));

    expect(parsed.holdings[0]?.asset).toEqual(venueStable);
    const stable = byStability(parsed).rows.find((row) => row.group === "stable");
    expect(stable?.valueUsd).toBe(42);
  });

  it("Базовый актив едет по проводам: WBTC биржи остаётся формой BTC", () => {
    // Символа WBTC в справочных таблицах нет, поэтому вывести Базовый актив
    // заново невозможно — а потерянный, он разводит формы одной монеты
    // по разным строкам разреза (ADR-0007).
    const snapshot = snapshotOf([holdingOf(venueWrapped, 1n)]);
    const parsed = roundTrip(snapshot);

    expect(parsed.holdings[0]?.asset).toEqual(venueWrapped);
    expect(byAsset(parsed).rows[0]?.symbol).toBe("BTC");
  });

  it("котировка площадки едет по проводам: справочник её не знает вовсе", () => {
    // Цена от самой биржи не выводится ни по какой таблице (ADR-0012),
    // и Актив, потерявший её, отождествляется в разрезе не с собой:
    // строка раскрытия расходится с той, что была при съёмке.
    const parsed = roundTrip(snapshotOf([holdingOf(venueCoin, 1n)]));

    expect(parsed.holdings[0]?.asset).toEqual(venueCoin);
    expect(parsed.holdings[0]?.asset.price).toEqual({ kind: "fixed", priceUsd: 2, venue: "Bybit" });
  });

  it("Актив, который не обязан стоить доллар, доезжает без привязки", () => {
    // Иначе sUSDe, законно дорожающий, приехал бы привязанным и звонил
    // об отвязке вечно.
    const parsed = roundTrip(snapshotOf([holdingOf(unpegged, 1n)]));

    expect(parsed.holdings[0]?.asset).toEqual(unpegged);
  });

  it("Актив без цены остаётся без цены: «неизвестна» не превращается в котировку", () => {
    const unknownPrice: Asset = { ...venueCoin, price: { kind: "unknown" } };
    const parsed = roundTrip(snapshotOf([holdingOf(unknownPrice, 1n)]));

    expect(parsed.holdings[0]?.asset).toEqual(unknownPrice);
  });

  it("адрес контракта токена по проводам не едет: экрану он не нужен", () => {
    // Тождественность Актива держится на котировке, и контракт едет уже в ней.
    const token = { ...unpegged, contract: "0x9D39A5DE30E57443BfF2A8307A4256c8797A3497" };
    const wire = toWireSnapshot(snapshotOf([holdingOf(token, 1n)]));

    expect(wire.holdings[0]?.asset).not.toHaveProperty("contract");
  });

  it("время, Полнота и подписи едут вместе с числами", () => {
    const snapshot = snapshotOf([holdingOf(eth, 1n, { account: "спот" })], {
      unavailableSources: [{ sourceId: "ton", title: "TON", reason: "узел не ответил" }],
      unpricedAssets: ["XYZ"],
      venuePricedAssets: ["USDH"],
      priceFailures: [{ what: "CoinGecko", reason: "429" }],
    });
    const parsed = roundTrip(snapshot);

    expect(parsed.at).toEqual(snapshot.at);
    expect(parsed.unavailableSources).toEqual(snapshot.unavailableSources);
    expect(parsed.unpricedAssets).toEqual(["XYZ"]);
    expect(parsed.venuePricedAssets).toEqual(["USDH"]);
    expect(parsed.priceFailures).toEqual([{ what: "CoinGecko", reason: "429" }]);
    expect(parsed.holdings[0]?.account).toBe("спот");
    expect(parsed.holdings[0]?.wallet).toBe("холодный");
  });

  it("Холдинг без цены остаётся без цены, а не с нулевой", () => {
    const parsed = roundTrip(
      snapshotOf([holdingOf(eth, 1n, { priceUsd: undefined, valueUsd: undefined })], {
        totalValueUsd: 0,
      }),
    );

    expect(parsed.holdings[0]?.priceUsd).toBeUndefined();
    expect(parsed.holdings[0]?.valueUsd).toBeUndefined();
  });
});

describe("Неразобранный ответ", () => {
  const good = JSON.parse(JSON.stringify(toWireSnapshot(snapshotOf([holdingOf(eth, 1n)]))));

  function broken(change: (wire: Record<string, unknown>) => void): unknown {
    const wire = JSON.parse(JSON.stringify(good));
    change(wire);
    return wire;
  }

  it("не Снимок вовсе — названная ошибка, а не пустой Портфель", () => {
    expect(() => fromWireSnapshot(null)).toThrow(WireParseError);
    expect(() => fromWireSnapshot("«ошибка сервера»")).toThrow(/Снимок — ожидался объект/);
  });

  it("ошибка называет поле поимённо, вместе с его номером в списке", () => {
    expect(() =>
      fromWireSnapshot(
        broken((wire) => {
          const holdings = wire.holdings as Record<string, unknown>[];
          delete holdings[0]!.sourceTitle;
        }),
      ),
    ).toThrow(/Снимок\.holdings\[0\]\.sourceTitle/);
  });

  it("сумма, пришедшая не числом, отвергается, а не превращается в NaN", () => {
    expect(() => fromWireSnapshot(broken((wire) => (wire.totalValueUsd = "42")))).toThrow(
      /totalValueUsd/,
    );
  });

  it("испорченное время отвергается на разборе, а не показывается как Invalid Date", () => {
    expect(() => fromWireSnapshot(broken((wire) => (wire.at = "позавчера")))).toThrow(
      /момент времени не разбирается/,
    );
  });

  it("неизвестный вид Источника отвергается: разрез с ним ничего не сделает", () => {
    expect(() =>
      fromWireSnapshot(
        broken((wire) => {
          const holdings = wire.holdings as Record<string, unknown>[];
          holdings[0]!.sourceKind = "protocol";
        }),
      ),
    ).toThrow(/неизвестное значение «protocol»/);
  });

  it("количество точнее объявленного масштаба отвергается, а не усекается молча", () => {
    // Усечение занизило бы остаток владельца и выглядело бы убылью в Диффе.
    expect(() =>
      fromWireSnapshot(
        broken((wire) => {
          const holdings = wire.holdings as { amount: { decimal: string; decimals: number } }[];
          holdings[0]!.amount = { decimal: "0.1234567", decimals: 6 };
        }),
      ),
    ).toThrow(/точнее объявленного масштаба/);
  });

  it("масштаб количества, разошедшийся с числом знаков Актива, отвергается", () => {
    // Разойдясь на два порядка, остаток выглядел бы правдоподобно.
    expect(() =>
      fromWireSnapshot(
        broken((wire) => {
          const holdings = wire.holdings as { amount: { decimal: string; decimals: number } }[];
          holdings[0]!.amount = { decimal: "1", decimals: 6 };
        }),
      ),
    ).toThrow(/не совпал с числом знаков Актива/);
  });

  it("неизвестный вид котировки отвергается: чужая цена хуже, чем её отсутствие", () => {
    expect(() =>
      fromWireSnapshot(
        broken((wire) => {
          const holdings = wire.holdings as { asset: Record<string, unknown> }[];
          holdings[0]!.asset.price = { kind: "oracle" };
        }),
      ),
    ).toThrow(/asset\.price\.kind — неизвестное значение «oracle»/);
  });

  it("котировка без идентификатора монеты отвергается, а не отождествляет Актив с чужим", () => {
    expect(() =>
      fromWireSnapshot(
        broken((wire) => {
          const holdings = wire.holdings as { asset: Record<string, unknown> }[];
          holdings[0]!.asset.price = { kind: "coin" };
        }),
      ),
    ).toThrow(/asset\.price\.id/);
  });

  it("масштаб сверх потолка отвергается названной ошибкой, а не падает о длину строки", () => {
    // Миллиард знаков — это миллиард нулей, дописанных к количеству:
    // без потолка разбор ложится RangeError, который о негодном ответе
    // не говорит ничего.
    expect(() =>
      fromWireSnapshot(
        broken((wire) => {
          const holdings = wire.holdings as { asset: Record<string, unknown> }[];
          holdings[0]!.asset.decimals = 1_000_000_000;
        }),
      ),
    ).toThrow(/число знаков должно быть целым от 0 до 36/);
  });

  it("значение, которое не сериализуется, называется в ошибке, а не роняет сам разбор", () => {
    // JSON.parse такого не отдаёт, но ответ приходит и не из него: `bigint`,
    // просочившийся мимо проводов, обязан дать ошибку разбора с именем поля,
    // а не чужой TypeError про сериализацию.
    const wire = { ...good, totalValueUsd: 42n };

    expect(() => fromWireSnapshot(wire)).toThrow(WireParseError);
    expect(() => fromWireSnapshot(wire)).toThrow(/totalValueUsd — ожидалось число, пришло bigint 42/);
  });

  it("разбор не отдаёт половину Портфеля: сломанная строка роняет весь ответ", () => {
    const twoHoldings = snapshotOf([holdingOf(eth, 1n), holdingOf(venueCoin, 2n)]);
    const wire = JSON.parse(JSON.stringify(toWireSnapshot(twoHoldings)));
    delete (wire.holdings as Record<string, unknown>[])[1]!.asset;

    expect(() => fromWireSnapshot(wire)).toThrow(WireParseError);
  });
});

// ─────────── Дифф ───────────

/** Тот же путь, что и у Снимка: домен → провода → JSON → домен. */
function roundTripDiff(snapshot: Snapshot, baseline: Snapshot | undefined) {
  return fromWireDiff(JSON.parse(JSON.stringify(toWireDiff(diffSnapshots(snapshot, baseline)))));
}

describe("Дифф по проводам", () => {
  const baseline = snapshotOf([holdingOf(eth, 1000000000000000000n)], {
    at: new Date("2026-02-28T12:00:00.000Z"),
    totalValueUsd: 2000,
  });

  it("«сравнить не с чем» остаётся своим случаем, а не нулевым изменением", () => {
    const parsed = roundTripDiff(snapshotOf([holdingOf(eth, 1n)]), undefined);

    expect(parsed.kind).toBe("no-baseline");
    // Нулей у этого случая нет вовсе: показать их значило бы сказать
    // «не изменилось» там, где сравнивать не с чем.
    expect(parsed).toEqual({ kind: "no-baseline", at: new Date("2026-03-01T12:00:00.000Z") });
  });

  it("количества обеих сторон возвращаются точными до последней единицы", () => {
    const snapshot = snapshotOf([holdingOf(eth, 1234567890123456789n)], { totalValueUsd: 2500 });
    const parsed = roundTripDiff(snapshot, baseline);

    if (parsed.kind !== "diff") throw new Error("ожидался Дифф с Базой");
    const amount = parsed.assets[0]?.amount;
    expect(amount?.baseline).toBe(1000000000000000000n);
    expect(amount?.snapshot).toBe(1234567890123456789n);
    expect(amount?.change).toBe(234567890123456789n);
  });

  it("убыль возвращается со знаком, а не по модулю", () => {
    const snapshot = snapshotOf([holdingOf(eth, 999999999999999999n)], { totalValueUsd: 1999 });
    const parsed = roundTripDiff(snapshot, baseline);

    if (parsed.kind !== "diff") throw new Error("ожидался Дифф с Базой");
    expect(parsed.assets[0]?.amount.change).toBe(-1n);
  });

  it("пыль в изменении количества не пропадает", () => {
    // Прибавилось 0,0000001 ETH — величина, которая при любом приведении
    // к числу с плавающей точкой на восемнадцати знаках исчезает.
    const snapshot = snapshotOf([holdingOf(eth, 1000000100000000000n)], { totalValueUsd: 2000 });
    const parsed = roundTripDiff(snapshot, baseline);

    if (parsed.kind !== "diff") throw new Error("ожидался Дифф с Базой");
    expect(parsed.assets[0]?.amount.change).toBe(100000000000n);
  });

  it("Дифф целиком совпадает с доменным: ни одно поле по дороге не потерялось", () => {
    const snapshot = snapshotOf(
      [holdingOf(eth, 1500000000000000000n), holdingOf(venueCoin, 12345678n, { priceUsd: 2, valueUsd: 0.25 })],
      { totalValueUsd: 3000.25, unpricedAssets: ["XYZ"] },
    );
    const domain = diffSnapshots(snapshot, baseline);

    expect(roundTripDiff(snapshot, baseline)).toEqual(domain);
  });

  it("появившееся в измерении переживает проход отдельной категорией", () => {
    // В Базе Актив есть, но без цены: деньги лежали, мерить их было нечем.
    const was = snapshotOf(
      [holdingOf(venueCoin, 12345678n, { priceUsd: undefined, valueUsd: undefined })],
      { at: new Date("2026-02-28T12:00:00.000Z"), totalValueUsd: 0 },
    );
    const now = snapshotOf([holdingOf(venueCoin, 12345678n, { priceUsd: 2, valueUsd: 0.25 })], {
      totalValueUsd: 0.25,
    });
    const parsed = roundTripDiff(now, was);

    if (parsed.kind !== "diff") throw new Error("ожидался Дифф с Базой");
    expect(parsed.enteredMeasurement[0]?.reason).toBe("unpriced");
    expect(parsed.enteredMeasurement[0]?.amount.snapshot).toBe(12345678n);
    // Появление цены доходом не притворяется.
    expect(parsed.total.changeUsd).toBe(0);
  });

  it("моменты Базы и Снимка приезжают датами, а не строками", () => {
    const parsed = roundTripDiff(snapshotOf([holdingOf(eth, 1n)]), baseline);

    if (parsed.kind !== "diff") throw new Error("ожидался Дифф с Базой");
    expect(parsed.baselineAt).toEqual(baseline.at);
    expect(parsed.spanMs).toBe(24 * 60 * 60 * 1000);
  });

  it("Дифф неизвестного вида — названная ошибка, а не молчаливое отсутствие Базы", () => {
    expect(() => fromWireDiff({ kind: "нет данных", at: "2026-03-01T12:00:00.000Z" })).toThrow(
      WireParseError,
    );
    expect(() => fromWireDiff({ kind: "diff" })).toThrow(/Дифф\.at/);
  });
});
