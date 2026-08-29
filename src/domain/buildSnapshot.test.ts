import { describe, expect, it } from "vitest";
import { encodeFunctionResult, parseAbi } from "viem";
import { buildSnapshot, createPriceCache } from "./buildSnapshot";
import { HttpError } from "./httpError";
import type { Config, NetworkConfig, TokenAsset, Transport } from "./types";

const ethereum: NetworkConfig = {
  id: "ethereum",
  title: "Ethereum",
  rpcUrl: "https://ethereum-rpc.publicnode.com",
  nativeAsset: {
    key: "ethereum:native",
    symbol: "ETH",
    decimals: 18,
    stable: false,
    price: { kind: "coin", id: "ethereum" },
  },
  tokens: [],
};

const polygon: NetworkConfig = {
  id: "polygon",
  title: "Polygon",
  rpcUrl: "https://polygon-bor-rpc.publicnode.com",
  nativeAsset: {
    key: "polygon:native",
    symbol: "POL",
    decimals: 18,
    stable: false,
    price: { kind: "coin", id: "polygon-ecosystem-token" },
  },
  tokens: [],
};

/** Ретраи без ожидания: тесты не должны платить за нарастающую задержку. */
const noWait = { attempts: 2, sleep: async () => {} };

const config: Config = {
  evmAddress: "0x1111111111111111111111111111111111111111",
  networks: [ethereum],
};

const PRICES = "api.coingecko.com";

const erc20Abi = parseAbi(["function balanceOf(address owner) view returns (uint256)"]);
const multicall3Abi = parseAbi([
  "struct Call3 { address target; bool allowFailure; bytes callData; }",
  "struct Result { bool success; bytes returnData; }",
  "function aggregate3(Call3[] calls) payable returns (Result[] returnData)",
]);

type Route = unknown | (() => unknown);

/**
 * Фейковый transport: подбирает ответ по вхождению подстроки в адрес запроса.
 * Ответ-функция позволяет менять его между обращениями, `log` — считать обращения.
 */
function fakeTransport(routes: Record<string, Route>, log?: string[]): Transport {
  return async (url) => {
    log?.push(url);
    const key = Object.keys(routes).find((candidate) => url.includes(candidate));
    if (key === undefined) {
      throw new Error(`Фейковый transport не знает адреса: ${url}`);
    }
    const route = routes[key];
    return typeof route === "function" ? (route as () => unknown)() : route;
  };
}

describe("buildSnapshot", () => {
  it("оценивает нативную монету Адреса в Базовой валюте", async () => {
    const snapshot = await buildSnapshot(
      config,
      fakeTransport({
        // 1.5 ETH в wei
        "ethereum-rpc.publicnode.com": { result: "0x14d1120d7b160000" },
        [PRICES]: { ethereum: { usd: 2000 } },
      }),
    );

    expect(snapshot.holdings).toHaveLength(1);
    const holding = snapshot.holdings[0]!;
    expect(holding.asset.symbol).toBe("ETH");
    expect(holding.sourceId).toBe("ethereum");
    expect(holding.valueUsd).toBe(3000);
  });

  it("складывает стоимости Холдингов в общую стоимость Портфеля", async () => {
    const snapshot = await buildSnapshot(
      { evmAddress: config.evmAddress, networks: [ethereum, polygon] },
      fakeTransport({
        // 1.5 ETH по $2000 = $3000
        "ethereum-rpc.publicnode.com": { result: "0x14d1120d7b160000" },
        // 100 POL по $0.5 = $50
        "polygon-bor-rpc.publicnode.com": { result: "0x56bc75e2d63100000" },
        [PRICES]: { ethereum: { usd: 2000 }, "polygon-ecosystem-token": { usd: 0.5 } },
      }),
    );

    expect(snapshot.totalValueUsd).toBe(3050);
  });

  it("сохраняет количество в восемнадцати знаках без потери точности", async () => {
    const snapshot = await buildSnapshot(
      config,
      fakeTransport({
        // 1234567890123456789 wei: приведение к числу с плавающей точкой дало бы ...800
        "ethereum-rpc.publicnode.com": { result: "0x112210f47de98115" },
        [PRICES]: { ethereum: { usd: 2000 } },
      }),
    );

    expect(snapshot.holdings[0]!.amount).toBe(1234567890123456789n);
  });

  it("проставляет Снимку момент сборки", async () => {
    const now = new Date("2026-01-01T00:00:00Z");

    const snapshot = await buildSnapshot(
      config,
      fakeTransport({
        "ethereum-rpc.publicnode.com": { result: "0x14d1120d7b160000" },
        [PRICES]: { ethereum: { usd: 2000 } },
      }),
      { now: () => now },
    );

    expect(snapshot.at).toEqual(now);
  });

  describe("цены", () => {
    it("запрашивает цены всех нативных монет одним обращением", async () => {
      const requests: string[] = [];

      await buildSnapshot(
        { evmAddress: config.evmAddress, networks: [ethereum, polygon] },
        fakeTransport(
          {
            "ethereum-rpc.publicnode.com": { result: "0x14d1120d7b160000" },
            "polygon-bor-rpc.publicnode.com": { result: "0x56bc75e2d63100000" },
            [PRICES]: { ethereum: { usd: 2000 }, "polygon-ecosystem-token": { usd: 0.5 } },
          },
          requests,
        ),
      );

      expect(requests.filter((url) => url.includes(PRICES))).toHaveLength(1);
    });

    it("не запрашивает цену повторно в пределах минуты", async () => {
      const requests: string[] = [];
      const transport = fakeTransport(
        {
          "ethereum-rpc.publicnode.com": { result: "0x14d1120d7b160000" },
          [PRICES]: { ethereum: { usd: 2000 } },
        },
        requests,
      );
      const priceCache = createPriceCache();
      let now = new Date("2026-01-01T00:00:00Z");

      await buildSnapshot(config, transport, { now: () => now, priceCache });
      now = new Date("2026-01-01T00:00:30Z");
      await buildSnapshot(config, transport, { now: () => now, priceCache });

      expect(requests.filter((url) => url.includes(PRICES))).toHaveLength(1);
    });

    it("запрашивает цену заново, когда кэш устарел", async () => {
      const requests: string[] = [];
      const transport = fakeTransport(
        {
          "ethereum-rpc.publicnode.com": { result: "0x14d1120d7b160000" },
          [PRICES]: { ethereum: { usd: 2000 } },
        },
        requests,
      );
      const priceCache = createPriceCache();
      let now = new Date("2026-01-01T00:00:00Z");

      await buildSnapshot(config, transport, { now: () => now, priceCache });
      now = new Date("2026-01-01T00:01:01Z");
      await buildSnapshot(config, transport, { now: () => now, priceCache });

      expect(requests.filter((url) => url.includes(PRICES))).toHaveLength(2);
    });

    it("не запоминает отсутствие цены как цену", async () => {
      let priceKnown = false;
      const transport = fakeTransport({
        "ethereum-rpc.publicnode.com": { result: "0x14d1120d7b160000" },
        [PRICES]: () => (priceKnown ? { ethereum: { usd: 2000 } } : {}),
      });
      const priceCache = createPriceCache();
      const now = new Date("2026-01-01T00:00:00Z");

      const withoutPrice = await buildSnapshot(config, transport, { now: () => now, priceCache });
      expect(withoutPrice.holdings[0]!.valueUsd).toBeUndefined();

      priceKnown = true;
      const withPrice = await buildSnapshot(config, transport, { now: () => now, priceCache });
      expect(withPrice.holdings[0]!.valueUsd).toBe(3000);
    });
  });
});

