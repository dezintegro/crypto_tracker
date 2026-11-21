import { describe, expect, it } from "vitest";
import type { AddressRow, AssetPlace, AssetRow, SourceRow } from "@crypto-tracker/domain/slices";
import type { WatchedEntry } from "@crypto-tracker/domain/watchlist";
import {
  addressSub,
  addressTitle,
  assetIdentityByKey,
  assetSub,
  entrySummary,
  findEntry,
  isDust,
  labelNudge,
  nameList,
  singleAddress,
  sourceSub,
  splitDust,
} from "./rowModel";

const EVM = "0xcafecAfecAfecafecaFecaFEcaFecAfecafEcaFe";

function place(over: Partial<AssetPlace> & { sourceTitle: string; valueUsd: number | undefined }): AssetPlace {
  return {
    sourceId: over.sourceTitle.toLowerCase(),
    sourceKind: "onchain",
    assetKey: `${over.sourceTitle.toLowerCase()}:${over.symbol ?? "USDT"}`,
    symbol: "USDT",
    amount: 1n,
    decimals: 6,
    priceUsd: 1,
    ...over,
  };
}

function assetRow(over: Partial<AssetRow> & { places: AssetPlace[] }): AssetRow {
  const valueUsd = over.places.reduce((sum, one) => sum + (one.valueUsd ?? 0), 0);
  return {
    identity: "USDT",
    symbol: "USDT",
    stable: false,
    valueUsd,
    share: 0.5,
    hasUnpriced: false,
    forms: [{ identity: "USDT", symbol: "USDT", stable: false, valueUsd, share: 0.5, hasUnpriced: false, places: over.places }],
    ...over,
  };
}

function addressRow(over: Partial<AddressRow>): AddressRow {
  return {
    key: EVM,
    address: EVM,
    title: EVM,
    valueUsd: 1048.32,
    share: 0.4,
    hasUnpriced: false,
    sources: [],
    assets: [],
    ...over,
  };
}

const entry = (address: string, wallet?: string, family: WatchedEntry["family"] = "evm"): WatchedEntry =>
  wallet === undefined ? { family, address } : { family, address, wallet };

describe("isDust", () => {
  it("дешевле цента или меньше десятой процента строки", () => {
    expect(isDust(0.004, 100)).toBe(true);
    expect(isDust(0.05, 100)).toBe(true);
    expect(isDust(0.1, 100)).toBe(false);
    expect(isDust(0.01, 5)).toBe(false);
  });

  it("Место без цены пылью не бывает", () => {
    expect(isDust(undefined, 100)).toBe(false);
  });
});

describe("splitDust", () => {
  it("копейки отдельно, без цены — на виду", () => {
    const values = [1019.72, 0.005, undefined, 0.0001];
    const split = splitDust(values, (value) => value, 1019.73);
    expect(split.kept).toEqual([1019.72, undefined]);
    expect(split.dust).toEqual([0.005, 0.0001]);
    expect(split.dustValueUsd).toBeCloseTo(0.0051);
  });
});

describe("nameList", () => {
  it("без повторов", () => {
    expect(nameList(["a", "b", "a"])).toBe("a, b");
  });

  it("длинный список сокращается", () => {
    expect(nameList(["a", "b", "c", "d", "e", "f"], 4)).toBe("a, b, c, d и ещё 2");
  });
});

describe("assetSub", () => {
  it("Источники не-пыли и стабильность", () => {
    const row = assetRow({
      stable: true,
      places: [
        place({ sourceTitle: "Ethereum", valueUsd: 1019 }),
        place({ sourceTitle: "Tron", valueUsd: 1210 }),
        place({ sourceTitle: "Arbitrum One", valueUsd: 0.005 }),
      ],
    });
    expect(assetSub(row)).toBe("Ethereum, Tron · стабильный");
  });

  it("формы-пыль не считаются: мостовые копейки не делают строку многоформенной", () => {
    const eth = place({ sourceTitle: "Ethereum", valueUsd: 1019 });
    const arb = place({ sourceTitle: "Arbitrum One", valueUsd: 0.005 });
    const row = assetRow({ stable: true, places: [eth, arb] });
    row.forms = [
      { identity: "a", symbol: "USDT", stable: true, valueUsd: 1019, share: 0.5, hasUnpriced: false, places: [eth] },
      { identity: "b", symbol: "USDT", stable: true, valueUsd: 0.005, share: 0, hasUnpriced: false, places: [arb] },
    ];
    expect(assetSub(row)).toBe("Ethereum · стабильный");
  });

  it("несколько форм — счётчик и Источники", () => {
    const solana = place({ sourceTitle: "Solana", valueUsd: 2000, symbol: "SOL" });
    const hyper = place({ sourceTitle: "Hyperliquid", valueUsd: 75, symbol: "SOL" });
    const row = assetRow({ symbol: "SOL", places: [solana, hyper] });
    row.forms = [
      { identity: "a", symbol: "SOL", stable: false, valueUsd: 2000, share: 0.06, hasUnpriced: false, places: [solana] },
      { identity: "b", symbol: "SOL", stable: false, valueUsd: 75, share: 0.002, hasUnpriced: false, places: [hyper] },
    ];
    expect(assetSub(row)).toBe("2 формы · Solana, Hyperliquid");
  });
});

