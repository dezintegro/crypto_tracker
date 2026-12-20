import { describe, expect, it } from "vitest";
import type { Family, Watchlist } from "@crypto-tracker/domain/watchlist";
import type { ManualHolding } from "@crypto-tracker/domain/manual";
import {
  applyTransfer,
  createTransferLink,
  readTransferLink,
} from "./transferLink";

const base = "https://dezintegro.github.io/crypto_tracker/";

const list: Watchlist = {
  entries: [
    {
      family: "evm",
      address: "0x1111111111111111111111111111111111111111",
      wallet: "холодный",
      perp: true,
    },
    {
      family: "bitcoin",
      address: "bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4",
      wallet: "торговый",
    },
  ],
};

const manual: ManualHolding[] = [
  { id: "m-cash", source: "Наличные", kind: "usd", amount: "3000" },
  { id: "m-btc", source: "Bybit", kind: "asset", asset: "btc", amount: "0.25" },
];

function encodeBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function compress(text: string): Promise<string> {
  const input = new TextEncoder().encode(text);
  const stream = new Blob([input as BlobPart]).stream().pipeThrough(
    new CompressionStream("deflate-raw"),
  );
  const bytes = new Uint8Array(await new Response(stream).arrayBuffer());
  return encodeBase64Url(bytes);
}

describe("ссылка для переноса", () => {
  it("туда-обратно с ключами и ручными остатками: ключи обрезаются по краям", async () => {
    const link = await createTransferLink(base, list, {
      keys: { coingecko: " cg-secret\n", toncenter: "ton-secret  " },
      manual,
    });

    expect(link.startsWith(`${base}#/import/v2.`)).toBe(true);
    const decoded = await readTransferLink(link.slice(link.indexOf("#")));
    expect(decoded).toEqual({
      ok: true,
      data: {
        list,
        dropped: [],
        keys: { coingecko: "cg-secret", toncenter: "ton-secret" },
        manual,
      },
    });
  });

  it("туда-обратно без ключей: поля keys нет, ручные остатки переносятся", async () => {
    const link = await createTransferLink(base, list, { manual });
    const decoded = await readTransferLink(link);

    expect(decoded).toEqual({ ok: true, data: { list, dropped: [], manual } });
  });

  it("старая ссылка v1 по-прежнему читается, ручных остатков в ней нет", async () => {
    const data = await compress(JSON.stringify({ entries: list.entries }));
    const decoded = await readTransferLink(`#/import/v1.${data}`);

    expect(decoded).toEqual({ ok: true, data: { list, dropped: [], manual: [] } });
  });

  it("незнакомая версия не разбирается молча", async () => {
    expect(await readTransferLink("#/import/v3.whatever")).toEqual({ ok: false, reason: "newer" });
    expect(await readTransferLink("#/import/v10.AAAA")).toEqual({ ok: false, reason: "newer" });
  });

  it("повреждённая ссылка на каждом шаге — corrupted", async () => {
    const badPlain = encodeBase64Url(new TextEncoder().encode("hello"));
    const notJson = await compress("не json");
    const notObject = await compress("[]");
    const noEntries = await compress(JSON.stringify({ keys: { coingecko: "cg" } }));
    const entriesNotArray = await compress(JSON.stringify({ entries: "нет" }));
    const badKeys = await compress(JSON.stringify({ entries: [], keys: "секрет" }));
    const badKeyValue = await compress(JSON.stringify({ entries: [], keys: { coingecko: 5 } }));
    const badManual = await compress(JSON.stringify({ entries: [], manual: "нет" }));

    for (const hash of [
      "https://dezintegro.github.io/crypto_tracker/",
      "#/import",
      "#/import/",
      "#/import/abc",
      "#/import/v1.",
      "#/import/v1.%%%",
      "#/import/v1.a",
      `#/import/v1.${badPlain}`,
      `#/import/v1.${notJson}`,
      `#/import/v1.${notObject}`,
      `#/import/v1.${noEntries}`,
      `#/import/v1.${entriesNotArray}`,
      `#/import/v1.${badKeys}`,
      `#/import/v1.${badKeyValue}`,
      `#/import/v1.${badManual}`,
    ]) {
      expect(await readTransferLink(hash), hash).toEqual({ ok: false, reason: "corrupted" });
    }
  });

  it("отброшенные записи перечисляются, а не пропадают молча", async () => {
    const data = await compress(
      JSON.stringify({
        entries: [
          { family: "evm", address: "0x1111111111111111111111111111111111111111", wallet: "холодный" },
          { family: "нет такого семейства", address: "0xbad" },
          "мусор",
        ],
        manual: [
          { id: "ok", source: "Наличные", kind: "usd", amount: "3000" },
          { id: "bad", source: "Bybit", kind: "asset", asset: "экзотика", amount: "1" },
        ],
      }),
    );

    const decoded = await readTransferLink(`#/import/v2.${data}`);
    expect(decoded.ok).toBe(true);
    if (!decoded.ok) {
      return;
    }
    expect(decoded.data.list.entries).toHaveLength(1);
    expect(decoded.data.manual).toEqual([
      { id: "ok", source: "Наличные", kind: "usd", amount: "3000" },
    ]);
    expect(decoded.data.dropped).toHaveLength(3);
    expect(decoded.data.dropped).toContain("0xbad");
  });

  it("тридцать Адресов с ярлыками, ручные остатки и оба ключа дают ссылку не длиннее 4 000 символов", async () => {
    const families: Family[] = ["evm", "bitcoin", "tron", "solana", "ton"];
    const label = "ярлыккошелёк";
    expect(label).toHaveLength(12);

    const addresses: Record<Family, (index: number) => string> = {
      evm: (index) => `0x${String(index + 1).padStart(2, "0").repeat(20)}`,
      bitcoin: (index) => `bc1q${String(index).padStart(38, "0")}`,
      tron: (index) => `T${String(index + 1).repeat(33)}`,
      solana: (index) => `S${String(index + 1).repeat(42)}`,
      ton: (index) => `EQ${String(index + 1).repeat(46)}`,
    };

    const entries = families.flatMap((family) =>
      Array.from({ length: 6 }, (_, index) => ({
        family,
        address: addresses[family](index),
        wallet: label,
        ...(family === "evm" ? { perp: true } : {}),
      })),
    );

    const link = await createTransferLink(
      base,
      { entries },
      {
        keys: { coingecko: `CG-${"a".repeat(27)}`, toncenter: "b".repeat(64) },
        manual,
      },
    );

    expect(link.length).toBeLessThanOrEqual(4000);
    const decoded = await readTransferLink(link);
    expect(decoded.ok).toBe(true);
    if (decoded.ok) {
      expect(decoded.data.list.entries).toHaveLength(30);
      expect(decoded.data.keys).toEqual({
        coingecko: `CG-${"a".repeat(27)}`,
        toncenter: "b".repeat(64),
      });
      expect(decoded.data.manual).toEqual(manual);
    }
  });
});

