import { afterEach, describe, expect, it, vi } from "vitest";
import {
  browserKey,
  decodeKeys,
  encodeKeys,
  loadKeys,
  normalizeKeys,
  presentKeyNames,
  saveKeys,
  setBrowserKey,
} from "./keyStore";

const STORAGE_KEY = "crypto-tracker/keys/v1";

function installStorage(options: { readError?: boolean; writeError?: boolean; data?: Record<string, string> } = {}) {
  const data = new Map(Object.entries(options.data ?? {}));
  const storage = {
    getItem: vi.fn((key: string) => {
      if (options.readError) {
        throw new Error("denied");
      }
      return data.get(key) ?? null;
    }),
    setItem: vi.fn((key: string, value: string) => {
      if (options.writeError) {
        throw new Error("denied");
      }
      data.set(key, value);
    }),
    removeItem: vi.fn((key: string) => data.delete(key)),
  };
  vi.stubGlobal("window", { localStorage: storage });
  return { data, storage };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("хранилище ключей", () => {
  it("читает сохранённые ключи и обрезает пробелы по краям", () => {
    installStorage({ data: { [STORAGE_KEY]: '{"coingecko":"  cg-key\\n","toncenter":"\\tton-key  "}' } });

    expect(loadKeys()).toEqual({ coingecko: "cg-key", toncenter: "ton-key" });
    expect(browserKey("coingecko")).toBe("cg-key");
    expect(browserKey("toncenter")).toBe("ton-key");
  });

  it("пустого хранилища достаточно: ключей нет", () => {
    installStorage();
    expect(loadKeys()).toEqual({});
    expect(browserKey("coingecko")).toBeUndefined();
  });

  it("записывает ключи и выбрасывает пустые после обрезки", () => {
    const { data } = installStorage();

    expect(saveKeys({ coingecko: " cg-key\n", toncenter: "   " })).toBe(true);
    expect(data.get(STORAGE_KEY)).toBe('{"coingecko":"cg-key"}');
    expect(loadKeys()).toEqual({ coingecko: "cg-key" });
  });

  it("пустая строка после обрезки — отсутствие ключа", () => {
    expect(normalizeKeys({ coingecko: "  \n", toncenter: "ok" })).toEqual({ toncenter: "ok" });
    expect(setBrowserKey({ coingecko: "cg", toncenter: "ton" }, "coingecko", " \n ")).toEqual({
      toncenter: "ton",
    });
    expect(encodeKeys({ coingecko: "  ", toncenter: "  ton " })).toBe('{"toncenter":"ton"}');
  });

  it("испорченная запись читается как отсутствие ключей", () => {
    expect(decodeKeys("не json")).toEqual({});
    expect(decodeKeys("[]")).toEqual({});
    expect(decodeKeys('{"coingecko":123,"toncenter":"ok"}')).toEqual({ toncenter: "ok" });
    expect(decodeKeys(null)).toEqual({});
  });

  it("имена заданных ключей идут в постоянном порядке", () => {
    expect(presentKeyNames({ toncenter: "ton", coingecko: "cg" })).toEqual(["coingecko", "toncenter"]);
    expect(presentKeyNames({})).toEqual([]);
    expect(presentKeyNames(undefined)).toEqual([]);
  });

  it("недоступный localStorage — работа без ключей, без падения", () => {
    installStorage({ readError: true });
    expect(loadKeys()).toEqual({});

    installStorage({ writeError: true });
    expect(saveKeys({ coingecko: "cg" })).toBe(false);

    vi.stubGlobal(
      "window",
      Object.defineProperty({}, "localStorage", {
        get() {
          throw new Error("denied");
        },
      }),
    );
    expect(loadKeys()).toEqual({});
    expect(saveKeys({ coingecko: "cg" })).toBe(false);
  });
});