describe("Полнота", () => {
  const bothNetworks = { evmAddress: config.evmAddress, networks: [ethereum, polygon] };

  it("считает данные полными, когда все Источники ответили", async () => {
    const snapshot = await buildSnapshot(
      bothNetworks,
      fakeTransport({
        "ethereum-rpc.publicnode.com": { result: "0x14d1120d7b160000" },
        "polygon-bor-rpc.publicnode.com": { result: "0x56bc75e2d63100000" },
        [PRICES]: { ethereum: { usd: 2000 }, "polygon-ecosystem-token": { usd: 0.5 } },
      }),
      noWait,
    );

    expect(snapshot.unavailableSources).toEqual([]);
  });

  it("не отменяет остальные Источники, когда один не ответил", async () => {
    const snapshot = await buildSnapshot(
      bothNetworks,
      fakeTransport({
        "ethereum-rpc.publicnode.com": { result: "0x14d1120d7b160000" },
        "polygon-bor-rpc.publicnode.com": () => {
          throw new Error("узел недоступен");
        },
        [PRICES]: { ethereum: { usd: 2000 } },
      }),
      noWait,
    );

    expect(snapshot.holdings).toHaveLength(1);
    expect(snapshot.totalValueUsd).toBe(3000);
    expect(snapshot.unavailableSources).toHaveLength(1);
    expect(snapshot.unavailableSources[0]!.sourceId).toBe("polygon");
    expect(snapshot.unavailableSources[0]!.title).toBe("Polygon");
  });

  it("считает Источник доступным, если он ответил со второй попытки", async () => {
    let attempts = 0;
    const snapshot = await buildSnapshot(
      config,
      fakeTransport({
        "ethereum-rpc.publicnode.com": () => {
          attempts += 1;
          if (attempts === 1) {
            throw new Error("разовый таймаут");
          }
          return { result: "0x14d1120d7b160000" };
        },
        [PRICES]: { ethereum: { usd: 2000 } },
      }),
      noWait,
    );

    expect(attempts).toBe(2);
    expect(snapshot.unavailableSources).toEqual([]);
    expect(snapshot.totalValueUsd).toBe(3000);
  });

  it("перечисляет Источник, не ответивший после всех попыток", async () => {
    let attempts = 0;
    const snapshot = await buildSnapshot(
      config,
      fakeTransport({
        "ethereum-rpc.publicnode.com": () => {
          attempts += 1;
          throw new Error("узел недоступен");
        },
        [PRICES]: { ethereum: { usd: 2000 } },
      }),
      noWait,
    );

    expect(attempts).toBe(2);
    expect(snapshot.holdings).toEqual([]);
    expect(snapshot.unavailableSources).toHaveLength(1);
  });

  it("не подвешивает сборку на зависшем Источнике", async () => {
    const snapshot = await buildSnapshot(
      bothNetworks,
      fakeTransport({
        "ethereum-rpc.publicnode.com": { result: "0x14d1120d7b160000" },
        "polygon-bor-rpc.publicnode.com": () => new Promise(() => {}),
        [PRICES]: { ethereum: { usd: 2000 } },
      }),
      { attempts: 1, sleep: async () => {}, deadlineMs: 20 },
    );

    expect(snapshot.holdings).toHaveLength(1);
    expect(snapshot.unavailableSources.map((source) => source.sourceId)).toEqual(["polygon"]);
  });

  it("не считает Источник недоступным, если недоступен только источник цен", async () => {
    const snapshot = await buildSnapshot(
      config,
      fakeTransport({
        "ethereum-rpc.publicnode.com": { result: "0x14d1120d7b160000" },
        [PRICES]: () => {
          throw new Error("CoinGecko недоступен");
        },
      }),
      noWait,
    );

    expect(snapshot.unavailableSources).toEqual([]);
    expect(snapshot.holdings).toHaveLength(1);
    expect(snapshot.holdings[0]!.valueUsd).toBeUndefined();
  });

  it("перечисляет Активы, оставшиеся без цены", async () => {
    const snapshot = await buildSnapshot(
      config,
      fakeTransport({
        "ethereum-rpc.publicnode.com": { result: "0x14d1120d7b160000" },
        [PRICES]: () => {
          throw new Error("429");
        },
      }),
      noWait,
    );

    expect(snapshot.unpricedAssets).toEqual(["ETH"]);
    expect(snapshot.totalValueUsd).toBe(0);
  });

  it("не перечисляет Активы без цены, когда цены известны", async () => {
    const snapshot = await buildSnapshot(
      config,
      fakeTransport({
        "ethereum-rpc.publicnode.com": { result: "0x14d1120d7b160000" },
        [PRICES]: { ethereum: { usd: 2000 } },
      }),
      noWait,
    );

    expect(snapshot.unpricedAssets).toEqual([]);
  });
});

