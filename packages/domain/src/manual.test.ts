import { describe, expect, it } from "vitest";
import { buildSnapshot } from "./buildSnapshot";
import {
  addManualHolding,
  decodeManualHoldings,
  manualHoldingAmountText,
  manualReplacements,
  mergeManualHoldings,
  normalizeManualDraft,
  removeManualHolding,
} from "./manual";
import { bySourceKind } from "./slices";
import { listSources } from "./sources";
import type { Config, Transport } from "./types";

const noNetwork: Transport = async (url) => {
  throw new Error(`Запрос не должен был выполняться: ${url}`);
};

describe("проверка ручного остатка", () => {
  it("доллары: запятая и пробелы принимаются, сумма приводится к центам", () => {
    const checked = normalizeManualDraft({ source: "  Наличные  ", kind: "usd", amount: "3 000,5" });
    expect(checked).toEqual({
      ok: true,
      value: { source: "Наличные", kind: "usd", amount: "3000.5" },
    });
  });

  it("Актив: количество хранится точной десятичной строкой", () => {
    const checked = normalizeManualDraft({
      source: "Bybit",
      kind: "asset",
      asset: "btc",
      amount: "0,250",
    });
    expect(checked).toEqual({
      ok: true,
      value: { source: "Bybit", kind: "asset", asset: "btc", amount: "0.25" },
    });
  });

  it("отвергает пустой источник, ноль, отрицательное и лишние знаки", () => {
    expect(normalizeManualDraft({ source: "  ", kind: "usd", amount: "10" }).ok).toBe(false);
    expect(normalizeManualDraft({ source: "Наличные", kind: "usd", amount: "0" }).ok).toBe(false);
    expect(normalizeManualDraft({ source: "Наличные", kind: "usd", amount: "-5" }).ok).toBe(false);
    expect(normalizeManualDraft({ source: "Наличные", kind: "usd", amount: "abc" }).ok).toBe(false);
    expect(normalizeManualDraft({ source: "Наличные", kind: "usd", amount: "10.123" }).ok).toBe(false);
    expect(
      normalizeManualDraft({ source: "Bybit", kind: "asset", asset: "btc", amount: "0.1234567890123" }).ok,
    ).toBe(false);
    // Девять знаков после запятой у BTC с биржи — нормальный ввод.
    expect(
      normalizeManualDraft({ source: "Bybit", kind: "asset", asset: "btc", amount: "0.050980968" }).ok,
    ).toBe(true);
  });

  it("не даёт завести один Источник и один Актив дважды", () => {
    const first = addManualHolding([], { source: "Bybit", kind: "asset", asset: "btc", amount: "1" }, "m1");
    expect(first.ok).toBe(true);
    if (!first.ok) return;

    const duplicate = addManualHolding(
      first.list,
      { source: "Bybit", kind: "asset", asset: "btc", amount: "2" },
      "m2",
    );
    expect(duplicate.ok).toBe(false);

    expect(addManualHolding(first.list, { source: "Наличные", kind: "usd", amount: "3" }, "m2").ok).toBe(
      true,
    );
    expect(removeManualHolding(first.list, "m1")).toEqual([]);
  });
});

describe("разбор ручных остатков", () => {
  it("нечитаемые записи перечисляются, а не пропадают молча", () => {
    const decoded = decodeManualHoldings([
      { id: "ok", source: "Наличные", kind: "usd", amount: "3000" },
      { id: "", source: "Наличные", kind: "usd", amount: "1" },
      { id: "bad-amount", source: "Наличные", kind: "usd", amount: "-1" },
      { id: "bad-asset", source: "Bybit", kind: "asset", asset: "экзотика", amount: "1" },
      "мусор",
    ]);

    expect(decoded?.list).toEqual([
      { id: "ok", source: "Наличные", kind: "usd", amount: "3000" },
    ]);
    expect(decoded?.dropped).toHaveLength(4);
    expect(decodeManualHoldings("не список")).toBeUndefined();
  });

  it("подпись суммы для интерфейса", () => {
    expect(manualHoldingAmountText({ id: "1", source: "Наличные", kind: "usd", amount: "3000" })).toBe(
      "3000 $",
    );
    expect(
      manualHoldingAmountText({ id: "2", source: "Bybit", kind: "asset", asset: "btc", amount: "0.25" }),
    ).toBe("0.25 BTC");
  });
});

