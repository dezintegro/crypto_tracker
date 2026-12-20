import { describe, expect, it } from "vitest";
import {
  EMPTY_WATCHLIST,
  addAddress,
  checkAddress,
  detectFamilies,
  applyWatchlist,
  decodeWatchlist,
  encodeWatchlist,
  guessFamily,
  mergeWatchlists,
  relabel,
  removeAddress,
  setWallet,
  watchlistFromConfig,
} from "./watchlist";
import type { Family, WatchedEntry, Watchlist } from "./watchlist";
import { listSources } from "./sources";
import type { Config, Snapshot } from "./types";

/**
 * Шов: Список отслеживания — чистые функции над обычным значением.
 * Сети эти тесты не касаются вовсе.
 *
 * Адреса в тестах настоящие: проверка Адреса — это проверка контрольной
 * суммы, и выдуманная строка доказала бы только то, что она выдумана.
 */

/** vitalik.eth — запись в EIP-55 с верной контрольной суммой. */
const VITALIK = "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045";

describe("checkAddress", () => {
  it("принимает EVM-Адрес в любом регистре", () => {
    expect(checkAddress("evm", VITALIK).ok).toBe(true);
    expect(checkAddress("evm", VITALIK.toLowerCase()).ok).toBe(true);
  });

  it("отвергает EVM-Адрес с испорченной контрольной суммой EIP-55", () => {
    // Один символ переведён в другой регистр: длина и алфавит те же,
    // а контрольная сумма EIP-55 уже не сходится. Ровно так выглядит
    // опечатка в Адресе, скопированном не целиком.
    const broken = `0xD8dA6BF26964aF9D7eEd9e03E53415D37aA96045`;
    const result = checkAddress("evm", broken);
    expect(result.ok).toBe(false);
  });

  it("отвергает EVM-Адрес не той длины", () => {
    expect(checkAddress("evm", "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA960").ok).toBe(false);
  });

  it("принимает Адрес Tron в base58 и в hex с префиксом 41", () => {
    expect(checkAddress("tron", "TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t").ok).toBe(true);
    expect(checkAddress("tron", "41a614f803b6fd780986a42c78ec9c7f77e6ded13c").ok).toBe(true);
  });

  it("отвергает Адрес Tron в форме 0x — TronGrid отвечает на неё пустым состоянием", () => {
    const result = checkAddress("tron", VITALIK);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toContain("0x");
    }
  });

  it("отвергает Адрес Tron с испорченной контрольной суммой base58check", () => {
    expect(checkAddress("tron", "TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6u").ok).toBe(false);
  });

  it("принимает Адрес Solana из тридцати двух байт", () => {
    expect(checkAddress("solana", "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v").ok).toBe(true);
  });

  it("отвергает Адрес Solana, в котором не тридцать два байта", () => {
    expect(checkAddress("solana", "TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t").ok).toBe(false);
  });

  it("принимает Адрес TON в дружелюбной и в сырой форме", () => {
    expect(checkAddress("ton", "EQCxE6mUtQJKFnGfaROTKOt1lZbDiiX1kCixRv7Nw2Id_sDs").ok).toBe(true);
    expect(checkAddress("ton", "UQCxE6mUtQJKFnGfaROTKOt1lZbDiiX1kCixRv7Nw2Id_p0p").ok).toBe(true);
    expect(
      checkAddress("ton", "0:b113a994b5024a16719f69139328eb759596c38a25f59028b146fecdc3621dfe").ok,
    ).toBe(true);
  });

  it("отвергает Адрес TON с испорченной контрольной суммой", () => {
    expect(checkAddress("ton", "EQCxE6mUtQJKFnGfaROTKOt1lZbDiiX1kCixRv7Nw2Id_sDt").ok).toBe(false);
  });

  it("принимает Адреса Bitcoin: bech32, bech32m и base58check", () => {
    // Примеры из BIP-173 (P2WPKH и P2WSH) и BIP-341 (P2TR).
    expect(checkAddress("bitcoin", "bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4").ok).toBe(true);
    expect(
      checkAddress("bitcoin", "bc1qrp33g0q5c5txsp9arysrx4k6zdkfs4nce4xj0gdcccefvpysxf3qccfmv3").ok,
    ).toBe(true);
    expect(
      checkAddress("bitcoin", "bc1p5cyxnuxmeuwuvkwfem96lqzszd02n6xdcjrs20cac6yqjjwudpxqkedrcr").ok,
    ).toBe(true);
    // Адрес блока Genesis — P2PKH, и P2SH-Адрес из BIP-173.
    expect(checkAddress("bitcoin", "1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa").ok).toBe(true);
    expect(checkAddress("bitcoin", "3J98t1WpEZ73CNmQviecrnyiWrnqRhWNLy").ok).toBe(true);
  });

  it("принимает Адрес Bitcoin, записанный в верхнем регистре целиком", () => {
    expect(checkAddress("bitcoin", "BC1QW508D6QEJXTDG4Y5R3ZARVARY0C5XW7KV8F3T4").ok).toBe(true);
  });

  it("отвергает Адрес Bitcoin с испорченной контрольной суммой", () => {
    expect(checkAddress("bitcoin", "bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t5").ok).toBe(false);
    expect(checkAddress("bitcoin", "1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNb").ok).toBe(false);
  });

  it("отвергает Адрес Bitcoin в смешанном регистре: bech32 такого не допускает", () => {
    expect(checkAddress("bitcoin", "bc1QW508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4").ok).toBe(false);
  });

  it("отвергает Адрес Bitcoin чужой сети", () => {
    // tb1 — testnet. Читалка спрашивает mainnet, и такой Адрес дал бы
    // молчаливый ноль вместо средств.
    expect(checkAddress("bitcoin", "tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx").ok).toBe(false);
  });

  it("отвергает пустую запись", () => {
    expect(checkAddress("evm", "   ").ok).toBe(false);
  });

  it("не отвергает Адрес из-за пробелов по краям — их оставляет копирование", () => {
    const result = checkAddress("evm", `  ${VITALIK}\n`);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.address).toBe(VITALIK);
    }
  });
});

