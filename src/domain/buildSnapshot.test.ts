import { describe, expect, it } from "vitest";
import { encodeFunctionResult, parseAbi } from "viem";
import { buildSnapshot, createPriceCache } from "./buildSnapshot";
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
