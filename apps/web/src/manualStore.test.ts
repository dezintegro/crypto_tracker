import { afterEach, describe, expect, it, vi } from "vitest";
import { loadManualHoldings, newManualHoldingId, saveManualHoldings } from "./manualStore";

const STORAGE_KEY = "crypto-tracker/manual/v1";

function installStorage(options: { readError?: boolean; writeError?: boolean; data?: Record<string, string> } = {}) {
  const data = new Map(Object.entries(options.data ?? {}));
  const storage = {
    getItem: vi.fn((key: string) => {
      if (options.readError) throw new Error("denied");
      return data.get(key) ?? null;
    }),
    setItem: vi.fn((key: string, value: string) => {
      if (options.writeError) throw new Error("denied");
      data.set(key, value);
    }),
  };
  vi.stubGlobal("window", { localStorage: storage });
  return data;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("хранилище ручных остатков", () => {
  it("пустое хранилище — ручных остатков нет", () => {
    installStorage();
    expect(loadManualHoldings()).toEqual({ list: [], dropped: [] });
  });

  it("сохраняет и читает обратно доллары и Актив", () => {
    const data = installStorage();
    const list = [
      { id: "m1", source: "Наличные", kind: "usd" as const, amount: "3000" },
      { id: "m2", source: "Bybit", kind: "asset" as const, asset: "btc" as const, amount: "0.25" },
    ];
    expect(saveManualHoldings(list)).toBe(true);
    expect(data.get(STORAGE_KEY)).toContain('"holdings"');
    expect(loadManualHoldings()).toEqual({ list, dropped: [] });
  });

  it("испорченное хранилище и нечитаемые записи не пропадают молча", () => {
    installStorage({ data: { [STORAGE_KEY]: "не json" } });
    expect(loadManualHoldings().list).toEqual([]);
    expect(loadManualHoldings().dropped).toHaveLength(1);

    installStorage({
      data: {
        [STORAGE_KEY]: JSON.stringify({
          holdings: [
            { id: "ok", source: "Наличные", kind: "usd", amount: "3000" },
            { id: "bad", source: "Bybit", kind: "asset", asset: "экзотика", amount: "1" },
          ],
        }),
      },
    });
    const loaded = loadManualHoldings();
    expect(loaded.list).toHaveLength(1);
    expect(loaded.dropped).toHaveLength(1);
  });

  it("недоступный localStorage — работа без ручных остатков, без падения", () => {
    installStorage({ readError: true, writeError: true });
    expect(loadManualHoldings()).toEqual({ list: [], dropped: [] });
    expect(saveManualHoldings([])).toBe(false);
  });

  it("идентификатор записи не пустой и разный", () => {
    expect(newManualHoldingId()).not.toBe("");
    expect(newManualHoldingId()).not.toBe(newManualHoldingId());
  });
});