describe("применение переноса к текущему устройству", () => {
  const current: Watchlist = {
    entries: [
      { family: "evm", address: "0x1111111111111111111111111111111111111111", wallet: "холодный", perp: true },
      { family: "tron", address: `T${"1".repeat(33)}`, wallet: "торговый" },
    ],
  };
  const currentManual: ManualHolding[] = [
    { id: "old-btc", source: "Bybit", kind: "asset", asset: "btc", amount: "1" },
    { id: "old-cash", source: "Наличные", kind: "usd", amount: "500" },
  ];

  it("Список сливается, а не заменяется: повторы не удваиваются", () => {
    const applied = applyTransfer(
      { list: current, keys: {}, manual: [] },
      { list, dropped: [], manual: [] },
    );

    expect(applied.added).toBe(1);
    expect(applied.known).toBe(1);
    expect(applied.list.entries).toHaveLength(3);
    expect(applied.list.entries.map((entry) => entry.address)).toContain(`T${"1".repeat(33)}`);
    expect(applied.keysChanged).toBe(false);
    expect(applied.keys).toEqual({});
    expect(applied.manualChanged).toBe(false);
  });

  it("ключи из ссылки заменяют одноимённые и не трогают остальные", () => {
    const applied = applyTransfer(
      { list: current, keys: { coingecko: "old-cg", toncenter: "old-ton" }, manual: [] },
      { list, dropped: [], keys: { coingecko: "new-cg" }, manual: [] },
    );

    expect(applied.replacedKeys).toEqual(["coingecko"]);
    expect(applied.keys).toEqual({ coingecko: "new-cg", toncenter: "old-ton" });
    expect(applied.keysChanged).toBe(true);
  });

  it("ручные остатки: совпавший заменяется, новый прибавляется, остальной остаётся", () => {
    const applied = applyTransfer(
      { list: current, keys: {}, manual: currentManual },
      {
        list,
        dropped: [],
        manual: [
          { id: "new-btc", source: "Bybit", kind: "asset", asset: "btc", amount: "0.5" },
          { id: "new-ton", source: "Bybit", kind: "asset", asset: "ton", amount: "10" },
        ],
      },
    );

    expect(applied.manualChanged).toBe(true);
    expect(applied.manualAdded).toBe(1);
    expect(applied.manualReplaced).toBe(1);
    expect(applied.manual).toHaveLength(3);
    expect(applied.manual.find((entry) => entry.id === "old-btc")).toEqual({
      id: "old-btc",
      source: "Bybit",
      kind: "asset",
      asset: "btc",
      amount: "0.5",
    });
    expect(applied.manual.find((entry) => entry.id === "old-cash")).toEqual(currentManual[1]);
  });

  it("новый ключ без совпадения ничего не заменяет", () => {
    const applied = applyTransfer(
      { list: current, keys: { toncenter: "old-ton" }, manual: [] },
      { list, dropped: [], keys: { coingecko: "new-cg" }, manual: [] },
    );

    expect(applied.replacedKeys).toEqual([]);
    expect(applied.keys).toEqual({ coingecko: "new-cg", toncenter: "old-ton" });
  });
});