describe("detectFamilies", () => {
  it("узнаёт семейство по самой записи", () => {
    expect(detectFamilies(VITALIK)).toEqual(["evm"]);
    expect(detectFamilies("TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t")).toEqual(["tron"]);
    expect(detectFamilies("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v")).toEqual(["solana"]);
    expect(detectFamilies("EQCxE6mUtQJKFnGfaROTKOt1lZbDiiX1kCixRv7Nw2Id_sDs")).toEqual(["ton"]);
    expect(detectFamilies("bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4")).toEqual(["bitcoin"]);
  });

  it("не выбирает семейство за владельца, когда запись не подходит ни одному", () => {
    expect(detectFamilies("совсем не адрес")).toEqual([]);
  });
});

describe("правка Списка отслеживания", () => {
  const evm = { family: "evm", address: VITALIK } as const;

  it("заводит Адрес, не трогая прежний Список", () => {
    const before = EMPTY_WATCHLIST;
    const added = addAddress(before, { ...evm, wallet: "основной" });

    expect(added.ok).toBe(true);
    if (added.ok) {
      expect(added.list.entries).toEqual([{ family: "evm", address: VITALIK, wallet: "основной" }]);
    }
    expect(before.entries).toEqual([]);
  });

  it("не заводит нечитаемую запись и называет причину", () => {
    const added = addAddress(EMPTY_WATCHLIST, { family: "evm", address: "0xнет" });
    expect(added.ok).toBe(false);
  });

  it("не заводит один и тот же Адрес дважды — как бы он ни был записан", () => {
    const cases: Array<[Family, string, string]> = [
      // Регистр EVM — это контрольная сумма, а не другой Адрес.
      ["evm", VITALIK, VITALIK.toLowerCase()],
      // EQ и UQ — один Адрес TON, различается только флаг возврата.
      [
        "ton",
        "EQCxE6mUtQJKFnGfaROTKOt1lZbDiiX1kCixRv7Nw2Id_sDs",
        "UQCxE6mUtQJKFnGfaROTKOt1lZbDiiX1kCixRv7Nw2Id_p0p",
      ],
      // base58 и hex — одна и та же двадцать одна байта Tron.
      [
        "tron",
        "TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t",
        "41a614f803b6fd780986a42c78ec9c7f77e6ded13c",
      ],
    ];

    for (const [family, first, again] of cases) {
      const one = addAddress(EMPTY_WATCHLIST, { family, address: first });
      expect(one.ok).toBe(true);
      if (!one.ok) {
        continue;
      }
      const twice = addAddress(one.list, { family, address: again });
      expect(twice.ok).toBe(false);
      if (!twice.ok) {
        expect(twice.reason).toContain("уже");
      }
    }
  });

  it("убирает Адрес, записанный иначе, чем он был заведён", () => {
    const added = addAddress(EMPTY_WATCHLIST, evm);
    expect(added.ok).toBe(true);
    if (!added.ok) {
      return;
    }
    expect(removeAddress(added.list, "evm", VITALIK.toLowerCase()).entries).toEqual([]);
  });

  it("меняет ярлык Кошелька на месте, а пустой ярлык снимает вовсе", () => {
    const added = addAddress(EMPTY_WATCHLIST, { ...evm, wallet: "торговый" });
    expect(added.ok).toBe(true);
    if (!added.ok) {
      return;
    }
    expect(setWallet(added.list, "evm", VITALIK, "холодный").entries[0]?.wallet).toBe("холодный");
    expect(setWallet(added.list, "evm", VITALIK, "  ").entries[0]?.wallet).toBeUndefined();
  });

  it("держит порядок, в котором Адреса заводились", () => {
    const first = addAddress(EMPTY_WATCHLIST, evm);
    expect(first.ok).toBe(true);
    if (!first.ok) {
      return;
    }
    const second = addAddress(first.list, {
      family: "bitcoin",
      address: "bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4",
    });
    expect(second.ok).toBe(true);
    if (second.ok) {
      expect(second.list.entries.map((entry) => entry.family)).toEqual(["evm", "bitcoin"]);
    }
  });
});