describe("токены Сети", () => {
  const usdt: TokenAsset = {
    key: "ethereum:0xdac17f958d2ee523a2206206994597c13d831ec7",
    symbol: "USDT",
    decimals: 6,
    stable: true,
    price: { kind: "contract", platform: "ethereum", contract: "0xdAC17F958D2ee523a2206206994597C13D831ec7" },
    contract: "0xdAC17F958D2ee523a2206206994597C13D831ec7",
  };

  const usdc: TokenAsset = {
    key: "ethereum:0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48",
    symbol: "USDC",
    decimals: 6,
    stable: true,
    price: { kind: "contract", platform: "ethereum", contract: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48" },
    contract: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48",
  };

  const withTokens: Config = {
    evmAddress: config.evmAddress,
    networks: [{ ...ethereum, tokens: [usdt, usdc] }],
  };

  /** Ответ мультиколла собираем теми же кодировщиками, что и запрос. */
  function multicallResponse(amounts: (bigint | null)[]): { result: string } {
    return {
      result: encodeFunctionResult({
        abi: multicall3Abi,
        functionName: "aggregate3",
        result: amounts.map((amount) => ({
          success: amount !== null,
          returnData:
            amount === null
              ? "0x"
              : encodeFunctionResult({ abi: erc20Abi, functionName: "balanceOf", result: amount }),
        })),
      }),
    };
  }

  /** Различает eth_getBalance и eth_call к одному и тому же узлу. */
  function evmTransport(nativeWei: string, tokenAmounts: (bigint | null)[]): Transport {
    return async (url, init) => {
      if (url.includes("api.coingecko.com")) {
        return url.includes("token_price")
          ? {
              "0xdac17f958d2ee523a2206206994597c13d831ec7": { usd: 1 },
              "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48": { usd: 1 },
            }
          : { ethereum: { usd: 2000 } };
      }
      const body = JSON.parse(init!.body!) as { method: string };
      return body.method === "eth_getBalance"
        ? { result: nativeWei }
        : multicallResponse(tokenAmounts);
    };
  }

  it("читает токены Сети и оценивает их в Базовой валюте", async () => {
    // 1.5 ETH по $2000, 250 USDT и 1000 USDC по $1 => 3000 + 250 + 1000
    const snapshot = await buildSnapshot(
      withTokens,
      evmTransport("0x14d1120d7b160000", [250_000_000n, 1_000_000_000n]),
      noWait,
    );

    expect(snapshot.holdings.map((holding) => holding.asset.symbol)).toEqual([
      "ETH",
      "USDT",
      "USDC",
    ]);
    expect(snapshot.totalValueUsd).toBe(4250);
    expect(snapshot.unavailableSources).toEqual([]);
  });

  it("не показывает Актив с нулевым остатком", async () => {
    const snapshot = await buildSnapshot(
      withTokens,
      evmTransport("0x14d1120d7b160000", [0n, 1_000_000_000n]),
      noWait,
    );

    expect(snapshot.holdings.map((holding) => holding.asset.symbol)).toEqual(["ETH", "USDC"]);
  });

  it("не выдаёт непрочитанный Актив за нулевой остаток", async () => {
    const snapshot = await buildSnapshot(
      withTokens,
      evmTransport("0x14d1120d7b160000", [null, 1_000_000_000n]),
      noWait,
    );

    expect(snapshot.holdings).toEqual([]);
    expect(snapshot.unavailableSources).toHaveLength(1);
    expect(snapshot.unavailableSources[0]!.reason).toContain("USDT");
  });

  it("не опрашивает выключенную Сеть", async () => {
    const requests: string[] = [];
    const snapshot = await buildSnapshot(
      {
        evmAddress: config.evmAddress,
        networks: [{ ...ethereum, enabled: false }, polygon],
      },
      fakeTransport(
        {
          "polygon-bor-rpc.publicnode.com": { result: "0x56bc75e2d63100000" },
          [PRICES]: { "polygon-ecosystem-token": { usd: 0.5 } },
        },
        requests,
      ),
      noWait,
    );

    expect(requests.some((url) => url.includes("ethereum-rpc"))).toBe(false);
    expect(snapshot.totalValueUsd).toBe(50);
  });
});

describe("Bybit ручным вводом", () => {
  const withBybit: Config = {
    evmAddress: config.evmAddress,
    networks: [ethereum],
    bybitHoldingUsd: 500,
  };

  /** Любое обращение к сети — уже провал: этот Источник не спрашивает ничего. */
  const forbiddenTransport: Transport = async (url) => {
    throw new Error(`Запрос не должен был выполняться: ${url}`);
  };

  it("включает вписанный остаток в общую стоимость Портфеля", async () => {
    const snapshot = await buildSnapshot(
      withBybit,
      fakeTransport({
        "ethereum-rpc.publicnode.com": { result: "0x14d1120d7b160000" },
        [PRICES]: { ethereum: { usd: 2000 } },
      }),
      noWait,
    );

    // 1.5 ETH по $2000 плюс $500 на бирже
    expect(snapshot.totalValueUsd).toBe(3500);
    expect(snapshot.unavailableSources).toEqual([]);
    expect(snapshot.unpricedAssets).toEqual([]);
  });

  it("не выполняет ни одного запроса ради остатка на бирже", async () => {
    const requests: string[] = [];
    const countingTransport: Transport = async (url) => {
      requests.push(url);
      return forbiddenTransport(url);
    };

    const snapshot = await buildSnapshot(
      { evmAddress: config.evmAddress, networks: [], bybitHoldingUsd: 500 },
      countingTransport,
      noWait,
    );

    // Ни балансов, ни цены: цена доллара известна без запроса.
    expect(requests).toEqual([]);
    expect(snapshot.totalValueUsd).toBe(500);
    expect(snapshot.unavailableSources).toEqual([]);
  });

  it("даёт Холдингу вид Источника «биржа» и оставляет его без Адреса", async () => {
    const snapshot = await buildSnapshot(
      { evmAddress: config.evmAddress, networks: [], bybitHoldingUsd: 500 },
      forbiddenTransport,
      noWait,
    );

    expect(snapshot.holdings).toHaveLength(1);
    const holding = snapshot.holdings[0]!;
    expect(holding.sourceId).toBe("bybit");
    expect(holding.sourceKind).toBe("exchange");
    expect(holding.address).toBeUndefined();
  });

  it("не теряет центы вписанного остатка", async () => {
    const snapshot = await buildSnapshot(
      { evmAddress: config.evmAddress, networks: [], bybitHoldingUsd: 1234.56 },
      forbiddenTransport,
      noWait,
    );

    expect(snapshot.holdings[0]!.amount).toBe(123_456n);
    expect(snapshot.totalValueUsd).toBe(1234.56);
  });

  it("не делает Снимок неполным, когда остаток не задан", async () => {
    const snapshot = await buildSnapshot(
      config,
      fakeTransport({
        "ethereum-rpc.publicnode.com": { result: "0x14d1120d7b160000" },
        [PRICES]: { ethereum: { usd: 2000 } },
      }),
      noWait,
    );

    expect(snapshot.unavailableSources).toEqual([]);
    expect(snapshot.holdings.map((holding) => holding.sourceId)).toEqual(["ethereum"]);
    expect(snapshot.totalValueUsd).toBe(3000);
  });

  it("считает нулевой остаток успехом с нулём Холдингов, а не недоступным Источником", async () => {
    const snapshot = await buildSnapshot(
      { evmAddress: config.evmAddress, networks: [], bybitHoldingUsd: 0 },
      forbiddenTransport,
      noWait,
    );

    expect(snapshot.holdings).toEqual([]);
    expect(snapshot.unavailableSources).toEqual([]);
    expect(snapshot.totalValueUsd).toBe(0);
  });
});

describe("Bitcoin", () => {
  const BLOCKSTREAM = "blockstream.info";
  const bitcoinAddress = "bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4";

  /** Ответ blockstream: остатка отдельным полем нет, есть четыре суммы в сатоши. */
  function addressStats(sums: {
    chainFunded: number;
    chainSpent: number;
    mempoolFunded?: number;
    mempoolSpent?: number;
  }) {
    return {
      address: bitcoinAddress,
      chain_stats: {
        funded_txo_sum: sums.chainFunded,
        spent_txo_sum: sums.chainSpent,
        tx_count: 2,
      },
      mempool_stats: {
        funded_txo_sum: sums.mempoolFunded ?? 0,
        spent_txo_sum: sums.mempoolSpent ?? 0,
        tx_count: 0,
      },
    };
  }

  /** Только Bitcoin: EVM-Сети здесь ничего не проверяют. */
  const onlyBitcoin: Config = {
    evmAddress: config.evmAddress,
    networks: [],
    bitcoinAddress,
  };

  it("считает остаток Адреса как разницу полученного и потраченного", async () => {
    const snapshot = await buildSnapshot(
      onlyBitcoin,
      fakeTransport({
        // 2.5 BTC получено, 1 BTC потрачено => 1.5 BTC
        [BLOCKSTREAM]: addressStats({ chainFunded: 250_000_000, chainSpent: 100_000_000 }),
        [PRICES]: { bitcoin: { usd: 50_000 } },
      }),
      noWait,
    );

    expect(snapshot.holdings).toHaveLength(1);
    const holding = snapshot.holdings[0]!;
    expect(holding.asset.symbol).toBe("BTC");
    expect(holding.amount).toBe(150_000_000n);
    expect(holding.valueUsd).toBe(75_000);
    expect(snapshot.unavailableSources).toEqual([]);
  });

  it("включает в остаток неподтверждённые поступления", async () => {
    const snapshot = await buildSnapshot(
      onlyBitcoin,
      fakeTransport({
        // 1.5 BTC подтверждённых плюс 0.3 BTC, пришедших и ещё не потраченных
        [BLOCKSTREAM]: addressStats({
          chainFunded: 250_000_000,
          chainSpent: 100_000_000,
          mempoolFunded: 50_000_000,
          mempoolSpent: 20_000_000,
        }),
        [PRICES]: { bitcoin: { usd: 50_000 } },
      }),
      noWait,
    );

    expect(snapshot.holdings[0]!.amount).toBe(180_000_000n);
    expect(snapshot.totalValueUsd).toBe(90_000);
  });

  it("даёт Холдингу вид Источника «он-чейн» и отслеживаемый Адрес", async () => {
    const snapshot = await buildSnapshot(
      onlyBitcoin,
      fakeTransport({
        [BLOCKSTREAM]: addressStats({ chainFunded: 1, chainSpent: 0 }),
        [PRICES]: { bitcoin: { usd: 50_000 } },
      }),
      noWait,
    );

    const holding = snapshot.holdings[0]!;
    expect(holding.sourceId).toBe("bitcoin");
    expect(holding.sourceKind).toBe("onchain");
    expect(holding.address).toBe(bitcoinAddress);
    // Один сатоши остаётся одним сатоши, а не округляется до нуля.
    expect(holding.amount).toBe(1n);
  });

  it("считает пустой Адрес нулём Холдингов и не делает Снимок неполным", async () => {
    const snapshot = await buildSnapshot(
      onlyBitcoin,
      fakeTransport({
        // Существующий Адрес, всё полученное потрачено: узел ответил, средств нет.
        [BLOCKSTREAM]: addressStats({ chainFunded: 1_603_723, chainSpent: 1_603_723 }),
        [PRICES]: { bitcoin: { usd: 50_000 } },
      }),
      noWait,
    );

    expect(snapshot.holdings).toEqual([]);
    expect(snapshot.unavailableSources).toEqual([]);
    expect(snapshot.totalValueUsd).toBe(0);
  });

  it("перечисляет Bitcoin среди не ответивших, когда blockstream недоступен", async () => {
    const snapshot = await buildSnapshot(
      { evmAddress: config.evmAddress, networks: [ethereum], bitcoinAddress },
      fakeTransport({
        "ethereum-rpc.publicnode.com": { result: "0x14d1120d7b160000" },
        [BLOCKSTREAM]: () => {
          throw new Error("blockstream недоступен");
        },
        [PRICES]: { ethereum: { usd: 2000 } },
      }),
      noWait,
    );

    // Остальные Источники не отменяются, но Снимок честно говорит, чего в нём нет.
    expect(snapshot.totalValueUsd).toBe(3000);
    expect(snapshot.unavailableSources).toHaveLength(1);
    expect(snapshot.unavailableSources[0]!.sourceId).toBe("bitcoin");
    expect(snapshot.unavailableSources[0]!.title).toBe("Bitcoin");
  });

  it("не выдаёт опечатку в Адресе за пустой Адрес", async () => {
    const snapshot = await buildSnapshot(
      onlyBitcoin,
      fakeTransport({
        // Опечатка в Адресе: blockstream отвечает 400, transport это выбрасывает.
        [BLOCKSTREAM]: () => {
          throw new Error("Запрос к blockstream.info завершился со статусом 400");
        },
        [PRICES]: { bitcoin: { usd: 50_000 } },
      }),
      noWait,
    );

    expect(snapshot.holdings).toEqual([]);
    expect(snapshot.unavailableSources.map((source) => source.sourceId)).toEqual(["bitcoin"]);
    expect(snapshot.unavailableSources[0]!.reason).toContain("400");
  });

  it("не выдаёт ответ без сумм за нулевой остаток", async () => {
    const snapshot = await buildSnapshot(
      onlyBitcoin,
      fakeTransport({
        [BLOCKSTREAM]: { address: bitcoinAddress },
        [PRICES]: { bitcoin: { usd: 50_000 } },
      }),
      noWait,
    );

    expect(snapshot.holdings).toEqual([]);
    expect(snapshot.unavailableSources).toHaveLength(1);
    expect(snapshot.unavailableSources[0]!.reason).toContain("funded_txo_sum");
  });

  it("не спрашивает blockstream, когда Адрес не задан", async () => {
    const requests: string[] = [];
    const snapshot = await buildSnapshot(
      config,
      fakeTransport(
        {
          "ethereum-rpc.publicnode.com": { result: "0x14d1120d7b160000" },
          [PRICES]: { ethereum: { usd: 2000 } },
        },
        requests,
      ),
      noWait,
    );

    expect(requests.some((url) => url.includes(BLOCKSTREAM))).toBe(false);
    expect(snapshot.unavailableSources).toEqual([]);
  });
});

const HYPERLIQUID = "api.hyperliquid.xyz";
const LIGHTER = "mainnet.zklighter.elliot.ai";

/**
 * Фейковый transport перп-дексов. Hyperliquid различает запросы телом, а не
 * адресом: и остатки, и описания Активов идут POST-ом на один и тот же адрес,
 * поэтому ответ подбирается по полю type. В `log` его запросы попадают адресом
 * вместе с этим type — так видно, о чём именно Источник спросил.
 */
/** Перп-счёт пуст, если тест не сказал иначе: большинство тестов про спот. */
const EMPTY_PERP = { marginSummary: { accountValue: "0.0" } };

function perpTransport(routes: Record<string, Route>, log?: string[]): Transport {
  const withDefaults: Record<string, Route> = { clearinghouseState: EMPTY_PERP, ...routes };
  return async (url, init) => {
    const type = url.includes(HYPERLIQUID)
      ? (JSON.parse(init!.body!) as { type: string }).type
      : undefined;
    log?.push(type === undefined ? url : `${url} ${type}`);

    const key =
      type !== undefined
        ? type
        : Object.keys(withDefaults).find((candidate) => url.includes(candidate));
    if (key === undefined || !(key in withDefaults)) {
      throw new Error(`Фейковый transport не знает запроса: ${url}`);
    }
    const route = withDefaults[key];
    return typeof route === "function" ? (route as () => unknown)() : route;
  };
}

describe("Hyperliquid", () => {
  const onlyHyperliquid: Config = {
    evmAddress: config.evmAddress,
    networks: [],
    perpDexes: { hyperliquid: true },
  };

  /**
   * spotMeta как он приходит живьём: число знаков лежит в weiDecimals,
   * а szDecimals — это шаг размера в стакане, и у HYPE они расходятся.
   */
  const spotMeta = {
    tokens: [
      { name: "USDC", index: 0, weiDecimals: 8, szDecimals: 8 },
      { name: "PURR", index: 1, weiDecimals: 5, szDecimals: 0 },
      { name: "HYPE", index: 150, weiDecimals: 8, szDecimals: 2 },
      { name: "MAX", index: 734, weiDecimals: 6, szDecimals: 1 },
    ],
  };

  /** Остатки приходят в человеческих единицах строкой, а не в минимальных. */
  function spotState(balances: { coin: string; token: number; total: string }[]) {
    return {
      balances: balances.map((balance) => ({ ...balance, hold: "0.0", entryNtl: "0.0" })),
    };
  }

  it("включает equity перп-счёта в общую стоимость Портфеля", async () => {
    // Симметрично марже Lighter: обеспечение под позициями — деньги владельца,
    // лежащие в Источнике (ADR-0004). Иначе те же средства, переведённые
    // со спота на перп-счёт, молча исчезли бы из суммы.
    const snapshot = await buildSnapshot(
      onlyHyperliquid,
      perpTransport({
        clearinghouseState: { marginSummary: { accountValue: "1234.56" } },
        spotClearinghouseState: { balances: [] },
      }),
      noWait,
    );

    expect(snapshot.holdings).toHaveLength(1);
    expect(snapshot.holdings[0]!.asset.symbol).toBe("USD");
    expect(snapshot.holdings[0]!.amount).toBe(123_456n);
    expect(snapshot.totalValueUsd).toBe(1234.56);
    expect(snapshot.unavailableSources).toEqual([]);
  });

  it("не создаёт Холдинг из пустого перп-счёта", async () => {
    const snapshot = await buildSnapshot(
      onlyHyperliquid,
      perpTransport({ spotClearinghouseState: { balances: [] } }),
      noWait,
    );

    expect(snapshot.holdings).toEqual([]);
    expect(snapshot.unavailableSources).toEqual([]);
  });

  it("перечисляет Hyperliquid среди не ответивших, если equity перп-счёта не разобрать", async () => {
    const snapshot = await buildSnapshot(
      onlyHyperliquid,
      perpTransport({
        clearinghouseState: {},
        spotClearinghouseState: { balances: [] },
      }),
      noWait,
    );

    expect(snapshot.unavailableSources).toHaveLength(1);
    expect(snapshot.unavailableSources[0]!.reason).toContain("marginSummary");
  });

  it("включает спотовые остатки в общую стоимость Портфеля", async () => {
    const snapshot = await buildSnapshot(
      onlyHyperliquid,
      perpTransport({
        spotClearinghouseState: spotState([
          { coin: "USDC", token: 0, total: "2.0" },
          { coin: "HYPE", token: 150, total: "1.5" },
        ]),
        spotMeta,
        [PRICES]: { "usd-coin": { usd: 1 }, hyperliquid: { usd: 40 } },
      }),
      noWait,
    );

    expect(snapshot.holdings.map((holding) => holding.asset.symbol)).toEqual(["USDC", "HYPE"]);
    // 2 USDC при восьми знаках и 1.5 HYPE при восьми знаках.
    expect(snapshot.holdings.map((holding) => holding.amount)).toEqual([200_000_000n, 150_000_000n]);
    expect(snapshot.totalValueUsd).toBe(62);
    expect(snapshot.unavailableSources).toEqual([]);
  });

  it("берёт число знаков из weiDecimals, а не из szDecimals", async () => {
    const snapshot = await buildSnapshot(
      onlyHyperliquid,
      perpTransport({
        spotClearinghouseState: spotState([{ coin: "HYPE", token: 150, total: "1673.78676324" }]),
        spotMeta,
        [PRICES]: { hyperliquid: { usd: 40 } },
      }),
      noWait,
    );

    // szDecimals у HYPE равен 2: по нему вышло бы 167378n, в шесть порядков меньше.
    expect(snapshot.holdings[0]!.amount).toBe(167_378_676_324n);
    expect(snapshot.holdings[0]!.valueUsd).toBeCloseTo(66_951.47, 2);
  });

  it("не удлиняет количество лишними знаками, пришедшими от Источника", async () => {
    const snapshot = await buildSnapshot(
      onlyHyperliquid,
      perpTransport({
        // Артефакт сериализации f64 на стороне Hyperliquid: знаков после запятой
        // больше, чем есть у Актива. Наивный сдвиг запятой завысил бы количество.
        spotClearinghouseState: spotState([
          { coin: "PURR", token: 1, total: "62.974810000000001" },
          { coin: "MAX", token: 734, total: "1998000008.7779300213" },
        ]),
        spotMeta,
        [PRICES]: { "purr-2": { usd: 0.1 } },
      }),
      noWait,
    );

    // PURR при пяти знаках: 62.97481. MAX при шести: 1998000008.777930.
    expect(snapshot.holdings.map((holding) => holding.amount)).toEqual([
      6_297_481n,
      1_998_000_008_777_930n,
    ]);
  });

  it("не показывает Актив с нулевым остатком", async () => {
    const snapshot = await buildSnapshot(
      onlyHyperliquid,
      perpTransport({
        spotClearinghouseState: spotState([
          { coin: "USDC", token: 0, total: "0.0" },
          { coin: "HYPE", token: 150, total: "1.5" },
        ]),
        spotMeta,
        [PRICES]: { "usd-coin": { usd: 1 }, hyperliquid: { usd: 40 } },
      }),
      noWait,
    );

    expect(snapshot.holdings.map((holding) => holding.asset.symbol)).toEqual(["HYPE"]);
  });

  it("считает спот без средств нулём Холдингов и не делает Снимок неполным", async () => {
    const requests: string[] = [];
    const snapshot = await buildSnapshot(
      onlyHyperliquid,
      perpTransport({ spotClearinghouseState: { balances: [] } }, requests),
      noWait,
    );

    expect(snapshot.holdings).toEqual([]);
    expect(snapshot.unavailableSources).toEqual([]);
    expect(snapshot.totalValueUsd).toBe(0);
    // Описания Активов не нужны, когда описывать нечего.
    expect(requests.some((request) => request.includes("spotMeta"))).toBe(false);
  });

  it("не выдаёт Актив без weiDecimals за нулевой остаток", async () => {
    const snapshot = await buildSnapshot(
      onlyHyperliquid,
      perpTransport({
        spotClearinghouseState: spotState([{ coin: "НОВЫЙ", token: 999, total: "10.0" }]),
        spotMeta,
        [PRICES]: {},
      }),
      noWait,
    );

    expect(snapshot.holdings).toEqual([]);
    expect(snapshot.unavailableSources.map((source) => source.sourceId)).toEqual(["hyperliquid"]);
    expect(snapshot.unavailableSources[0]!.reason).toContain("НОВЫЙ");
  });

  it("не оценивает Актив без проверенного идентификатора цены", async () => {
    const requests: string[] = [];
    const snapshot = await buildSnapshot(
      onlyHyperliquid,
      perpTransport(
        {
          spotClearinghouseState: spotState([{ coin: "MAX", token: 734, total: "100.0" }]),
          spotMeta,
        },
        requests,
      ),
      noWait,
    );

    // Количество в Снимке есть, стоимости нет, и это видно в unpricedAssets:
    // угаданный по symbol идентификатор подставил бы цену чужой монеты.
    expect(snapshot.holdings[0]!.amount).toBe(100_000_000n);
    expect(snapshot.holdings[0]!.valueUsd).toBeUndefined();
    expect(snapshot.unpricedAssets).toEqual(["MAX"]);
    expect(requests.some((request) => request.includes(PRICES))).toBe(false);
  });

  it("спрашивает спот и перп-счёт, но не открытые позиции", async () => {
    const requests: string[] = [];
    await buildSnapshot(
      onlyHyperliquid,
      perpTransport(
        {
          spotClearinghouseState: spotState([{ coin: "USDC", token: 0, total: "2.0" }]),
          spotMeta,
          [PRICES]: { "usd-coin": { usd: 1 } },
        },
        requests,
      ),
      noWait,
    );

    // Из перп-счёта берётся только equity из marginSummary. Массив
    // assetPositions с открытыми позициями, плечом и фандингом не читается:
    // деньги владельца — Холдинг, сама позиция — нет (ADR-0004).
    const asked = requests
      .filter((request) => request.includes(HYPERLIQUID))
      .map((request) => request.split(" ")[1]);
    expect(asked).toEqual(["clearinghouseState", "spotClearinghouseState", "spotMeta"]);
  });

  it("даёт Холдингу вид Источника «перп-декс» и отслеживаемый Адрес", async () => {
    const snapshot = await buildSnapshot(
      onlyHyperliquid,
      perpTransport({
        spotClearinghouseState: spotState([{ coin: "USDC", token: 0, total: "2.0" }]),
        spotMeta,
        [PRICES]: { "usd-coin": { usd: 1 } },
      }),
      noWait,
    );

    const holding = snapshot.holdings[0]!;
    expect(holding.sourceId).toBe("hyperliquid");
    expect(holding.sourceKind).toBe("perp-dex");
    expect(holding.address).toBe(config.evmAddress);
    // Число знаков у спотового USDC на Hyperliquid — восемь, а не шесть,
    // поэтому ключ агрегации несёт в себе Источник.
    expect(holding.asset.decimals).toBe(8);
    expect(holding.asset.key).toBe("hyperliquid:USDC");
  });

  it("перечисляет Hyperliquid среди не ответивших, не отменяя остальные Источники", async () => {
    const snapshot = await buildSnapshot(
      { ...onlyHyperliquid, networks: [ethereum] },
      perpTransport({
        "ethereum-rpc.publicnode.com": { result: "0x14d1120d7b160000" },
        spotClearinghouseState: () => {
          throw new Error("Hyperliquid недоступен");
        },
        [PRICES]: { ethereum: { usd: 2000 } },
      }),
      noWait,
    );

    expect(snapshot.totalValueUsd).toBe(3000);
    expect(snapshot.unavailableSources.map((source) => source.sourceId)).toEqual(["hyperliquid"]);
    expect(snapshot.unavailableSources[0]!.title).toBe("Hyperliquid");
  });
});

describe("Lighter", () => {
  const onlyLighter: Config = {
    evmAddress: config.evmAddress,
    networks: [],
    perpDexes: { lighter: true },
  };

  /** Число знаков и котировка приходят одним публичным ответом, без ключей. */
  const assetDetails = {
    code: 200,
    asset_details: [
      { asset_id: 2, symbol: "LIT", decimals: 8, index_price: "3.518856", l1_decimals: 18 },
      { asset_id: 3, symbol: "USDC", decimals: 6, index_price: "1.000000", l1_decimals: 6 },
    ],
  };

  type FakeAsset = { asset_id: number; balance: string; locked?: string; margin?: string };

  /**
   * Аккаунт как он приходит живьём: рядом с assets лежат collateral
   * и total_asset_value — только маржинальная часть, по которой сумму
   * считать нельзя, — и positions, которые не читаются вовсе.
   */
  function account(assets: FakeAsset[], extra: Record<string, unknown> = {}) {
    return {
      account_index: 3,
      l1_address: config.evmAddress,
      collateral: "0.610000",
      total_asset_value: "0.61",
      available_balance: "0.610000",
      positions: [],
      assets: assets.map((asset) => ({
        symbol: "",
        asset_id: asset.asset_id,
        balance: asset.balance,
        locked_balance: asset.locked ?? "0.000000",
        margin_balance: asset.margin ?? "0.000000",
        margin_mode: "disabled",
      })),
      ...extra,
    };
  }

  function accounts(...list: ReturnType<typeof account>[]) {
    return { code: 200, total: list.length, accounts: list };
  }

  it("суммирует остатки всех аккаунтов Адреса, а не только первого", async () => {
    const snapshot = await buildSnapshot(
      onlyLighter,
      perpTransport({
        // Мастер-аккаунт и два субаккаунта: у каждого свои остатки.
        "/account": accounts(
          account([{ asset_id: 3, balance: "1.000000" }]),
          account([{ asset_id: 3, balance: "2.000000" }]),
          account([{ asset_id: 3, balance: "0.250000" }]),
        ),
        assetDetails,
      }),
      noWait,
    );

    expect(snapshot.holdings).toHaveLength(1);
    expect(snapshot.holdings[0]!.amount).toBe(3_250_000n);
    expect(snapshot.totalValueUsd).toBe(3.25);
    expect(snapshot.unavailableSources).toEqual([]);
  });

  it("считает маржинальную часть остатком, а не только свободную", async () => {
    const snapshot = await buildSnapshot(
      onlyLighter,
      perpTransport({
        "/account": accounts(
          account([{ asset_id: 3, balance: "5.000000", locked: "1.000000", margin: "97449.990000" }]),
        ),
        assetDetails,
      }),
      noWait,
    );

    // По collateral вышло бы 0.61 — это только маржинальная часть,
    // а честная сумма складывается по assets.
    expect(snapshot.holdings[0]!.amount).toBe(97_455_990_000n);
    expect(snapshot.totalValueUsd).toBeCloseTo(97_455.99, 2);
  });

  it("приводит количество к числу знаков Актива", async () => {
    const snapshot = await buildSnapshot(
      onlyLighter,
      perpTransport({
        "/account": accounts(account([{ asset_id: 2, balance: "460.00000000" }])),
        assetDetails,
      }),
      noWait,
    );

    expect(snapshot.holdings[0]!.asset.symbol).toBe("LIT");
    expect(snapshot.holdings[0]!.asset.decimals).toBe(8);
    expect(snapshot.holdings[0]!.amount).toBe(46_000_000_000n);
    // Цену Актива Lighter отдаёт вместе с описанием, спрашивать её негде больше.
    expect(snapshot.holdings[0]!.valueUsd).toBeCloseTo(1618.67, 2);
  });

  it("не читает открытые позиции", async () => {
    const snapshot = await buildSnapshot(
      onlyLighter,
      perpTransport({
        "/account": accounts(
          account([{ asset_id: 3, balance: "5.000000" }], {
            positions: [
              {
                market_id: 1,
                sign: 1,
                position: "3.5000",
                avg_entry_price: "2400.00",
                unrealized_pnl: "120.500000",
                allocated_margin: "800.000000",
              },
            ],
          }),
        ),
        assetDetails,
      }),
      noWait,
    );

    // Плечо, нереализованный PnL и фандинг Холдингами не являются.
    expect(snapshot.holdings).toHaveLength(1);
    expect(snapshot.holdings[0]!.amount).toBe(5_000_000n);
    expect(snapshot.totalValueUsd).toBe(5);
  });

  it("узнаёт «аккаунта нет» у любого transport, не только у нашего класса ошибки", async () => {
    // transport инжектируемый: обёртка с логом или транспорт из воркера
    // бросят ошибку другого класса с теми же полями. Различать надо по форме,
    // иначе владелец без счёта на Lighter получит вечно неполный Снимок.
    const foreignError = Object.assign(new Error("400 от чужой обёртки"), {
      status: 400,
      body: { code: 21100, message: "account not found" },
    });

    const snapshot = await buildSnapshot(
      onlyLighter,
      perpTransport({
        "/account": () => {
          throw foreignError;
        },
        assetDetails,
      }),
      noWait,
    );

    expect(snapshot.holdings).toEqual([]);
    expect(snapshot.unavailableSources).toEqual([]);
  });

  it("не оценивает Актив в ноль, когда котировка пустая или нулевая", async () => {
    for (const quote of ["", "0.000000"]) {
      const snapshot = await buildSnapshot(
        onlyLighter,
        perpTransport({
          "/account": accounts(account([{ asset_id: 3, balance: "100.000000" }])),
          "/assetDetails": {
            code: 200,
            asset_details: [
              { asset_id: 3, symbol: "USDC", decimals: 6, index_price: quote, l1_decimals: 6 },
            ],
          },
        }),
        noWait,
      );

      expect(snapshot.holdings).toHaveLength(1);
      expect(snapshot.holdings[0]!.valueUsd).toBeUndefined();
      expect(snapshot.unpricedAssets).toEqual(["USDC"]);
      expect(snapshot.totalValueUsd).toBe(0);
    }
  });

  it("не роняет Источник из-за нулевой записи об Активе без описания", async () => {
    const snapshot = await buildSnapshot(
      onlyLighter,
      perpTransport({
        "/account": accounts(
          account([
            { asset_id: 3, balance: "100.000000" },
            // Актива нет в описаниях, но и денег в нём нет: Lighter добавляет
            // Активы, и рассинхрон двух списков — обычное состояние.
            { asset_id: 77, balance: "0.000000" },
          ]),
        ),
        assetDetails,
      }),
      noWait,
    );

    expect(snapshot.unavailableSources).toEqual([]);
    expect(snapshot.holdings).toHaveLength(1);
    expect(snapshot.holdings[0]!.amount).toBe(100_000_000n);
  });

  it("считает Адрес без аккаунта нулём Холдингов и не делает Снимок неполным", async () => {
    const requests: string[] = [];
    const snapshot = await buildSnapshot(
      onlyLighter,
      perpTransport(
        {
          // Lighter отдаёт «аккаунта нет» статусом 400 с кодом в теле,
          // а не пустым ответом с двумястами.
          "/account": () => {
            throw new HttpError(`${LIGHTER}/api/v1/account`, 400, {
              code: 21100,
              message: "account not found",
            });
          },
          assetDetails,
        },
        requests,
      ),
      noWait,
    );

    expect(snapshot.holdings).toEqual([]);
    expect(snapshot.unavailableSources).toEqual([]);
    expect(snapshot.totalValueUsd).toBe(0);
    expect(requests.some((request) => request.includes("assetDetails"))).toBe(false);
  });

  it("перечисляет Lighter среди не ответивших, не отменяя остальные Источники", async () => {
    const snapshot = await buildSnapshot(
      { ...onlyLighter, networks: [ethereum] },
      perpTransport({
        "ethereum-rpc.publicnode.com": { result: "0x14d1120d7b160000" },
        "/account": () => {
          throw new HttpError(`${LIGHTER}/api/v1/account`, 500, undefined);
        },
        assetDetails,
        [PRICES]: { ethereum: { usd: 2000 } },
      }),
      noWait,
    );

    expect(snapshot.totalValueUsd).toBe(3000);
    expect(snapshot.unavailableSources.map((source) => source.sourceId)).toEqual(["lighter"]);
    expect(snapshot.unavailableSources[0]!.title).toBe("Lighter");
  });

  it("не выдаёт Актив без описания за нулевой остаток", async () => {
    const snapshot = await buildSnapshot(
      onlyLighter,
      perpTransport({
        "/account": accounts(account([{ asset_id: 99, balance: "10.000000" }])),
        assetDetails,
      }),
      noWait,
    );

    expect(snapshot.holdings).toEqual([]);
    expect(snapshot.unavailableSources.map((source) => source.sourceId)).toEqual(["lighter"]);
    expect(snapshot.unavailableSources[0]!.reason).toContain("99");
  });

  it("не показывает Актив с нулевым остатком", async () => {
    const snapshot = await buildSnapshot(
      onlyLighter,
      perpTransport({
        "/account": accounts(
          account([
            { asset_id: 2, balance: "0.00000000" },
            { asset_id: 3, balance: "5.000000" },
          ]),
        ),
        assetDetails,
      }),
      noWait,
    );

    expect(snapshot.holdings.map((holding) => holding.asset.symbol)).toEqual(["USDC"]);
  });

  it("даёт Холдингу вид Источника «перп-декс» и отслеживаемый Адрес", async () => {
    const snapshot = await buildSnapshot(
      onlyLighter,
      perpTransport({
        "/account": accounts(account([{ asset_id: 3, balance: "5.000000" }])),
        assetDetails,
      }),
      noWait,
    );

    const holding = snapshot.holdings[0]!;
    expect(holding.sourceId).toBe("lighter");
    expect(holding.sourceKind).toBe("perp-dex");
    expect(holding.address).toBe(config.evmAddress);
    expect(holding.asset.key).toBe("lighter:USDC");
  });

  it("спрашивает аккаунты по L1-Адресу владельца", async () => {
    const requests: string[] = [];
    await buildSnapshot(
      onlyLighter,
      perpTransport(
        {
          "/account": accounts(account([{ asset_id: 3, balance: "5.000000" }])),
          assetDetails,
        },
        requests,
      ),
      noWait,
    );

    const asked = requests.find((request) => request.includes("/account"))!;
    expect(asked).toContain("by=l1_address");
    expect(asked).toContain(config.evmAddress);
  });
});

describe("перп-дексы вместе", () => {
  const bothPerpDexes: Config = {
    evmAddress: config.evmAddress,
    networks: [],
    perpDexes: { hyperliquid: true, lighter: true },
  };

  const spotMeta = { tokens: [{ name: "USDC", index: 0, weiDecimals: 8, szDecimals: 8 }] };

  const hyperliquidSpot = {
    balances: [{ coin: "USDC", token: 0, total: "2.0", hold: "0.0", entryNtl: "0.0" }],
  };

  const lighterAccount = {
    code: 200,
    total: 1,
    accounts: [
      {
        account_index: 3,
        positions: [],
        assets: [
          {
            asset_id: 3,
            symbol: "USDC",
            balance: "3.250000",
            locked_balance: "0.000000",
            margin_balance: "0.000000",
          },
        ],
      },
    ],
  };

  const lighterDetails = {
    code: 200,
    asset_details: [{ asset_id: 3, symbol: "USDC", decimals: 6, index_price: "1.000000" }],
  };

  it("включает спот обоих перп-дексов в общую стоимость Портфеля", async () => {
    const snapshot = await buildSnapshot(
      bothPerpDexes,
      perpTransport({
        spotClearinghouseState: hyperliquidSpot,
        spotMeta,
        "/account": lighterAccount,
        assetDetails: lighterDetails,
        [PRICES]: { "usd-coin": { usd: 1 } },
      }),
      noWait,
    );

    expect(snapshot.holdings.map((holding) => holding.sourceId)).toEqual([
      "hyperliquid",
      "lighter",
    ]);
    // Один и тот же symbol с разным числом знаков: 8 на Hyperliquid, 6 на Lighter.
    expect(snapshot.holdings.map((holding) => holding.amount)).toEqual([200_000_000n, 3_250_000n]);
    expect(snapshot.totalValueUsd).toBe(5.25);
    expect(snapshot.unavailableSources).toEqual([]);
  });

  it("не отменяет один перп-декс отказом другого", async () => {
    const snapshot = await buildSnapshot(
      bothPerpDexes,
      perpTransport({
        spotClearinghouseState: () => {
          throw new Error("Hyperliquid недоступен");
        },
        "/account": lighterAccount,
        assetDetails: lighterDetails,
        [PRICES]: { "usd-coin": { usd: 1 } },
      }),
      noWait,
    );

    expect(snapshot.totalValueUsd).toBe(3.25);
    expect(snapshot.holdings.map((holding) => holding.sourceId)).toEqual(["lighter"]);
    expect(snapshot.unavailableSources.map((source) => source.sourceId)).toEqual(["hyperliquid"]);
  });

  it("не спрашивает невключённые перп-дексы", async () => {
    const requests: string[] = [];
    const snapshot = await buildSnapshot(
      { evmAddress: config.evmAddress, networks: [] },
      perpTransport({}, requests),
      noWait,
    );

    expect(requests).toEqual([]);
    expect(snapshot.unavailableSources).toEqual([]);
    expect(snapshot.totalValueUsd).toBe(0);
  });
});