describe("addressSub", () => {
  it("Сети и Активы не-пыли", () => {
    const row = addressRow({
      sources: [
        { sourceId: "ethereum", title: "Ethereum", kind: "onchain", valueUsd: 1048.32 },
        { sourceId: "base", title: "Base", kind: "onchain", valueUsd: 0.004 },
      ],
      assets: [
        { identity: "USDT", symbol: "USDT", stable: true, valueUsd: 1019.72, share: 0.99, hasUnpriced: false, places: [] },
        { identity: "ETH", symbol: "ETH", stable: false, valueUsd: 28.59, share: 0.01, hasUnpriced: false, places: [] },
        { identity: "DUST", symbol: "DUST", stable: false, valueUsd: 0.001, share: 0, hasUnpriced: false, places: [] },
      ],
    });
    expect(addressSub(row)).toBe("Ethereum · USDT, ETH");
  });

  it("строка биржи начинается с вида", () => {
    const row = addressRow({
      key: "source:bybit",
      address: undefined,
      title: "Bybit",
      sourceKind: "exchange",
      sources: [{ sourceId: "bybit", title: "Bybit", kind: "exchange", valueUsd: 100 }],
      assets: [{ identity: "BTC", symbol: "BTC", stable: false, valueUsd: 100, share: 1, hasUnpriced: false, places: [] }],
      valueUsd: 100,
    });
    expect(addressSub(row)).toBe("биржа · BTC");
  });
});

describe("addressTitle", () => {
  it("ярлык Кошелька словом", () => {
    expect(addressTitle(addressRow({ wallet: "холодный" }))).toEqual({ text: "холодный", mono: false });
  });

  it("без ярлыка — сокращённый Адрес моноширинным", () => {
    expect(addressTitle(addressRow({}))).toEqual({ text: "0xcafe…caFe", mono: true });
  });
});

describe("sourceSub", () => {
  it("вид и Активы не-пыли", () => {
    const row: SourceRow = {
      sourceId: "ethereum",
      title: "Ethereum",
      kind: "onchain",
      valueUsd: 100,
      share: 0.4,
      places: [
        place({ sourceTitle: "Ethereum", valueUsd: 90, symbol: "USDT" }),
        place({ sourceTitle: "Ethereum", valueUsd: 10, symbol: "ETH" }),
        place({ sourceTitle: "Ethereum", valueUsd: 0.001, symbol: "PEPE" }),
      ],
    };
    expect(sourceSub(row)).toBe("он-чейн · USDT, ETH");
  });
});

describe("singleAddress", () => {
  it("один Адрес на все Места", () => {
    expect(singleAddress([place({ sourceTitle: "L", valueUsd: 1, address: EVM }), place({ sourceTitle: "L", valueUsd: 2, address: EVM })])).toBe(EVM);
  });

  it("несколько Адресов или ни одного — нет строки", () => {
    expect(singleAddress([place({ sourceTitle: "L", valueUsd: 1, address: EVM }), place({ sourceTitle: "L", valueUsd: 2, address: "0xother" })])).toBeUndefined();
    expect(singleAddress([place({ sourceTitle: "Bybit", valueUsd: 1 })])).toBeUndefined();
  });
});

describe("assetIdentityByKey", () => {
  it("ключ Актива в Источнике ведёт к строке разреза", () => {
    const row = assetRow({ identity: "base:USDT", places: [place({ sourceTitle: "Ethereum", valueUsd: 1 })] });
    expect(assetIdentityByKey([row]).get("ethereum:USDT")).toBe("base:USDT");
  });
});

describe("labelNudge", () => {
  it("все с ярлыками или Списка нет — подсказки нет", () => {
    expect(labelNudge([entry(EVM, "холодный")])).toBeUndefined();
    expect(labelNudge([])).toBeUndefined();
  });

  it("ни у одного нет", () => {
    expect(labelNudge([entry(EVM), entry("T1")])).toEqual({
      text: "Ни у одного Адреса нет ярлыка Кошелька.",
      link: "Дать ярлыки",
    });
  });

  it("согласуется с числом", () => {
    expect(labelNudge([entry(EVM), entry("T1", "торговый")])).toEqual({
      text: "У 1 Адреса нет ярлыка Кошелька.",
      link: "Дать ярлык",
    });
    expect(labelNudge([entry(EVM), entry("T1"), entry("T2", "x")])).toEqual({
      text: "У 2 Адресов нет ярлыка Кошелька.",
      link: "Дать ярлыки",
    });
  });
});

describe("entrySummary", () => {
  const rows = [
    addressRow({
      address: EVM.toLowerCase(),
      key: EVM.toLowerCase(),
      valueUsd: 1048.32,
      sources: [{ sourceId: "ethereum", title: "Ethereum", kind: "onchain", valueUsd: 1048.32 }],
    }),
    addressRow({ address: "UQBMgi", key: "UQBMgi", valueUsd: 5, sources: [] }),
  ];

  it("EVM-Адрес находится без учёта регистра", () => {
    expect(entrySummary(entry(EVM), rows)).toEqual({ valueUsd: 1048.32, sources: "Ethereum" });
  });

  it("bech32 в другом регистре — тот же Адрес", () => {
    const btc = [addressRow({ address: "bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq", key: "b", valueUsd: 9, sources: [] })];
    expect(entrySummary(entry("BC1QAR0SRRR7XFKVY5L643LYDNW9RE59GTZZWF5MDQ", undefined, "bitcoin"), btc)?.valueUsd).toBe(9);
  });

  it("findEntry находит Адрес Списка, записанный в Снимке иначе", () => {
    const listed = entry(EVM, undefined, "evm");
    expect(findEntry([listed], EVM.toLowerCase())).toBe(listed);
    expect(findEntry([listed], "0xother")).toBeUndefined();
  });
});