describe("слияние ручных остатков из ссылки", () => {
  const current = [
    { id: "old", source: "Bybit", kind: "asset" as const, asset: "btc" as const, amount: "0.25" },
    { id: "cash", source: "Наличные", kind: "usd" as const, amount: "1000" },
  ];
  const incoming = [
    { id: "new-btc", source: "Bybit", kind: "asset" as const, asset: "btc" as const, amount: "0.5" },
    { id: "new-ton", source: "Bybit", kind: "asset" as const, asset: "ton" as const, amount: "10" },
  ];

  it("совпавший Источник и Актив заменяются, новый прибавляется, чужое остаётся", () => {
    const merged = mergeManualHoldings(current, incoming);

    expect(merged.added).toBe(1);
    expect(merged.replaced).toBe(1);
    expect(merged.replacedEntries).toEqual([incoming[0]]);
    expect(merged.list).toHaveLength(3);
    expect(merged.list[0]).toEqual({ ...incoming[0], id: "old" });
    expect(merged.list.some((entry) => entry.id === "cash")).toBe(true);
  });

  it("окно подтверждения знает, какие записи будут заменены", () => {
    expect(manualReplacements(current, incoming)).toEqual([incoming[0]]);
  });
});

describe("ручные остатки в Снимке", () => {
  const base: Config = { evmAddresses: [], networks: [] };

  it("доллары не делают ни одного запроса и попадают в Портфель как ручной Источник", async () => {
    const snapshot = await buildSnapshot(
      {
        ...base,
        manualHoldings: [
          { id: "cash", source: "Наличные", kind: "usd", amount: "3000" },
          { id: "btc", source: "Bybit", kind: "asset", asset: "btc", amount: "0.25" },
        ],
      },
      async (url) => {
        if (url.includes("api.coingecko.com")) {
          return { bitcoin: { usd: 20000 } };
        }
        return noNetwork(url);
      },
      { attempts: 1, sleep: async () => {} },
    );

    expect(snapshot.totalValueUsd).toBe(8000);
    expect(snapshot.unavailableSources).toEqual([]);
    const cash = snapshot.holdings.find((holding) => holding.sourceTitle === "Наличные")!;
    expect(cash.sourceId).toBe("manual:Наличные");
    expect(cash.sourceKind).toBe("manual");
    expect(cash.address).toBeUndefined();
    expect(cash.asset.symbol).toBe("USD");
    expect(cash.amount).toBe(300_000n);
    expect(cash.valueUsd).toBe(3000);

    const bybit = snapshot.holdings.find((holding) => holding.sourceTitle === "Bybit")!;
    expect(bybit.sourceKind).toBe("manual");
    expect(bybit.asset.symbol).toBe("BTC");
    expect(bybit.amount).toBe(250_000_000_000n);
    expect(bybit.valueUsd).toBe(5000);
  });

  it("записи одного Источника собираются в один Источник, а разные — в разные", () => {
    const config: Config = {
      ...base,
      manualHoldings: [
        { id: "1", source: "Bybit", kind: "asset", asset: "btc", amount: "1" },
        { id: "2", source: "Bybit", kind: "asset", asset: "eth", amount: "2" },
        { id: "3", source: "Наличные", kind: "usd", amount: "100" },
      ],
    };
    const sources = listSources(config);
    expect(sources.map((source) => `${source.id}:${source.kind}`)).toEqual([
      "manual:Bybit:manual",
      "manual:Наличные:manual",
    ]);
  });

  it("вид Источника называется «Вручную»", async () => {
    const snapshot = await buildSnapshot(
      {
        ...base,
        manualHoldings: [{ id: "cash", source: "Наличные", kind: "usd", amount: "3000" }],
      },
      noNetwork,
      { attempts: 1, sleep: async () => {} },
    );
    expect(bySourceKind(snapshot).rows.map((row) => [row.kind, row.title])).toEqual([
      ["manual", "Вручную"],
    ]);
  });

  it("испорченная запись ручного остатка делает Источник неответившим, а не нулём", async () => {
    const snapshot = await buildSnapshot(
      {
        ...base,
        manualHoldings: [{ id: "bad", source: "Bybit", kind: "asset", asset: "btc", amount: "-1" }],
      },
      noNetwork,
      { attempts: 1, sleep: async () => {} },
    );
    expect(snapshot.holdings).toEqual([]);
    expect(snapshot.unavailableSources).toHaveLength(1);
    expect(snapshot.unavailableSources[0]?.sourceId).toBe("manual:Bybit");
    expect(snapshot.unavailableSources[0]?.reason).toContain("Ручной остаток");
  });

  it("Актив без цены виден как unpriced, а не молча нулевой", async () => {
    const snapshot = await buildSnapshot(
      {
        ...base,
        manualHoldings: [{ id: "btc", source: "Bybit", kind: "asset", asset: "btc", amount: "1" }],
      },
      async () => {
        throw new Error("429 Too Many Requests");
      },
      { attempts: 1, sleep: async () => {} },
    );
    expect(snapshot.totalValueUsd).toBe(0);
    expect(snapshot.unpricedAssets).toEqual(["BTC"]);
    expect(snapshot.priceFailures).toHaveLength(1);
  });
});