/** Минимальная база: Сети и состав Активов — техническая настройка, она из файла. */
const baseConfig: Config = {
  evmAddresses: [],
  networks: [
    {
      id: "ethereum",
      title: "Ethereum",
      rpcUrl: "https://ethereum-rpc.publicnode.com",
      nativeAsset: {
        key: "coin:ethereum",
        symbol: "ETH",
        decimals: 18,
        stable: false,
        price: { kind: "coin", id: "ethereum" },
      },
      tokens: [],
    },
  ],
  manualHoldings: [{ id: "manual-1", source: "Наличные", kind: "usd", amount: "100" }],
  stableSymbols: ["USDC"],
};

function listOf(entries: WatchedEntry[]): Watchlist {
  return { entries };
}

describe("applyWatchlist", () => {
  it("раскладывает Адреса Списка по семействам, не трогая техническую настройку", () => {
    const applied = applyWatchlist(
      baseConfig,
      listOf([
        { family: "evm", address: VITALIK, wallet: "основной" },
        { family: "bitcoin", address: "bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4" },
        { family: "tron", address: "TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t" },
        { family: "solana", address: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v" },
        { family: "ton", address: "EQCxE6mUtQJKFnGfaROTKOt1lZbDiiX1kCixRv7Nw2Id_sDs" },
      ]),
    );

    expect(applied.evmAddresses).toEqual([{ address: VITALIK, wallet: "основной" }]);
    expect(applied.bitcoinAddresses).toHaveLength(1);
    expect(applied.tronAddresses).toHaveLength(1);
    expect(applied.solanaAddresses).toHaveLength(1);
    expect(applied.tonAddresses).toHaveLength(1);
    // Сети, узлы, состав Активов и ручные остатки — из конфигурации, не из Списка.
    expect(applied.networks).toBe(baseConfig.networks);
    expect(applied.manualHoldings).toBe(baseConfig.manualHoldings);
  });

  it("пустое семейство — это выключенный Источник, а не недоступный", () => {
    const applied = applyWatchlist(baseConfig, listOf([{ family: "evm", address: VITALIK }]));
    const ids = listSources(applied).map((source) => source.id);

    // Bitcoin, Tron, Solana и TON в Списке не объявлены: их Источников нет
    // вовсе, значит и в число не ответивших они попасть не могут.
    expect(ids).toContain("ethereum");
    expect(ids).not.toContain("bitcoin");
    expect(ids).not.toContain("tron");
  });

  it("спрашивает перп-дексы по отмеченным Адресам, а без отметок — по всем EVM", () => {
    const entries: WatchedEntry[] = [
      { family: "evm", address: VITALIK },
      { family: "evm", address: "0x0000000000000000000000000000000000000001", perp: true },
    ];
    expect(applyWatchlist(baseConfig, listOf(entries)).perpDexes?.addresses).toEqual([
      "0x0000000000000000000000000000000000000001",
    ]);

    const noMarks = entries.map(({ perp: _perp, ...entry }) => entry);
    expect(
      applyWatchlist(baseConfig, listOf(noMarks)).perpDexes?.addresses,
    ).toBeUndefined();
  });

  it("какие перп-дексы читать, решает техническая настройка, а не Список", () => {
    // Перп-дексы — как Сети: Список говорит, по каким Адресам спрашивать,
    // а набор площадок приходит из файла (по умолчанию — все).
    const applied = applyWatchlist(
      { ...baseConfig, perpDexes: { hyperliquid: true, lighter: false, "lighter-rh": true } },
      listOf([{ family: "evm", address: VITALIK }]),
    );
    const ids = listSources(applied).map((source) => source.id);

    expect(ids).toContain("hyperliquid");
    expect(ids).toContain("lighter-rh");
    expect(ids).not.toContain("lighter");
  });
});

describe("watchlistFromConfig", () => {
  it("не берёт в зерно один Адрес дважды, записанный по-разному", () => {
    // Зерно — единственный путь, минующий проверку при заведении вручную.
    // Повтор в нём доезжает до Источников и удваивает деньги при чистой
    // Полноте, поэтому правило «Адрес уже объявлен» должно работать и здесь.
    const seeded = watchlistFromConfig({
      evmAddresses: [
        { address: "0x1111111111111111111111111111111111111111", wallet: "холодный" },
        { address: "0x1111111111111111111111111111111111111111".toUpperCase().replace("0X", "0x") },
      ],
      tronAddresses: [
        { address: "TMuA6YqfCeX8EhbfYEg5y7S4DqzSJireY9" },
        { address: "4182dd6b9966724ae2fdc79b416c7588da67ff1b35" },
      ],
      networks: [],
    });

    expect(seeded.entries.map((entry) => entry.family)).toEqual(["evm", "tron"]);
    // Побеждает первая запись: у неё ярлык, и она объявлена раньше.
    expect(seeded.entries[0]!.wallet).toBe("холодный");
  });

  it("берёт из файла Адреса всех семейств вместе с ярлыками и перп-дексами", () => {
    const seeded = watchlistFromConfig({
      ...baseConfig,
      evmAddresses: [{ address: VITALIK, wallet: "основной" }],
      tonAddresses: [{ address: "EQCxE6mUtQJKFnGfaROTKOt1lZbDiiX1kCixRv7Nw2Id_sDs" }],
      perpDexes: { hyperliquid: true, lighter: false, addresses: [VITALIK] },
    });

    expect(seeded.entries).toEqual([
      { family: "evm", address: VITALIK, wallet: "основной", perp: true },
      { family: "ton", address: "EQCxE6mUtQJKFnGfaROTKOt1lZbDiiX1kCixRv7Nw2Id_sDs" },
    ]);
    // Набор площадок — техническая настройка: в Список он не переезжает.
    expect(seeded).not.toHaveProperty("perpDexes");
  });

  it("подхватывает Адрес перп-декса, не объявленный среди EVM-Адресов", () => {
    // Счёт на перп-дексе бывает привязан к Адресу, на котором он-чейн ничего
    // не лежит: потерять его при переезде значило бы потерять деньги.
    const seeded = watchlistFromConfig({
      ...baseConfig,
      evmAddresses: [],
      perpDexes: { lighter: true, addresses: [VITALIK] },
    });
    expect(seeded.entries).toEqual([{ family: "evm", address: VITALIK, perp: true }]);
  });

  it("зерно из файла даёт ту же конфигурацию, из которой оно взято", () => {
    const fromFile: Config = {
      ...baseConfig,
      evmAddresses: [{ address: VITALIK, wallet: "основной" }],
      bitcoinAddresses: [{ address: "bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4" }],
      perpDexes: { hyperliquid: true, lighter: true },
    };
    const applied = applyWatchlist(fromFile, watchlistFromConfig(fromFile));

    expect(applied.evmAddresses).toEqual(fromFile.evmAddresses);
    expect(applied.bitcoinAddresses).toEqual(fromFile.bitcoinAddresses);
    expect(listSources(applied).map((source) => source.id)).toEqual(
      listSources(fromFile).map((source) => source.id),
    );
  });
});

describe("хранение Списка", () => {
  const list = listOf(
    [
      { family: "evm", address: VITALIK, wallet: "основной", perp: true },
      { family: "ton", address: "EQCxE6mUtQJKFnGfaROTKOt1lZbDiiX1kCixRv7Nw2Id_sDs" },
    ],
  );

  it("переживает запись и чтение без потерь", () => {
    expect(decodeWatchlist(encodeWatchlist(list))?.list).toEqual(list);
  });

  it("не выдаёт мусор за Список", () => {
    expect(decodeWatchlist("не json")).toBeUndefined();
    expect(decodeWatchlist("[]")).toBeUndefined();
    expect(decodeWatchlist("null")).toBeUndefined();
  });

  it("говорит, что из хранилища не удалось прочитать, вместо тихой потери Адреса", () => {
    const stored = JSON.stringify({
      entries: [
        { family: "evm", address: VITALIK },
        { family: "полкадот", address: "1FRMM8..." },
        { family: "evm" },
      ],
      perpDexes: { hyperliquid: false, lighter: false },
    });
    const decoded = decodeWatchlist(stored);

    expect(decoded?.list.entries).toEqual([{ family: "evm", address: VITALIK }]);
    expect(decoded?.dropped).toHaveLength(2);
  });
});

describe("relabel", () => {
  const holding = {
    sourceId: "ethereum",
    sourceTitle: "Ethereum",
    sourceKind: "onchain" as const,
    asset: baseConfig.networks[0]!.nativeAsset,
    amount: 1_000_000_000_000_000_000n,
    priceUsd: 2_000,
    valueUsd: 2_000,
  };
  const snapshot: Snapshot = {
    at: new Date("2026-08-30T10:00:00Z"),
    holdings: [
      { ...holding, address: VITALIK.toLowerCase(), wallet: "старое имя" },
      { ...holding, sourceId: "bybit", sourceTitle: "Bybit", sourceKind: "exchange" },
    ],
    totalValueUsd: 4_000,
    unavailableSources: [],
    unpricedAssets: [], venuePricedAssets: [], priceFailures: [],
  };

  it("подписывает Холдинги ярлыками из Списка, не трогая ни сумму, ни Полноту", () => {
    const renamed = relabel(snapshot, listOf([{ family: "evm", address: VITALIK, wallet: "холодный" }]));

    expect(renamed.holdings[0]?.wallet).toBe("холодный");
    expect(renamed.totalValueUsd).toBe(snapshot.totalValueUsd);
    expect(renamed.unavailableSources).toEqual([]);
    expect(renamed.holdings[0]?.amount).toBe(snapshot.holdings[0]?.amount);
  });

  it("снимает ярлык, которого в Списке больше нет", () => {
    const renamed = relabel(snapshot, listOf([{ family: "evm", address: VITALIK }]));
    expect(renamed.holdings[0]?.wallet).toBeUndefined();
  });

  it("не трогает Холдинги без Адреса — у биржи Адреса нет вовсе", () => {
    const renamed = relabel(snapshot, listOf([]));
    expect(renamed.holdings[1]).toBe(snapshot.holdings[1]);
  });
});

describe("guessFamily", () => {
  it("узнаёт форму записи даже там, где контрольная сумма не сходится", () => {
    // Ради этого догадка и нужна: об опечатке в Адресе Tron надо сказать
    // про Tron, а не про то, что «EVM-Адрес — это 0x и сорок цифр».
    expect(guessFamily("TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6u")).toBe("tron");
    expect(guessFamily("bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t5")).toBe("bitcoin");
    expect(guessFamily("EQCxE6mUtQJKFnGfaROTKOt1lZbDiiX1kCixRv7Nw2Id_sDt")).toBe("ton");
    expect(guessFamily("0xничего")).toBe("evm");
    expect(guessFamily("1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNb")).toBe("bitcoin");
    expect(guessFamily("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1w")).toBe("solana");
  });

  it("молчит там, где догадываться не о чем", () => {
    expect(guessFamily("")).toBeUndefined();
    expect(guessFamily("совсем не адрес")).toBeUndefined();
  });
});

describe("mergeWatchlists", () => {
  const copy = listOf([
    { family: "evm", address: VITALIK, wallet: "основной" },
    { family: "bitcoin", address: "bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4" },
  ]);

  it("доклеивает копию к текущему Списку, а не заменяет его", () => {
    // Копия обычно старше: замена стёрла бы Адреса, заведённые после неё.
    const current = listOf([{ family: "tron", address: "TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t" }]);
    const merged = mergeWatchlists(current, copy);

    expect(merged.list.entries.map((entry) => entry.family)).toEqual(["tron", "evm", "bitcoin"]);
    expect(merged.added).toBe(2);
    expect(merged.known).toBe(0);
  });

  it("не удваивает Адрес, который уже есть, — даже записанный иначе", () => {
    const current = listOf([{ family: "evm", address: VITALIK.toLowerCase() }]);
    const merged = mergeWatchlists(current, copy);

    expect(merged.list.entries).toHaveLength(2);
    expect(merged.added).toBe(1);
    expect(merged.known).toBe(1);
  });

  it("не роняет всю копию из-за одной нечитаемой записи", () => {
    const broken = listOf([{ family: "evm", address: "0xмусор" }, ...copy.entries]);
    const merged = mergeWatchlists(EMPTY_WATCHLIST, broken);

    expect(merged.added).toBe(2);
    expect(merged.known).toBe(1);
  });
});

describe("Список, сохранённый с галочками перп-дексов", () => {
  // До того как перп-дексы стали читаться всегда, Список хранил их флаги.
  // Такой Список открывается целиком, флаги просто больше ничего не значат.
  const stored = JSON.stringify({
    entries: [{ family: "evm", address: VITALIK, perp: true }],
    perpDexes: { hyperliquid: false, lighter: true, "lighter-rh": false },
  });

  it("читается без потерь Адресов", () => {
    const decoded = decodeWatchlist(stored);
    expect(decoded?.list).toEqual({ entries: [{ family: "evm", address: VITALIK, perp: true }] });
    expect(decoded?.dropped).toEqual([]);
  });

  it("не выключает перп-декс, галочку которого когда-то сняли", () => {
    const decoded = decodeWatchlist(stored)!;
    const applied = applyWatchlist(
      { ...baseConfig, perpDexes: { hyperliquid: true, lighter: true, "lighter-rh": true } },
      decoded.list,
    );
    expect(listSources(applied).map((source) => source.id)).toContain("hyperliquid");
  });

  it("сохраняется уже без флагов", () => {
    expect(encodeWatchlist(decodeWatchlist(stored)!.list)).not.toContain("perpDexes");
  });
});
