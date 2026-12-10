import { describe, expect, it } from "vitest";
import { decodeFunctionData, encodeFunctionResult, parseAbi } from "viem";
import { toDecimalText, toMinorUnitsFromText } from "./decimal";
import { buildSnapshot, createPriceCache } from "./buildSnapshot";
import { HttpError } from "./httpError";
import { withReference } from "./assets";
import type {
  Config,
  NetworkConfig,
  SolanaTokenAsset,
  TokenAsset,
  Transport,
  TransportInit,
} from "./types";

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

/** Один Адрес объявляется однократно и проверяется во всех включённых Сетях. */
const evmAddress = "0x1111111111111111111111111111111111111111";

const config: Config = {
  evmAddresses: [{ address: evmAddress }],
  networks: [ethereum],
};

const PRICES = "api.coingecko.com";

const erc20Abi = parseAbi(["function balanceOf(address owner) view returns (uint256)"]);
const multicall3Abi = parseAbi([
  "struct Call3 { address target; bool allowFailure; bytes callData; }",
  "struct Result { bool success; bytes returnData; }",
  "function aggregate3(Call3[] calls) payable returns (Result[] returnData)",
]);

/**
 * Ответ мультиколла собираем теми же кодировщиками, что и запрос: узел отдаёт
 * остатки ВСЕХ Адресов и ВСЕХ Активов Сети одним ответом, по вызову на пару
 * Адрес×Актив. Порядок вызовов — по Адресам, внутри Адреса нативная монета
 * первой.
 *
 * Нативный остаток и остаток токена кодируются одинаково: и getEthBalance
 * у Multicall3, и balanceOf у токена возвращают одно 256-битное слово.
 *
 * null означает неудавшийся вызов: Актив НЕ прочитан, а не равен нулю.
 */
function evmBalances(amounts: (bigint | null)[]): { result: string } {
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

/** Оба вызова мультиколла принимают один Адрес: и остаток токена, и нативный. */
const balanceCallAbi = parseAbi([
  "function balanceOf(address owner) view returns (uint256)",
  "function getEthBalance(address addr) view returns (uint256)",
]);

/**
 * По каким Адресам узел спрошен об остатках — разбором тела запроса. Опечатка
 * в передаче Адреса дала бы ноль Холдингов, неотличимый от честного
 * «на Адресе пусто», поэтому спрошенное проверяется, а не подразумевается.
 *
 * Регистр приводится к нижнему: у EVM-адреса он контрольная сумма, а не часть
 * самого Адреса, и кодировщик возвращает свою запись, а не нашу.
 */
function askedAddresses(init: TransportInit | undefined): string[] {
  const body = JSON.parse(init!.body!) as { method: string; params: unknown[] };
  expect(body.method).toBe("eth_call");
  const { data } = (body.params as { data: `0x${string}` }[])[0]!;
  const [calls] = decodeFunctionData({ abi: multicall3Abi, data }).args;
  return calls.map((call) =>
    decodeFunctionData({ abi: balanceCallAbi, data: call.callData }).args[0].toLowerCase(),
  );
}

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
        "ethereum-rpc.publicnode.com": evmBalances([1_500_000_000_000_000_000n]),
        [PRICES]: { ethereum: { usd: 2000 } },
      }),
    );

    expect(snapshot.holdings).toHaveLength(1);
    const holding = snapshot.holdings[0]!;
    expect(holding.asset.symbol).toBe("ETH");
    expect(holding.sourceId).toBe("ethereum");
    expect(holding.valueUsd).toBe(3000);
  });

  it("несёт в Холдинге название Источника: Снимок самодостаточен для разрезов", async () => {
    const snapshot = await buildSnapshot(
      config,
      fakeTransport({
        "ethereum-rpc.publicnode.com": evmBalances([1_500_000_000_000_000_000n]),
        [PRICES]: { ethereum: { usd: 2000 } },
      }),
    );

    // Разрез по Источнику берёт название отсюда, а не из конфигурации:
    // заглядывать за ним в конфигурацию значило бы досчитывать разрез.
    expect(snapshot.holdings[0]!.sourceTitle).toBe("Ethereum");
  });

  it("спрашивает у узлов именно объявленный EVM-Адрес", async () => {
    // Без этой проверки опечатка в передаче Адреса дала бы ноль Холдингов,
    // который неотличим от честного «на Адресе пусто».
    const asked: string[] = [];
    const transport: Transport = async (url, init) => {
      if (url.includes(PRICES)) {
        return { ethereum: { usd: 2000 }, "polygon-ecosystem-token": { usd: 0.5 } };
      }
      asked.push(url);
      expect(askedAddresses(init)).toEqual([evmAddress]);
      return evmBalances([1_500_000_000_000_000_000n]);
    };

    await buildSnapshot(
      { evmAddresses: config.evmAddresses, networks: [ethereum, polygon] },
      transport,
      noWait,
    );

    // Один Адрес объявлен один раз и прочитан в обеих включённых Сетях,
    // по одному запросу на Сеть.
    expect(new Set(asked).size).toBe(2);
    expect(asked).toHaveLength(2);
  });

  it("складывает стоимости Холдингов в общую стоимость Портфеля", async () => {
    const snapshot = await buildSnapshot(
      { evmAddresses: config.evmAddresses, networks: [ethereum, polygon] },
      fakeTransport({
        // 1.5 ETH по $2000 = $3000
        "ethereum-rpc.publicnode.com": evmBalances([1_500_000_000_000_000_000n]),
        // 100 POL по $0.5 = $50
        "polygon-bor-rpc.publicnode.com": evmBalances([100_000_000_000_000_000_000n]),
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
        "ethereum-rpc.publicnode.com": evmBalances([1_234_567_890_123_456_789n]),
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
        "ethereum-rpc.publicnode.com": evmBalances([1_500_000_000_000_000_000n]),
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
        { evmAddresses: config.evmAddresses, networks: [ethereum, polygon] },
        fakeTransport(
          {
            "ethereum-rpc.publicnode.com": evmBalances([1_500_000_000_000_000_000n]),
            "polygon-bor-rpc.publicnode.com": evmBalances([100_000_000_000_000_000_000n]),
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
          "ethereum-rpc.publicnode.com": evmBalances([1_500_000_000_000_000_000n]),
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
          "ethereum-rpc.publicnode.com": evmBalances([1_500_000_000_000_000_000n]),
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

    it("не выдаёт устаревшую цену за свежую, когда источник цен отказал", async () => {
      // Кэш живёт всю сессию браузера. Если срок цены вышел, а источник цен
      // не ответил, старое число обязано перестать использоваться: иначе при
      // обвале Портфель замирает на вчерашних ценах, а Снимок называет себя
      // полным. Заниженная сумма никогда не показывается как полная.
      let priceKnown = true;
      const transport = fakeTransport({
        "ethereum-rpc.publicnode.com": evmBalances([1_500_000_000_000_000_000n]),
        [PRICES]: () => {
          if (!priceKnown) {
            throw new Error("CoinGecko исчерпал лимит");
          }
          return { ethereum: { usd: 2000 } };
        },
      });
      const priceCache = createPriceCache();
      let now = new Date("2026-01-01T00:00:00Z");

      const fresh = await buildSnapshot(config, transport, { now: () => now, priceCache });
      expect(fresh.holdings[0]!.valueUsd).toBe(3000);

      priceKnown = false;
      now = new Date("2026-01-01T01:00:00Z");
      const stale = await buildSnapshot(config, transport, {
        now: () => now,
        priceCache,
        attempts: 1,
      });

      expect(stale.holdings[0]!.priceUsd).toBeUndefined();
      expect(stale.holdings[0]!.valueUsd).toBeUndefined();
      expect(stale.totalValueUsd).toBe(0);
      expect(stale.unpricedAssets).toEqual(["ETH"]);
    });

    it("не принимает ноль за цену", async () => {
      // Ровно та проверка, что стоит на пути Lighter: оценить средства в ноль
      // хуже, чем честно оставить их без стоимости. Ноль вычёл бы Актив
      // из суммы, не оставив следа в Полноте.
      const snapshot = await buildSnapshot(
        config,
        fakeTransport({
          "ethereum-rpc.publicnode.com": evmBalances([1_500_000_000_000_000_000n]),
          [PRICES]: { ethereum: { usd: 0 } },
        }),
      );

      expect(snapshot.holdings[0]!.valueUsd).toBeUndefined();
      expect(snapshot.unpricedAssets).toEqual(["ETH"]);
    });

    it("не принимает null за цену", async () => {
      // JSON отдаёт null там, где тип обещает число: каст его не ловит,
      // а умножение на null даёт ноль. Стабильный Актив при этом ещё
      // и закричал бы об отвязке на все сто процентов.
      const snapshot = await buildSnapshot(
        config,
        fakeTransport({
          "ethereum-rpc.publicnode.com": evmBalances([1_500_000_000_000_000_000n]),
          [PRICES]: { ethereum: { usd: null } },
        }),
      );

      expect(snapshot.holdings[0]!.valueUsd).toBeUndefined();
      expect(snapshot.unpricedAssets).toEqual(["ETH"]);
    });

    it("не запоминает отсутствие цены как цену", async () => {
      let priceKnown = false;
      const transport = fakeTransport({
        "ethereum-rpc.publicnode.com": evmBalances([1_500_000_000_000_000_000n]),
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
  const bothNetworks = { evmAddresses: config.evmAddresses, networks: [ethereum, polygon] };

  it("считает данные полными, когда все Источники ответили", async () => {
    const snapshot = await buildSnapshot(
      bothNetworks,
      fakeTransport({
        "ethereum-rpc.publicnode.com": evmBalances([1_500_000_000_000_000_000n]),
        "polygon-bor-rpc.publicnode.com": evmBalances([100_000_000_000_000_000_000n]),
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
        "ethereum-rpc.publicnode.com": evmBalances([1_500_000_000_000_000_000n]),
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
          return evmBalances([1_500_000_000_000_000_000n]);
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
        "ethereum-rpc.publicnode.com": evmBalances([1_500_000_000_000_000_000n]),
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
        "ethereum-rpc.publicnode.com": evmBalances([1_500_000_000_000_000_000n]),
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
        "ethereum-rpc.publicnode.com": evmBalances([1_500_000_000_000_000_000n]),
        [PRICES]: () => {
          throw new Error("429");
        },
      }),
      noWait,
    );

    expect(snapshot.unpricedAssets).toEqual(["ETH"]);
    expect(snapshot.totalValueUsd).toBe(0);
  });

  it("перечисляет отдельно Активы, оценённые котировкой самой площадки", async () => {
    const envelope = (result: unknown): unknown => ({ retCode: 0, retMsg: "OK", result });
    const snapshot = await buildSnapshot(
      {
        ...config,
        evmAddresses: [],
        bybit: { apiKey: "ключ", apiSecret: "секрет" },
      },
      fakeTransport({
        "/v5/account/wallet-balance": envelope({ list: [] }),
        "/v5/asset/asset-overview": envelope({
          list: [
            {
              accountType: "FundingAccount",
              coinDetail: [
                { coin: "USDT", equity: "10" },
                { coin: "SERAPH", equity: "42" },
              ],
            },
          ],
        }),
        "/v5/market/tickers": envelope({ list: [{ symbol: "SERAPHUSDT", lastPrice: "0.5" }] }),
        [PRICES]: { tether: { usd: 1 } },
      }),
      noWait,
    );

    // USDT объявлен в справочнике и оценён общим источником цен, SERAPH —
    // словом самой биржи. Сумма верна в обоих случаях, но держатся они
    // на разном, и Снимок это различает.
    expect(snapshot.venuePricedAssets).toEqual(["SERAPH"]);
    expect(snapshot.unpricedAssets).toEqual([]);
    expect(snapshot.totalValueUsd).toBe(31);
  });

  it("не перечисляет оценённых площадкой, когда таких нет", async () => {
    const snapshot = await buildSnapshot(
      config,
      fakeTransport({
        "ethereum-rpc.publicnode.com": evmBalances([1_500_000_000_000_000_000n]),
        [PRICES]: { ethereum: { usd: 2000 } },
      }),
      noWait,
    );

    expect(snapshot.venuePricedAssets).toEqual([]);
  });

  it("не перечисляет Активы без цены, когда цены известны", async () => {
    const snapshot = await buildSnapshot(
      config,
      fakeTransport({
        "ethereum-rpc.publicnode.com": evmBalances([1_500_000_000_000_000_000n]),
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
    evmAddresses: config.evmAddresses,
    networks: [{ ...ethereum, tokens: [usdt, usdc] }],
  };

  /** Нативный остаток и остатки токенов Сети — одним ответом на один запрос. */
  function evmTransport(nativeWei: bigint, tokenAmounts: (bigint | null)[]): Transport {
    return async (url) => {
      if (url.includes("api.coingecko.com")) {
        return url.includes("token_price")
          ? {
              "0xdac17f958d2ee523a2206206994597c13d831ec7": { usd: 1 },
              "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48": { usd: 1 },
            }
          : { ethereum: { usd: 2000 } };
      }
      return evmBalances([nativeWei, ...tokenAmounts]);
    };
  }

  it("читает токены Сети и оценивает их в Базовой валюте", async () => {
    // 1.5 ETH по $2000, 250 USDT и 1000 USDC по $1 => 3000 + 250 + 1000
    const snapshot = await buildSnapshot(
      withTokens,
      evmTransport(1_500_000_000_000_000_000n, [250_000_000n, 1_000_000_000n]),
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

  it("оставляет Стабильный актив стабильным, даже когда он торгуется по $0.87", async () => {
    const depegged: Transport = async (url) => {
      if (url.includes("api.coingecko.com")) {
        return url.includes("token_price")
          ? {
              "0xdac17f958d2ee523a2206206994597c13d831ec7": { usd: 1 },
              // Отвязка: объявленная стабильность разошлась с котировкой.
              "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48": { usd: 0.87 },
            }
          : { ethereum: { usd: 2000 } };
      }
      return evmBalances([0n, 0n, 1_000_000_000n]);
    };

    const snapshot = await buildSnapshot(withTokens, depegged, noWait);

    // Категорию задаёт объявление владельца, а не цена: Снимок несёт и то,
    // и другое, а предупреждение об отвязке строится разрезом.
    expect(snapshot.holdings[0]!.asset.stable).toBe(true);
    expect(snapshot.holdings[0]!.priceUsd).toBe(0.87);
    expect(snapshot.holdings[0]!.valueUsd).toBe(870);
  });

  it("не показывает Актив с нулевым остатком", async () => {
    const snapshot = await buildSnapshot(
      withTokens,
      evmTransport(1_500_000_000_000_000_000n, [0n, 1_000_000_000n]),
      noWait,
    );

    expect(snapshot.holdings.map((holding) => holding.asset.symbol)).toEqual(["ETH", "USDC"]);
  });

  it("не выдаёт непрочитанный Актив за нулевой остаток", async () => {
    const snapshot = await buildSnapshot(
      withTokens,
      evmTransport(1_500_000_000_000_000_000n, [null, 1_000_000_000n]),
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
        evmAddresses: config.evmAddresses,
        networks: [{ ...ethereum, enabled: false }, polygon],
      },
      fakeTransport(
        {
          "polygon-bor-rpc.publicnode.com": evmBalances([100_000_000_000_000_000_000n]),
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

/**
 * Смысл трекера — дашборд всех средств на всех Кошельках, поэтому Адресов
 * в каждом семействе Сетей может быть сколько угодно. Здесь проверяется
 * EVM: один Адрес объявляется однократно и читается во всех включённых Сетях,
 * а число Источников и число запросов от числа Адресов не растёт.
 */
describe("несколько EVM-Адресов", () => {
  const cold = { address: "0xc01d000000000000000000000000000000000001", wallet: "холодный" };
  const hot = { address: "0x8077000000000000000000000000000000000002", wallet: "торговый" };
  const spare = { address: "0x5aae000000000000000000000000000000000003" };

  const usdt: TokenAsset = {
    key: "ethereum:0xdac17f958d2ee523a2206206994597c13d831ec7",
    symbol: "USDT",
    decimals: 6,
    stable: true,
    price: { kind: "coin", id: "tether" },
    contract: "0xdAC17F958D2ee523a2206206994597C13D831ec7",
  };

  it("не удваивает деньги, когда Адрес повторён в списке", async () => {
    // До появления списков этот класс ошибки был невозможен по типу.
    // Регистр в EVM — это контрольная сумма, поэтому две записи одного
    // Адреса разным регистром считаются одной.
    const asked: string[] = [];
    const snapshot = await buildSnapshot(
      {
        evmAddresses: [cold, { address: cold.address.toUpperCase().replace("0X", "0x") }, cold],
        networks: [ethereum],
      },
      fakeTransport(
        {
          "ethereum-rpc.publicnode.com": evmBalances([1_500_000_000_000_000_000n]),
          [PRICES]: { ethereum: { usd: 2000 } },
        },
        asked,
      ),
      noWait,
    );

    expect(snapshot.holdings).toHaveLength(1);
    expect(snapshot.totalValueUsd).toBe(3000);
    expect(snapshot.unavailableSources).toEqual([]);
  });

  it("читает два Адреса в двух Сетях и даёт четыре группы Холдингов", async () => {
    const snapshot = await buildSnapshot(
      { evmAddresses: [cold, hot], networks: [ethereum, polygon] },
      fakeTransport({
        // Порядок вызовов мультиколла — по Адресам: сперва холодный, затем торговый.
        "ethereum-rpc.publicnode.com": evmBalances([
          1_500_000_000_000_000_000n,
          500_000_000_000_000_000n,
        ]),
        "polygon-bor-rpc.publicnode.com": evmBalances([
          100_000_000_000_000_000_000n,
          200_000_000_000_000_000_000n,
        ]),
        [PRICES]: { ethereum: { usd: 2000 }, "polygon-ecosystem-token": { usd: 0.5 } },
      }),
      noWait,
    );

    // Четыре группы: две Сети на два Адреса. Средства обоих Кошельков
    // складываются в один Портфель — ради этого трекер и существует.
    expect(
      snapshot.holdings.map((holding) => `${holding.sourceId}:${holding.wallet}`),
    ).toEqual([
      "ethereum:холодный",
      "ethereum:торговый",
      "polygon:холодный",
      "polygon:торговый",
    ]);
    expect(snapshot.holdings.map((holding) => holding.address)).toEqual([
      cold.address,
      hot.address,
      cold.address,
      hot.address,
    ]);
    // 1.5 и 0.5 ETH по $2000 плюс 100 и 200 POL по $0.5.
    expect(snapshot.totalValueUsd).toBe(4150);
    expect(snapshot.unavailableSources).toEqual([]);
  });

  it("доносит ярлык Кошелька до Холдинга", async () => {
    // Ярлык нужен разрезам, чтобы подписывать Адреса словами владельца,
    // а не шестнадцатеричными цифрами. Заглядывать за ним в конфигурацию
    // значило бы досчитывать разрез, поэтому он едет в самом Холдинге.
    const snapshot = await buildSnapshot(
      { evmAddresses: [cold, spare], networks: [ethereum] },
      fakeTransport({
        "ethereum-rpc.publicnode.com": evmBalances([
          1_500_000_000_000_000_000n,
          1_000_000_000_000_000_000n,
        ]),
        [PRICES]: { ethereum: { usd: 2000 } },
      }),
      noWait,
    );

    expect(snapshot.holdings[0]!.wallet).toBe("холодный");
    // Ярлык необязателен: Адрес без него остаётся Адресом.
    expect(snapshot.holdings[1]!.wallet).toBeUndefined();
    // В подсчёт ярлык не входит: сумма та же, что и без него.
    expect(snapshot.totalValueUsd).toBe(5000);
  });

  it("читает все Адреса Сети одним мультиколлом", async () => {
    // Источник остаётся один на Сеть: запрос на пару Сеть×Адрес плодил бы
    // и обращения, и строки в Полноте пропорционально числу Кошельков.
    const requests: string[] = [];
    const asked: string[][] = [];
    const transport: Transport = async (url, init) => {
      if (url.includes(PRICES)) {
        return { ethereum: { usd: 2000 }, tether: { usd: 1 } };
      }
      requests.push(url);
      asked.push(askedAddresses(init));
      return evmBalances([
        1_500_000_000_000_000_000n,
        250_000_000n,
        500_000_000_000_000_000n,
        100_000_000n,
        0n,
        0n,
      ]);
    };

    const snapshot = await buildSnapshot(
      {
        evmAddresses: [cold, hot, spare],
        networks: [{ ...ethereum, tokens: [usdt] }],
      },
      transport,
      noWait,
    );

    // Один запрос на Сеть при трёх Адресах и двух Активах.
    expect(requests).toHaveLength(1);
    expect(asked[0]).toEqual([
      cold.address,
      cold.address,
      hot.address,
      hot.address,
      spare.address,
      spare.address,
    ]);
    expect(snapshot.holdings.map((holding) => holding.asset.symbol)).toEqual([
      "ETH",
      "USDT",
      "ETH",
      "USDT",
    ]);
  });

  it("даёт одну запись в Полноте на недоступную Сеть, а не по одной на Адрес", async () => {
    const snapshot = await buildSnapshot(
      { evmAddresses: [cold, hot, spare], networks: [ethereum, polygon] },
      fakeTransport({
        "ethereum-rpc.publicnode.com": evmBalances([
          1_500_000_000_000_000_000n,
          0n,
          0n,
        ]),
        "polygon-bor-rpc.publicnode.com": () => {
          throw new Error("узел недоступен");
        },
        [PRICES]: { ethereum: { usd: 2000 } },
      }),
      noWait,
    );

    // Недоступность узла относится ко всей Сети: три строки вместо одной
    // сделали бы Полноту нечитаемой ровно тогда, когда её важно прочитать.
    expect(snapshot.unavailableSources).toHaveLength(1);
    expect(snapshot.unavailableSources[0]!.sourceId).toBe("polygon");
    expect(snapshot.totalValueUsd).toBe(3000);
  });

  it("не портит Снимок пустым Адресом рядом с непустым", async () => {
    const snapshot = await buildSnapshot(
      { evmAddresses: [cold, hot], networks: [ethereum] },
      fakeTransport({
        // Холодный Кошелёк пуст, торговый — нет.
        "ethereum-rpc.publicnode.com": evmBalances([0n, 2_000_000_000_000_000_000n]),
        [PRICES]: { ethereum: { usd: 2000 } },
      }),
      noWait,
    );

    // Пустой Адрес — успех с нулём Холдингов, а не недоступный Источник:
    // Актив с нулевым остатком в Снимок не попадает.
    expect(snapshot.holdings).toHaveLength(1);
    expect(snapshot.holdings[0]!.address).toBe(hot.address);
    expect(snapshot.holdings[0]!.wallet).toBe("торговый");
    expect(snapshot.unavailableSources).toEqual([]);
    expect(snapshot.totalValueUsd).toBe(4000);
  });

  it("считает семейство без единого Адреса выключенным, а не недоступным", async () => {
    const requests: string[] = [];
    const snapshot = await buildSnapshot(
      { evmAddresses: [], networks: [ethereum, polygon] },
      fakeTransport({ [PRICES]: {} }, requests),
      noWait,
    );

    expect(requests).toEqual([]);
    expect(snapshot.holdings).toEqual([]);
    expect(snapshot.unavailableSources).toEqual([]);
  });
});

describe("Bybit ручным вводом", () => {
  const withBybit: Config = {
    evmAddresses: config.evmAddresses,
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
        "ethereum-rpc.publicnode.com": evmBalances([1_500_000_000_000_000_000n]),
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
      { evmAddresses: config.evmAddresses, networks: [], bybitHoldingUsd: 500 },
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
      { evmAddresses: config.evmAddresses, networks: [], bybitHoldingUsd: 500 },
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
      { evmAddresses: config.evmAddresses, networks: [], bybitHoldingUsd: 1234.56 },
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
        "ethereum-rpc.publicnode.com": evmBalances([1_500_000_000_000_000_000n]),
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
      { evmAddresses: config.evmAddresses, networks: [], bybitHoldingUsd: 0 },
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
    evmAddresses: config.evmAddresses,
    networks: [],
    bitcoinAddresses: [{ address: bitcoinAddress }],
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
      { evmAddresses: config.evmAddresses, networks: [ethereum], bitcoinAddresses: [{ address: bitcoinAddress }] },
      fakeTransport({
        "ethereum-rpc.publicnode.com": evmBalances([1_500_000_000_000_000_000n]),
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
          "ethereum-rpc.publicnode.com": evmBalances([1_500_000_000_000_000_000n]),
          [PRICES]: { ethereum: { usd: 2000 } },
        },
        requests,
      ),
      noWait,
    );

    expect(requests.some((url) => url.includes(BLOCKSTREAM))).toBe(false);
    expect(snapshot.unavailableSources).toEqual([]);
  });

  it("читает несколько Адресов одним Источником", async () => {
    // Батча у blockstream нет, поэтому запрос идёт на каждый Адрес, но Источник
    // остаётся один: недоступность узла — одна запись в Полноте, а не три.
    const second = "bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq";

    const snapshot = await buildSnapshot(
      {
        ...onlyBitcoin,
        bitcoinAddresses: [
          { address: bitcoinAddress, wallet: "холодный" },
          { address: second, wallet: "торговый" },
        ],
      },
      fakeTransport({
        [bitcoinAddress]: addressStats({ chainFunded: 250_000_000, chainSpent: 100_000_000 }),
        // Второй Кошелёк пуст: это ноль Холдингов, а не недоступный Источник.
        [second]: addressStats({ chainFunded: 0, chainSpent: 0 }),
        [PRICES]: { bitcoin: { usd: 50_000 } },
      }),
      noWait,
    );

    expect(snapshot.holdings.map((holding) => [holding.address, holding.wallet])).toEqual([
      [bitcoinAddress, "холодный"],
    ]);
    expect(snapshot.unavailableSources).toEqual([]);
    expect(snapshot.totalValueUsd).toBe(75_000);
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
    evmAddresses: config.evmAddresses,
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

  /**
   * meta главного перп-декса: collateralToken — это ИНДЕКС спотового Актива,
   * которым обеспечены перпы. У главного это 0, то есть USDC; у дексов HIP-3
   * бывает другой — у Felix, например, USDH.
   */
  const perpMeta = { collateralToken: 0, universe: [], marginTables: [] };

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
        meta: perpMeta,
        spotMeta,
        spotClearinghouseState: { balances: [] },
        [PRICES]: { "usd-coin": { usd: 1 } },
      }),
      noWait,
    );

    expect(snapshot.holdings).toHaveLength(1);
    // Перп-счёт Hyperliquid обеспечен USDC, а не абстрактным долларом:
    // equity выражено в нём, и сама площадка показывает его как USDC.
    expect(snapshot.holdings[0]!.asset.symbol).toBe("USDC");
    // Восемь знаков — столько же, сколько у USDC в споте Hyperliquid:
    // на двух знаках дробная часть equity молча срезалась бы.
    expect(snapshot.holdings[0]!.asset.decimals).toBe(8);
    expect(snapshot.holdings[0]!.amount).toBe(123_456_000_000n);
    expect(snapshot.totalValueUsd).toBe(1234.56);
    expect(snapshot.unavailableSources).toEqual([]);
  });

  it("оценивает обеспечение перп-счёта котировкой USDC, а не единицей", async () => {
    // USDC стоит не ровно доллар. Подставить единицу значило бы показывать
    // цену, которой нет, и разойтись с самой площадкой на крупном счёте.
    const snapshot = await buildSnapshot(
      onlyHyperliquid,
      perpTransport({
        clearinghouseState: { marginSummary: { accountValue: "200.0" } },
        meta: perpMeta,
        spotMeta,
        spotClearinghouseState: { balances: [] },
        [PRICES]: { "usd-coin": { usd: 0.9998 } },
      }),
      noWait,
    );

    expect(snapshot.holdings[0]!.priceUsd).toBe(0.9998);
    expect(snapshot.totalValueUsd).toBeCloseTo(199.96, 10);
    expect(snapshot.unpricedAssets).toEqual([]);
  });

  it("сводит обеспечение перп-счёта и спотовый USDC в один Базовый актив", async () => {
    // На дашборде Hyperliquid это две строки — Spot Balance и Perps Balance, —
    // и обе в USDC. Ключи у них разные (число знаков одно, но леджеры разные),
    // а Базовый актив общий.
    const snapshot = await buildSnapshot(
      onlyHyperliquid,
      perpTransport({
        clearinghouseState: { marginSummary: { accountValue: "200.0" } },
        meta: perpMeta,
        spotClearinghouseState: spotState([{ coin: "USDC", token: 0, total: "50.0" }]),
        spotMeta,
        [PRICES]: { "usd-coin": { usd: 1 } },
      }),
      noWait,
    );

    expect(snapshot.holdings.map((holding) => holding.asset.key)).toEqual([
      "hyperliquid:perp:USDC",
      "hyperliquid:USDC",
    ]);
    expect(snapshot.holdings.map((holding) => holding.asset.base)).toEqual(["USDC", "USDC"]);
    expect(snapshot.totalValueUsd).toBe(250);
  });

  it("берёт Актив обеспечения из meta, а не считает его USDC по умолчанию", async () => {
    // У дексов HIP-3 обеспечение своё: у Felix это USDH. Захардкоженный USDC
    // показал бы чужой Актив по чужой цене — и не упал бы при этом.
    const snapshot = await buildSnapshot(
      onlyHyperliquid,
      perpTransport({
        clearinghouseState: { marginSummary: { accountValue: "100.0" } },
        meta: { collateralToken: 360, universe: [], marginTables: [] },
        spotMeta: {
          tokens: [
            ...spotMeta.tokens,
            { name: "USDH", index: 360, weiDecimals: 8, szDecimals: 2 },
          ],
        },
        spotClearinghouseState: { balances: [] },
        [PRICES]: { "usdh-2": { usd: 1.0 } },
      }),
      noWait,
    );

    expect(snapshot.holdings[0]!.asset.symbol).toBe("USDH");
    expect(snapshot.holdings[0]!.asset.key).toBe("hyperliquid:perp:USDH");
    expect(snapshot.holdings[0]!.asset.decimals).toBe(8);
    expect(snapshot.totalValueUsd).toBe(100);
  });

  it("перечисляет Hyperliquid среди не ответивших, если Актив обеспечения не опознан", async () => {
    // Индекс, которого нет в spotMeta. Оценить обеспечение наугад значило бы
    // показать выдуманный Актив; занизить сумму молча — не лучше.
    const snapshot = await buildSnapshot(
      onlyHyperliquid,
      perpTransport({
        clearinghouseState: { marginSummary: { accountValue: "100.0" } },
        meta: { collateralToken: 9999, universe: [], marginTables: [] },
        spotMeta,
        spotClearinghouseState: { balances: [] },
      }),
      noWait,
    );

    expect(snapshot.holdings).toEqual([]);
    expect(snapshot.unavailableSources).toHaveLength(1);
    expect(snapshot.unavailableSources[0]!.reason).toContain("обеспечения");
  });

  it("подписывает Холдинги перп-счётом и спотом порознь", async () => {
    // На одном Адресе в одном Источнике лежат два одинаковых по символу
    // остатка. Без подписи строки раскрытия неотличимы друг от друга.
    const snapshot = await buildSnapshot(
      onlyHyperliquid,
      perpTransport({
        clearinghouseState: { marginSummary: { accountValue: "200.0" } },
        meta: perpMeta,
        spotClearinghouseState: spotState([{ coin: "USDC", token: 0, total: "50.0" }]),
        spotMeta,
        [PRICES]: { "usd-coin": { usd: 1 } },
      }),
      noWait,
    );

    expect(snapshot.holdings.map((holding) => holding.account)).toEqual(["перп", "спот"]);
  });

  it("не читает повторённый Адрес дважды, когда Адреса перп-дексов не заданы явно", async () => {
    // Ветка по умолчанию — рабочая: перп-дексные Адреса задаются, только
    // если владелец отметил хоть один галкой. Повтор здесь удвоил бы деньги
    // при формально полном Снимке, и разрез по Адресу слил бы две записи
    // в одну строку с удвоенной стоимостью — без единой пометки.
    const snapshot = await buildSnapshot(
      {
        evmAddresses: [
          { address: evmAddress, wallet: "холодный" },
          { address: evmAddress.toUpperCase().replace("0X", "0x"), wallet: "торговый" },
        ],
        networks: [],
        perpDexes: { hyperliquid: true },
      },
      perpTransport({
        clearinghouseState: { marginSummary: { accountValue: "100.0" } },
        meta: perpMeta,
        spotMeta,
        spotClearinghouseState: { balances: [] },
        [PRICES]: { "usd-coin": { usd: 1 } },
      }),
      noWait,
    );

    expect(snapshot.holdings).toHaveLength(1);
    expect(snapshot.totalValueUsd).toBe(100);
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

  /**
   * spotMetaAndAssetCtxs как он приходит живьём: пара — это индексы двух
   * Активов и имя, контекст — котировки под именем пары в поле coin.
   * Контексты сопоставляются с парами по имени, не по позиции.
   */
  const maxPair = { tokens: [734, 0], name: "@591", index: 591, isCanonical: false };
  const maxContext = { coin: "@591", markPx: "0.002", midPx: "0.0021" };

  it("оценивает спотовый Актив вне таблицы CoinGecko по котировке самого Hyperliquid", async () => {
    const snapshot = await buildSnapshot(
      onlyHyperliquid,
      perpTransport({
        spotClearinghouseState: spotState([{ coin: "MAX", token: 734, total: "1000.0" }]),
        spotMeta,
        spotMetaAndAssetCtxs: [{ universe: [maxPair] }, [maxContext]],
      }),
      noWait,
    );

    // 1000 MAX по 0,002 USDC — два доллара, а не «без цены».
    expect(snapshot.holdings[0]!.asset.symbol).toBe("MAX");
    expect(snapshot.holdings[0]!.valueUsd).toBeCloseTo(2, 9);
    expect(snapshot.unpricedAssets).toEqual([]);
  });

  it("сопоставляет котировку с парой по имени, а не по позиции в списке", async () => {
    const snapshot = await buildSnapshot(
      onlyHyperliquid,
      perpTransport({
        spotClearinghouseState: spotState([{ coin: "MAX", token: 734, total: "1000.0" }]),
        spotMeta,
        // Контекстов больше, чем пар, и на позиции пары MAX стоит чужая котировка.
        spotMetaAndAssetCtxs: [
          { universe: [maxPair] },
          [{ coin: "PURR/USDC", markPx: "0.1" }, maxContext],
        ],
      }),
      noWait,
    );

    expect(snapshot.holdings[0]!.valueUsd).toBeCloseTo(2, 9);
  });

  it("не берёт котировку пары не к USDC: цена вышла бы в чужих единицах", async () => {
    const snapshot = await buildSnapshot(
      onlyHyperliquid,
      perpTransport({
        spotClearinghouseState: spotState([{ coin: "MAX", token: 734, total: "1000.0" }]),
        spotMeta,
        spotMetaAndAssetCtxs: [
          { universe: [{ ...maxPair, tokens: [734, 150] }] },
          [maxContext],
        ],
      }),
      noWait,
    );

    expect(snapshot.holdings[0]!.valueUsd).toBeUndefined();
    expect(snapshot.unpricedAssets).toEqual(["MAX"]);
  });

  it("нулевая котировка ценой не считается", async () => {
    const snapshot = await buildSnapshot(
      onlyHyperliquid,
      perpTransport({
        spotClearinghouseState: spotState([{ coin: "MAX", token: 734, total: "1000.0" }]),
        spotMeta,
        spotMetaAndAssetCtxs: [{ universe: [maxPair] }, [{ coin: "@591", markPx: "0", midPx: null }]],
      }),
      noWait,
    );

    expect(snapshot.unpricedAssets).toEqual(["MAX"]);
  });

  it("предпочитает CoinGecko, пока Актив есть в таблице, и котировки не спрашивает", async () => {
    const asked: string[] = [];
    const snapshot = await buildSnapshot(
      onlyHyperliquid,
      perpTransport(
        {
          spotClearinghouseState: spotState([{ coin: "HYPE", token: 150, total: "1.0" }]),
          spotMeta,
          [PRICES]: { hyperliquid: { usd: 40 } },
        },
        asked,
      ),
      noWait,
    );

    expect(snapshot.totalValueUsd).toBe(40);
    expect(asked.some((request) => request.includes("spotMetaAndAssetCtxs"))).toBe(false);
  });

  it("отказ котировок не делает Источник недоступным: Актив остаётся без цены", async () => {
    const snapshot = await buildSnapshot(
      onlyHyperliquid,
      perpTransport({
        spotClearinghouseState: spotState([
          { coin: "HYPE", token: 150, total: "1.0" },
          { coin: "MAX", token: 734, total: "1000.0" },
        ]),
        spotMeta,
        spotMetaAndAssetCtxs: () => {
          throw new Error("500");
        },
        [PRICES]: { hyperliquid: { usd: 40 } },
      }),
      noWait,
    );

    expect(snapshot.unavailableSources).toEqual([]);
    expect(snapshot.totalValueUsd).toBe(40);
    expect(snapshot.unpricedAssets).toEqual(["MAX"]);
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
    // meta здесь не спрашивается: перп-счёт пуст, и описывать нечего.
    expect(asked).toEqual(["clearinghouseState", "spotClearinghouseState", "spotMeta"]);
  });

  it("спрашивает Актив обеспечения только у непустого перп-счёта", async () => {
    const requests: string[] = [];
    await buildSnapshot(
      onlyHyperliquid,
      perpTransport(
        {
          clearinghouseState: { marginSummary: { accountValue: "200.0" } },
          meta: perpMeta,
          spotMeta,
          spotClearinghouseState: { balances: [] },
          [PRICES]: { "usd-coin": { usd: 1 } },
        },
        requests,
      ),
      noWait,
    );

    const asked = requests
      .filter((request) => request.includes(HYPERLIQUID))
      .map((request) => request.split(" ")[1]);
    // spotMeta раньше meta: описания Активов нужны, чтобы превратить индекс
    // collateralToken в символ и число знаков.
    expect(asked).toEqual(["clearinghouseState", "spotMeta", "meta", "spotClearinghouseState"]);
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
    expect(holding.address).toBe(evmAddress);
    // Число знаков у спотового USDC на Hyperliquid — восемь, а не шесть,
    // поэтому ключ агрегации несёт в себе Источник.
    expect(holding.asset.decimals).toBe(8);
    expect(holding.asset.key).toBe("hyperliquid:USDC");
  });

  it("перечисляет Hyperliquid среди не ответивших, не отменяя остальные Источники", async () => {
    const snapshot = await buildSnapshot(
      { ...onlyHyperliquid, networks: [ethereum] },
      perpTransport({
        "ethereum-rpc.publicnode.com": evmBalances([1_500_000_000_000_000_000n]),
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
    evmAddresses: config.evmAddresses,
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
      l1_address: evmAddress,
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

  it("не считает нулём остаток, пришедший не строкой", async () => {
    // «Не строка» значит «ответ не разобран», а не «нуль»: молчаливый ноль
    // убрал бы из суммы весь остаток при формально полном Снимке. У соседнего
    // Hyperliquid этот барьер стоит, у Lighter его не было.
    const snapshot = await buildSnapshot(
      onlyLighter,
      perpTransport({
        "/account": accounts({
          ...account([{ asset_id: 3, balance: "0.000000" }]),
          assets: [
            {
              symbol: "",
              asset_id: 3,
              balance: 100,
              locked_balance: 0,
              margin_balance: 0,
              margin_mode: "disabled",
            },
          ],
        } as unknown as ReturnType<typeof account>),
        assetDetails,
      }),
      noWait,
    );

    expect(snapshot.holdings).toEqual([]);
    expect(snapshot.unavailableSources).toHaveLength(1);
    expect(snapshot.unavailableSources[0]!.reason).toContain("Lighter отдал остаток");
  });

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
        "ethereum-rpc.publicnode.com": evmBalances([1_500_000_000_000_000_000n]),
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
    expect(holding.address).toBe(evmAddress);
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
    expect(asked).toContain(evmAddress);
  });
});

describe("Lighter Robinhood", () => {
  // Маршруты называют хост: у двух деплоев одинаковые пути, и ключ "/account"
  // ответил бы за оба сразу, не проверив, к кому Источник на самом деле пошёл.
  const RH_ACCOUNT = "api.rh.lighter.xyz/api/v1/account";
  const RH_DETAILS = "api.rh.lighter.xyz/api/v1/assetDetails";
  const MAIN_ACCOUNT = `${LIGHTER}/api/v1/account`;
  const MAIN_DETAILS = `${LIGHTER}/api/v1/assetDetails`;

  const onlyRobinhood: Config = {
    evmAddresses: config.evmAddresses,
    networks: [],
    // Явно: справочник включает все площадки, а тест — про одну.
    perpDexes: { hyperliquid: false, lighter: false, "lighter-rh": true },
  };

  function accountWith(asset_id: number, symbol: string, margin: string) {
    return {
      code: 200,
      total: 1,
      accounts: [
        {
          account_index: 54827,
          positions: [],
          assets: [
            {
              asset_id,
              symbol,
              balance: "0.000000",
              locked_balance: "0.000000",
              margin_balance: margin,
            },
          ],
        },
      ],
    };
  }

  const usdgDetails = {
    code: 200,
    asset_details: [{ asset_id: 3, symbol: "USDG", decimals: 6, index_price: "1.000000" }],
  };

  it("читает маржу USDG по API Robinhood", async () => {
    const log: string[] = [];
    const snapshot = await buildSnapshot(
      // Через справочник, как в приложении: стабильность USDG — его умолчание.
      withReference(onlyRobinhood).config,
      perpTransport(
        {
          [RH_ACCOUNT]: accountWith(3, "USDG", "1141.380152"),
          [RH_DETAILS]: usdgDetails,
          [PRICES]: {},
        },
        log,
      ),
      noWait,
    );

    expect(snapshot.unavailableSources).toEqual([]);
    expect(snapshot.holdings).toHaveLength(1);
    const holding = snapshot.holdings[0]!;
    expect(holding.sourceId).toBe("lighter-rh");
    expect(holding.asset.key).toBe("lighter-rh:USDG");
    expect(holding.asset.stable).toBe(true);
    expect(holding.asset.base).toBe("USDG");
    expect(holding.asset.price).toEqual({ kind: "fixed", priceUsd: 1, venue: "Lighter Robinhood" });
    expect(holding.amount).toBe(1_141_380_152n);
    const perpRequests = log.filter((url) => !url.includes(PRICES));
    expect(perpRequests.length).toBeGreaterThan(0);
    expect(perpRequests.every((url) => url.includes("api.rh.lighter.xyz"))).toBe(true);
  });

  it("аккаунта нет — ноль Холдингов, а не отказ", async () => {
    const log: string[] = [];
    const snapshot = await buildSnapshot(
      onlyRobinhood,
      perpTransport(
        {
          [RH_ACCOUNT]: () => {
            throw new HttpError(RH_ACCOUNT, 400, { code: 21100, message: "account not found" });
          },
          [RH_DETAILS]: usdgDetails,
          [PRICES]: {},
        },
        log,
      ),
      noWait,
    );

    // Без этой проверки тест прошёл бы и без Источника вовсе.
    expect(log.some((url) => url.includes(RH_ACCOUNT))).toBe(true);
    expect(snapshot.holdings).toEqual([]);
    expect(snapshot.unavailableSources).toEqual([]);
  });

  it("обычный Lighter и Robinhood — разные строки при одном symbol", async () => {
    const snapshot = await buildSnapshot(
      { ...onlyRobinhood, perpDexes: { lighter: true, "lighter-rh": true } },
      perpTransport({
        [MAIN_ACCOUNT]: accountWith(110, "NVDA", "2.000000"),
        [MAIN_DETAILS]: {
          code: 200,
          asset_details: [{ asset_id: 110, symbol: "NVDA", decimals: 6, index_price: "153.6" }],
        },
        [RH_ACCOUNT]: accountWith(9, "NVDA", "1.000000"),
        [RH_DETAILS]: {
          code: 200,
          asset_details: [{ asset_id: 9, symbol: "NVDA", decimals: 6, index_price: "153.6" }],
        },
        [PRICES]: {},
      }),
      noWait,
    );

    expect(snapshot.holdings.map((holding) => holding.asset.key).sort()).toEqual([
      "lighter-rh:NVDA",
      "lighter:NVDA",
    ]);
  });

  it("отказ Robinhood не роняет обычный Lighter", async () => {
    const snapshot = await buildSnapshot(
      { ...onlyRobinhood, perpDexes: { lighter: true, "lighter-rh": true } },
      perpTransport({
        [MAIN_ACCOUNT]: accountWith(3, "USDC", "5.000000"),
        [MAIN_DETAILS]: {
          code: 200,
          asset_details: [{ asset_id: 3, symbol: "USDC", decimals: 6, index_price: "1.000000" }],
        },
        [RH_ACCOUNT]: () => {
          throw new Error("Lighter Robinhood недоступен");
        },
        [RH_DETAILS]: usdgDetails,
        [PRICES]: {},
      }),
      noWait,
    );

    expect(snapshot.holdings.map((holding) => holding.sourceId)).toEqual(["lighter"]);
    expect(snapshot.unavailableSources.map((source) => source.sourceId)).toEqual(["lighter-rh"]);
  });

  it("включён без Адресов — честный отказ", async () => {
    const snapshot = await buildSnapshot(
      { evmAddresses: [], networks: [], perpDexes: { "lighter-rh": true, addresses: [] } },
      fakeTransport({ [PRICES]: {} }),
      noWait,
    );

    expect(snapshot.unavailableSources.map((source) => source.sourceId)).toEqual(["lighter-rh"]);
    expect(snapshot.unavailableSources[0]!.reason).toContain("не задан ни один EVM-Адрес");
  });
});

describe("перп-дексы вместе", () => {
  it("без единого EVM-Адреса не спрашиваются и Полноту не портят", async () => {
    // Перп-дексы теперь включены всегда, как Сети. Владелец, который следит
    // только за биткоином, не должен видеть три не ответивших Источника.
    const snapshot = await buildSnapshot(
      {
        evmAddresses: [],
        networks: [],
        perpDexes: { hyperliquid: true, lighter: true, "lighter-rh": true },
      },
      fakeTransport({ [PRICES]: {} }),
      noWait,
    );

    expect(snapshot.unavailableSources).toEqual([]);
    expect(snapshot.holdings).toEqual([]);
  });


  const bothPerpDexes: Config = {
    evmAddresses: config.evmAddresses,
    networks: [],
    perpDexes: { hyperliquid: true, lighter: true },
  };

  const spotMeta = { tokens: [{ name: "USDC", index: 0, weiDecimals: 8, szDecimals: 8 }] };

  it("не даёт включённому перп-дексу молча пропасть без Адресов", async () => {
    // Владелец закомментировал единственную строку в addresses. Источник
    // объявлен включённым, средства на нём есть, но спрашивать не о ком —
    // молча выбросить его значило бы занизить сумму при пустой Полноте.
    const snapshot = await buildSnapshot(
      {
        evmAddresses: [],
        networks: [],
        perpDexes: { hyperliquid: true, lighter: true, addresses: [] },
      },
      fakeTransport({ [PRICES]: {} }),
      noWait,
    );

    expect(snapshot.unavailableSources.map((source) => source.sourceId).sort()).toEqual([
      "hyperliquid",
      "lighter",
    ]);
    expect(snapshot.unavailableSources[0]!.reason).toContain("не задан ни один EVM-Адрес");
  });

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
      { evmAddresses: config.evmAddresses, networks: [] },
      perpTransport({}, requests),
      noWait,
    );

    expect(requests).toEqual([]);
    expect(snapshot.unavailableSources).toEqual([]);
    expect(snapshot.totalValueUsd).toBe(0);
  });

  /**
   * Счёт на перп-дексе обычно привязан к одному Адресу, поэтому Адреса для них
   * задаются явно, а перебор всех остаётся умолчанием: при переезде средств
   * конфигурацию править не придётся.
   */
  describe("несколько EVM-Адресов", () => {
    const cold = { address: "0xc01d000000000000000000000000000000000001", wallet: "холодный" };
    const hot = { address: "0x8077000000000000000000000000000000000002", wallet: "торговый" };

    /** Спот есть только у торгового Кошелька; у холодного счёта нет вовсе. */
    function perpAddressTransport(log: string[]): Transport {
      return async (url, init) => {
        if (url.includes(PRICES)) {
          return { "usd-coin": { usd: 1 } };
        }
        if (url.includes(HYPERLIQUID)) {
          const body = JSON.parse(init!.body!) as { type: string; user?: string };
          log.push(`hyperliquid ${body.type}${body.user === undefined ? "" : ` ${body.user}`}`);
          if (body.type === "spotMeta") {
            return spotMeta;
          }
          if (body.type === "clearinghouseState") {
            return EMPTY_PERP;
          }
          return body.user === hot.address ? hyperliquidSpot : { balances: [] };
        }
        if (url.includes("/assetDetails")) {
          log.push("lighter assetDetails");
          return lighterDetails;
        }
        const asked = new URL(url).searchParams.get("value")!;
        log.push(`lighter ${asked}`);
        if (asked !== hot.address) {
          // Так Lighter отвечает про Адрес без счёта: статус 400 и код в теле.
          throw new HttpError(url, 400, { code: 21100, message: "account not found" });
        }
        return lighterAccount;
      };
    }

    it("читает перп-дексы по всем EVM-Адресам, когда явных не указано", async () => {
      const log: string[] = [];

      const snapshot = await buildSnapshot(
        { evmAddresses: [cold, hot], networks: [], perpDexes: { hyperliquid: true, lighter: true } },
        perpAddressTransport(log),
        noWait,
      );

      // Перебор всех Адресов — безопасное умолчание: Адрес без счёта честно
      // даёт ноль Холдингов, а не недоступный Источник.
      expect(log.filter((entry) => entry.startsWith("hyperliquid clearinghouseState"))).toEqual([
        `hyperliquid clearinghouseState ${cold.address}`,
        `hyperliquid clearinghouseState ${hot.address}`,
      ]);
      expect(log.filter((entry) => entry.startsWith("lighter 0x"))).toEqual([
        `lighter ${cold.address}`,
        `lighter ${hot.address}`,
      ]);

      // Средства нашлись только на торговом Кошельке — и подписаны им.
      expect(
        snapshot.holdings.map((holding) => `${holding.sourceId}:${holding.wallet}`),
      ).toEqual(["hyperliquid:торговый", "lighter:торговый"]);
      expect(snapshot.holdings.map((holding) => holding.address)).toEqual([
        hot.address,
        hot.address,
      ]);
      expect(snapshot.unavailableSources).toEqual([]);
    });

    it("читает перп-дексы только по указанным Адресам", async () => {
      const log: string[] = [];

      const snapshot = await buildSnapshot(
        {
          evmAddresses: [cold, hot],
          networks: [],
          // Счёт привязан к торговому Кошельку: спрашивать про холодный —
          // это два заведомо пустых запроса на каждое обновление.
          perpDexes: { hyperliquid: true, lighter: true, addresses: [hot.address] },
        },
        perpAddressTransport(log),
        noWait,
      );

      expect(log.filter((entry) => entry.includes(cold.address))).toEqual([]);
      expect(log.filter((entry) => entry.startsWith("hyperliquid clearinghouseState"))).toEqual([
        `hyperliquid clearinghouseState ${hot.address}`,
      ]);
      expect(log.filter((entry) => entry.startsWith("lighter 0x"))).toEqual([
        `lighter ${hot.address}`,
      ]);

      // Ярлык Кошелька не переобъявляется: он взят у одноимённого EVM-Адреса.
      expect(snapshot.holdings.map((holding) => holding.wallet)).toEqual([
        "торговый",
        "торговый",
      ]);
      expect(snapshot.totalValueUsd).toBe(5.25);
    });

    it("спрашивает описания Активов один раз на все Адреса", async () => {
      const log: string[] = [];

      await buildSnapshot(
        {
          evmAddresses: [cold, hot, { address: "0x5aae000000000000000000000000000000000003" }],
          networks: [],
          perpDexes: { hyperliquid: true, lighter: true },
        },
        perpAddressTransport(log),
        noWait,
      );

      // Описания Активов от Адреса не зависят: спрашивать их на каждый Адрес
      // значило бы платить запросом за каждый Кошелёк.
      expect(log.filter((entry) => entry === "hyperliquid spotMeta")).toHaveLength(1);
      expect(log.filter((entry) => entry === "lighter assetDetails")).toHaveLength(1);
    });

    it("даёт одну запись в Полноте на перп-декс, а не по одной на Адрес", async () => {
      const snapshot = await buildSnapshot(
        {
          evmAddresses: [cold, hot],
          networks: [],
          perpDexes: { hyperliquid: true, lighter: true },
        },
        async (url) => {
          if (url.includes(PRICES)) {
            return {};
          }
          throw new HttpError(url, 503, undefined);
        },
        noWait,
      );

      expect(snapshot.unavailableSources.map((source) => source.sourceId)).toEqual([
        "hyperliquid",
        "lighter",
      ]);
    });
  });
});

describe("Tron", () => {
  const TRONGRID = "api.trongrid.io";

  /** Живой Адрес и его hex-форма: контрольная сумма base58 у обоих сходится. */
  const tronAddress = "TMuA6YqfCeX8EhbfYEg5y7S4DqzSJireY9";
  const ownerHex = "4182dd6b9966724ae2fdc79b416c7588da67ff1b35";

  const usdtContract = "TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t";
  const usdtHex = "41a614f803b6fd780986a42c78ec9c7f77e6ded13c";

  const usdt: TokenAsset = {
    key: "tron:TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t",
    symbol: "USDT",
    decimals: 6,
    stable: true,
    price: { kind: "coin", id: "tether" },
    contract: usdtContract,
  };

  const onlyTron: Config = {
    evmAddresses: config.evmAddresses,
    networks: [],
    tronAddresses: [{ address: tronAddress }],
    tronTokens: [usdt],
  };

  /** Слово из тридцати двух байт, как его отдаёт constant_result. */
  function balanceOf(amount: bigint) {
    return { result: { result: true }, constant_result: [amount.toString(16).padStart(64, "0")] };
  }

  /** Состояние Адреса, как его отдаёт /v1/accounts. */
  function account(fields: Record<string, unknown>) {
    return { data: [{ address: ownerHex, ...fields }], success: true, meta: { page_size: 1 } };
  }

  /** Адрес без активации: узел ответил успехом, состояния нет. */
  const notActivated = { data: [], success: true, meta: { page_size: 1 } };

  /**
   * Фейковый TronGrid. Остатки Активов приходят POST-ами на один и тот же адрес
   * и различаются телом, поэтому ответ подбирается по адресу контракта из тела;
   * в `log` запрос попадает адресом вместе с этим контрактом.
   */
  function tronTransport(routes: Record<string, Route>, log?: string[]): Transport {
    return async (url, init) => {
      const contract =
        init?.body === undefined
          ? undefined
          : (JSON.parse(init.body) as { contract_address?: string }).contract_address;
      const target = contract === undefined ? url : `${url} ${contract}`;
      log?.push(target);

      const key = Object.keys(routes).find((candidate) => target.includes(candidate));
      if (key === undefined) {
        throw new Error(`Фейковый transport не знает запроса: ${target}`);
      }
      const route = routes[key];
      return typeof route === "function" ? (route as () => unknown)() : route;
    };
  }

  /** Пауза, которую Источник попросил выждать: тест её записывает, а не ждёт. */
  function recordedWaits() {
    const waits: number[] = [];
    const sleep = async (ms: number): Promise<void> => {
      waits.push(ms);
    };
    return { waits, options: { attempts: 2, sleep } };
  }

  it("читает TRX и TRC20 фиксированного списка", async () => {
    const snapshot = await buildSnapshot(
      onlyTron,
      tronTransport({
        // 35.216519 TRX в сунах, некавыченным числом JSON — так его и отдают.
        [`/v1/accounts/${ownerHex}`]: account({ balance: 35_216_519 }),
        [usdtHex]: balanceOf(3_100_000n),
        [PRICES]: { tron: { usd: 0.34 }, tether: { usd: 1 } },
      }),
      noWait,
    );

    expect(snapshot.holdings.map((holding) => holding.asset.symbol)).toEqual(["TRX", "USDT"]);
    expect(snapshot.holdings.map((holding) => holding.amount)).toEqual([35_216_519n, 3_100_000n]);
    // Шесть знаков у обоих: восемнадцать завысили бы количество в 10^12 раз.
    expect(snapshot.holdings.map((holding) => holding.asset.decimals)).toEqual([6, 6]);
    expect(snapshot.holdings[0]!.sourceKind).toBe("onchain");
    expect(snapshot.holdings[0]!.address).toBe(tronAddress);
    expect(snapshot.unavailableSources).toEqual([]);
  });

  it("спрашивает Активы у контрактов, а Адрес переводит в hex", async () => {
    const requests: string[] = [];

    await buildSnapshot(
      onlyTron,
      tronTransport(
        {
          [`/v1/accounts/${ownerHex}`]: account({ balance: 1 }),
          [usdtHex]: balanceOf(1n),
          [PRICES]: { tron: { usd: 0.34 }, tether: { usd: 1 } },
        },
        requests,
      ),
      noWait,
    );

    // Адрес ушёл в hex-форме с префиксом 41, а не ловеркейсом base58,
    // на котором ломается контрольная сумма.
    expect(requests[0]).toBe(`https://api.trongrid.io/v1/accounts/${ownerHex}`);
    expect(requests[1]).toBe(
      `https://api.trongrid.io/wallet/triggerconstantcontract ${usdtHex}`,
    );
  });

  it("складывает застейканный и делегированный TRX со свободным остатком", async () => {
    const snapshot = await buildSnapshot(
      onlyTron,
      tronTransport({
        // Корзины стейка в balance не входят: один только свободный остаток
        // занизил бы сумму владельца в разы (ADR-0004).
        [`/v1/accounts/${ownerHex}`]: account({
          balance: 1_000_000,
          frozenV2: [{ amount: 2_000_000 }, { amount: 3_000_000, type: "ENERGY" }, { type: "TRON_POWER" }],
          unfrozenV2: [{ unfreeze_amount: 4_000_000, unfreeze_expire_time: 1_788_421_389_000 }],
          delegated_frozenV2_balance_for_bandwidth: 5_000_000,
          frozen: [{ frozen_balance: 7_000_000, expire_time: 1_650_944_973_000 }],
          account_resource: {
            delegated_frozenV2_balance_for_energy: 6_000_000,
            // Чужой стейк, делегированный владельцу: это не его деньги.
            acquired_delegated_frozenV2_balance_for_energy: 900_000_000,
          },
        }),
        [usdtHex]: balanceOf(0n),
        [PRICES]: { tron: { usd: 0.5 }, tether: { usd: 1 } },
      }),
      noWait,
    );

    expect(snapshot.holdings).toHaveLength(1);
    expect(snapshot.holdings[0]!.amount).toBe(28_000_000n);
    expect(snapshot.totalValueUsd).toBe(14);
  });

  it("считает отсутствующий ключ balance нулём TRX, не роняя Источник", async () => {
    const snapshot = await buildSnapshot(
      onlyTron,
      tronTransport({
        // Ровно ноль TRX: ключа balance в объекте нет вовсе. Уронить из-за
        // этого Источник значило бы потерять весь TRC20 Адреса.
        [`/v1/accounts/${ownerHex}`]: account({
          create_time: 1_533_891_702_000,
          trc20: [{ [usdtContract]: "103712923" }],
        }),
        [usdtHex]: balanceOf(103_712_923n),
        [PRICES]: { tron: { usd: 0.34 }, tether: { usd: 1 } },
      }),
      noWait,
    );

    expect(snapshot.holdings.map((holding) => holding.asset.symbol)).toEqual(["USDT"]);
    expect(snapshot.holdings[0]!.amount).toBe(103_712_923n);
    expect(snapshot.unavailableSources).toEqual([]);
  });

  it("читает TRC20 Адреса без активации, а не выдаёт его за пустой", async () => {
    const snapshot = await buildSnapshot(
      onlyTron,
      tronTransport({
        // Адрес никогда не получал TRX: состояния нет, но TRC20 он держит.
        // Прочитать этот ответ как «средств нет» значило бы занизить сумму
        // на весь остаток при формально полном Снимке.
        [`/v1/accounts/${ownerHex}`]: notActivated,
        [usdtHex]: balanceOf(478_391_200n),
        [PRICES]: { tron: { usd: 0.34 }, tether: { usd: 1 } },
      }),
      noWait,
    );

    expect(snapshot.holdings.map((holding) => holding.asset.symbol)).toEqual(["USDT"]);
    expect(snapshot.holdings[0]!.amount).toBe(478_391_200n);
    expect(snapshot.totalValueUsd).toBe(478.3912);
    expect(snapshot.unavailableSources).toEqual([]);
  });

  it("не берёт состав Активов из массива trc20", async () => {
    const requests: string[] = [];
    const scamContract = "TS6dcmkzuthz48t3HsWEmGxKGtv19icco1";

    const snapshot = await buildSnapshot(
      onlyTron,
      tronTransport(
        {
          // В массиве лежит нарисованный для фишинга баланс с чужим symbol.
          // Состав задаёт конфигурация, а не ответ узла (ADR-0002).
          [`/v1/accounts/${ownerHex}`]: account({
            balance: 1_000_000,
            // Значение USDT в массиве намеренно расходится с ответом контракта:
            // так видно, что состав и количество взяты не отсюда.
            trc20: [
              { [scamContract]: "999666888000000000000000001" },
              { [usdtContract]: "999999999" },
            ],
          }),
          [usdtHex]: balanceOf(3_100_000n),
          [PRICES]: { tron: { usd: 0.34 }, tether: { usd: 1 } },
        },
        requests,
      ),
      noWait,
    );

    expect(snapshot.holdings.map((holding) => holding.asset.symbol)).toEqual(["TRX", "USDT"]);
    expect(snapshot.holdings[1]!.amount).toBe(3_100_000n);
    expect(requests.some((url) => url.includes(scamContract))).toBe(false);
  });

  it("сохраняет восемнадцатизначное количество без потери разрядов", async () => {
    const bigToken: TokenAsset = { ...usdt, key: "tron:big", symbol: "BIG", decimals: 18 };

    const snapshot = await buildSnapshot(
      { ...onlyTron, tronTokens: [bigToken] },
      tronTransport({
        [`/v1/accounts/${ownerHex}`]: notActivated,
        // Приведение к числу с плавающей точкой дало бы 9.99666888e+26.
        [usdtHex]: balanceOf(999_666_888_000_000_000_000_000_001n),
        [PRICES]: { tron: { usd: 0.34 }, tether: { usd: 1 } },
      }),
      noWait,
    );

    expect(snapshot.holdings[0]!.amount).toBe(999_666_888_000_000_000_000_000_001n);
  });

  it("не выдаёт неудачный вызов контракта за нулевой остаток", async () => {
    const snapshot = await buildSnapshot(
      onlyTron,
      tronTransport({
        [`/v1/accounts/${ownerHex}`]: account({ balance: 1_000_000 }),
        // Неудача приходит статусом 200 и телом без constant_result.
        [usdtHex]: { result: { code: "CONTRACT_VALIDATE_ERROR", message: "536d61" } },
        [PRICES]: { tron: { usd: 0.34 } },
      }),
      noWait,
    );

    expect(snapshot.holdings).toEqual([]);
    expect(snapshot.unavailableSources.map((source) => source.sourceId)).toEqual(["tron"]);
    expect(snapshot.unavailableSources[0]!.reason).toContain("CONTRACT_VALIDATE_ERROR");
  });

  it("не выдаёт не-uint256 ответ контракта за астрономический остаток", async () => {
    const snapshot = await buildSnapshot(
      onlyTron,
      tronTransport({
        [`/v1/accounts/${ownerHex}`]: account({ balance: 1_000_000 }),
        // Успешный вызов, вернувший строку вместо числа: 192 hex-символа
        // ABI-кодированного symbol(). BigInt проглотил бы это молча.
        [usdtHex]: {
          result: { result: true },
          constant_result: [
            "0000000000000000000000000000000000000000000000000000000000000020" +
              "0000000000000000000000000000000000000000000000000000000000000004" +
              "5553445400000000000000000000000000000000000000000000000000000000",
          ],
        },
        [PRICES]: { tron: { usd: 0.34 } },
      }),
      noWait,
    );

    expect(snapshot.holdings).toEqual([]);
    expect(snapshot.unavailableSources.map((source) => source.sourceId)).toEqual(["tron"]);
    expect(snapshot.unavailableSources[0]!.reason).toContain("256-битным");
  });

  it("не считает Актив с нулевым остатком Холдингом", async () => {
    const snapshot = await buildSnapshot(
      onlyTron,
      tronTransport({
        [`/v1/accounts/${ownerHex}`]: notActivated,
        [usdtHex]: balanceOf(0n),
        [PRICES]: { tron: { usd: 0.34 }, tether: { usd: 1 } },
      }),
      noWait,
    );

    expect(snapshot.holdings).toEqual([]);
    expect(snapshot.totalValueUsd).toBe(0);
    expect(snapshot.unavailableSources).toEqual([]);
  });

  it("отвергает Адрес в форме 0x вместо тихого нуля", async () => {
    const requests: string[] = [];

    const snapshot = await buildSnapshot(
      // Та же форма, в которой лежит evmAddress: TronGrid принял бы её
      // и ответил успехом с пустым состоянием.
      { ...onlyTron, tronAddresses: [{ address: "0xa614f803b6fd780986a42c78ec9c7f77e6ded13c" }] },
      tronTransport(
        {
          [TRONGRID]: notActivated,
          [PRICES]: { tron: { usd: 0.34 } },
        },
        requests,
      ),
      noWait,
    );

    expect(requests.some((url) => url.includes(TRONGRID))).toBe(false);
    expect(snapshot.unavailableSources.map((source) => source.sourceId)).toEqual(["tron"]);
    expect(snapshot.unavailableSources[0]!.reason).toContain("0x");
  });

  it("не выдаёт опечатку в Адресе за пустой Адрес", async () => {
    const snapshot = await buildSnapshot(
      // Один символ изменён: контрольная сумма base58check не сходится.
      { ...onlyTron, tronAddresses: [{ address: "TMuA6YqfCeX8EhbfYEg5y7S4DqzSJireY8" }] },
      tronTransport({
        [TRONGRID]: notActivated,
        [PRICES]: { tron: { usd: 0.34 } },
      }),
      noWait,
    );

    expect(snapshot.holdings).toEqual([]);
    expect(snapshot.unavailableSources.map((source) => source.sourceId)).toEqual(["tron"]);
    expect(snapshot.unavailableSources[0]!.reason).toContain("Контрольная сумма");
  });

  it("принимает Адрес, записанный в hex с префиксом 41", async () => {
    const snapshot = await buildSnapshot(
      { ...onlyTron, tronAddresses: [{ address: ownerHex }] },
      tronTransport({
        [`/v1/accounts/${ownerHex}`]: account({ balance: 35_216_519 }),
        [usdtHex]: balanceOf(0n),
        [PRICES]: { tron: { usd: 0.34 } },
      }),
      noWait,
    );

    expect(snapshot.holdings.map((holding) => holding.amount)).toEqual([35_216_519n]);
    expect(snapshot.unavailableSources).toEqual([]);
  });

  it("разносит запросы к TronGrid во времени", async () => {
    const { waits, options } = recordedWaits();

    await buildSnapshot(
      onlyTron,
      tronTransport({
        [`/v1/accounts/${ownerHex}`]: account({ balance: 1_000_000 }),
        [usdtHex]: balanceOf(3_100_000n),
        [PRICES]: { tron: { usd: 0.34 }, tether: { usd: 1 } },
      }),
      options,
    );

    // Без ключа TronGrid отдаёт ровно один запрос в секунду: залпом
    // прочиталась бы часть Активов, а остальные ушли бы в 429.
    expect(waits.filter((ms) => ms > 1000)).toHaveLength(1);
  });

  it("выжидает суспензию TronGrid после превышения лимита", async () => {
    const { waits, options } = recordedWaits();
    let refused = false;

    const snapshot = await buildSnapshot(
      onlyTron,
      tronTransport({
        [`/v1/accounts/${ownerHex}`]: () => {
          if (refused) {
            return account({ balance: 1_000_000 });
          }
          refused = true;
          // Лимит превышен: обслуживание суспендировано на пять секунд,
          // ни одного заголовка ratelimit в ответе нет.
          throw new HttpError(`${TRONGRID}/v1/accounts`, 429, {
            Error: "request rate exceeded the allowed_rps(1), and the query server is suspended for 5 s.",
          });
        },
        [usdtHex]: balanceOf(3_100_000n),
        [PRICES]: { tron: { usd: 0.34 }, tether: { usd: 1 } },
      }),
      options,
    );

    // Повторная попытка не бьёт в TronGrid посреди суспензии, поэтому
    // Источник дочитывается, а не объявляется недоступным.
    expect(waits.some((ms) => ms > 5000)).toBe(true);
    expect(snapshot.holdings.map((holding) => holding.asset.symbol)).toEqual(["TRX", "USDT"]);
    expect(snapshot.unavailableSources).toEqual([]);
  });

  it("не отменяет остальные Источники, когда TronGrid недоступен", async () => {
    const snapshot = await buildSnapshot(
      { ...onlyTron, networks: [ethereum] },
      tronTransport({
        "ethereum-rpc.publicnode.com": evmBalances([1_500_000_000_000_000_000n]),
        [TRONGRID]: () => {
          throw new Error("TronGrid недоступен");
        },
        [PRICES]: { ethereum: { usd: 2000 }, tron: { usd: 0.34 } },
      }),
      noWait,
    );

    expect(snapshot.totalValueUsd).toBe(3000);
    expect(snapshot.unavailableSources.map((source) => source.sourceId)).toEqual(["tron"]);
    expect(snapshot.unavailableSources[0]!.title).toBe("Tron");
  });

  it("не спрашивает TronGrid, когда Адрес не задан", async () => {
    const requests: string[] = [];

    const snapshot = await buildSnapshot(
      { evmAddresses: config.evmAddresses, networks: [], tronTokens: [usdt] },
      tronTransport({ [TRONGRID]: notActivated }, requests),
      noWait,
    );

    expect(requests).toEqual([]);
    expect(snapshot.unavailableSources).toEqual([]);
  });

  it("кладёт цену по адресу контракта, отданному в исходном регистре", async () => {
    const byContract: TokenAsset = {
      ...usdt,
      price: { kind: "contract", platform: "tron", contract: usdtContract },
    };

    const snapshot = await buildSnapshot(
      { ...onlyTron, tronTokens: [byContract] },
      tronTransport({
        [`/v1/accounts/${ownerHex}`]: notActivated,
        [usdtHex]: balanceOf(3_100_000n),
        // CoinGecko возвращает ключ в исходном смешанном регистре, даже если
        // спросить ловеркейсом: в base58 регистр значащий.
        [PRICES]: { [usdtContract]: { usd: 0.999977 } },
      }),
      noWait,
    );

    expect(snapshot.holdings[0]!.priceUsd).toBe(0.999977);
    expect(snapshot.unpricedAssets).toEqual([]);
  });

  it("не читает один Адрес дважды, записанный в base58 и в hex", async () => {
    // Обе записи документированы как допустимые, и обе приводятся к одному
    // ownerHex. Повтор удвоил бы TRX и каждый TRC20 при формально полном
    // Снимке — а в разрезе по Адресу дал бы две строки с одними деньгами.
    const asked: string[] = [];

    const snapshot = await buildSnapshot(
      {
        ...onlyTron,
        tronAddresses: [{ address: tronAddress }, { address: ownerHex }],
      },
      async (url, init) => {
        if (url.includes(PRICES)) {
          return { tron: { usd: 0.3 }, tether: { usd: 1 } };
        }
        if (url.includes("/v1/accounts/")) {
          asked.push(url.slice(url.lastIndexOf("/") + 1));
          return account({ balance: 1_000_000 });
        }
        const owner = (JSON.parse(init!.body!) as { owner_address: string }).owner_address;
        asked.push(`balanceOf ${owner}`);
        return balanceOf(3_100_000n);
      },
      noWait,
    );

    expect(asked).toEqual([ownerHex, `balanceOf ${ownerHex}`]);
    expect(snapshot.holdings.map((holding) => holding.asset.symbol)).toEqual(["TRX", "USDT"]);
    expect(snapshot.totalValueUsd).toBeCloseTo(0.3 + 3.1, 10);
  });

  it("читает несколько Адресов одним Источником", async () => {
    // Второй Адрес записан в hex с префиксом 41 — TronGrid принимает обе записи.
    const secondHex = "41f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0";
    const asked: string[] = [];

    const snapshot = await buildSnapshot(
      {
        ...onlyTron,
        tronAddresses: [
          { address: tronAddress, wallet: "холодный" },
          { address: secondHex, wallet: "торговый" },
        ],
      },
      async (url, init) => {
        if (url.includes(PRICES)) {
          return { tron: { usd: 0.3 }, tether: { usd: 1 } };
        }
        if (url.includes("/v1/accounts/")) {
          asked.push(url.slice(url.lastIndexOf("/") + 1));
          return url.includes(ownerHex) ? account({ balance: 1_000_000 }) : notActivated;
        }
        const owner = (JSON.parse(init!.body!) as { owner_address: string }).owner_address;
        asked.push(`balanceOf ${owner}`);
        return balanceOf(owner === ownerHex ? 3_100_000n : 0n);
      },
      noWait,
    );

    // Оба Адреса спрошены одним Источником, каждый — своим запросом.
    expect(asked).toEqual([
      ownerHex,
      `balanceOf ${ownerHex}`,
      secondHex,
      `balanceOf ${secondHex}`,
    ]);
    // Пустой Адрес рядом с непустым не даёт Холдингов и не портит Полноту.
    expect(
      snapshot.holdings.map((holding) => `${holding.asset.symbol}:${holding.wallet}`),
    ).toEqual(["TRX:холодный", "USDT:холодный"]);
    expect(snapshot.unavailableSources).toEqual([]);
  });
});

describe("Solana", () => {
  const SOLANA = "solana-rpc.publicnode.com";

  /** Живой Адрес и его реальные токен-аккаунты: адреса сверены с чейном. */
  const solanaAddress = "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM";

  const usdcMint = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
  const usdtMint = "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB";
  const usdcAta = "FGETo8T8wMcN2wCjav8VK6eh3dLk63evNDPxzLSJra8B";
  const usdtAta = "TB5FCqbNsnuLQgEjUuPaT9qtVPTT4U1A8rvi7qzEj2M";

  /** Держатель Актива Token-2022 и его аккаунт: тоже сверены с чейном. */
  const pyusdOwner = "BWw2jAn6fs91T57YkhiS2P5271LZCQBhEKJSeE2Dv58m";
  const pyusdMint = "2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo";
  const pyusdAta = "5nqrVisRkVFzxqmyKA6gtVuJE4EXk7ubgRLw1z6MEkq6";
  /** Тот же Актив, выведенный классической программой: валидный адрес, но чужой. */
  const pyusdClassicAta = "7KfdP9ZZZRgvCBauNkyEYJFm6TkKrzJukdcym3RLfwn4";

  const solanaUsdc: SolanaTokenAsset = {
    key: `solana:${usdcMint}`,
    symbol: "USDC",
    decimals: 6,
    stable: true,
    price: { kind: "coin", id: "usd-coin" },
    contract: usdcMint,
    standard: "spl-token",
  };

  const solanaUsdt: SolanaTokenAsset = {
    key: `solana:${usdtMint}`,
    symbol: "USDT",
    decimals: 6,
    stable: true,
    price: { kind: "coin", id: "tether" },
    contract: usdtMint,
    standard: "spl-token",
  };

  const pyusd: SolanaTokenAsset = {
    key: `solana:${pyusdMint}`,
    symbol: "PYUSD",
    decimals: 6,
    stable: true,
    price: { kind: "coin", id: "paypal-usd" },
    contract: pyusdMint,
    standard: "spl-token-2022",
  };

  const onlySolana: Config = {
    evmAddresses: config.evmAddresses,
    networks: [],
    solanaAddresses: [{ address: solanaAddress }],
    solanaTokens: [solanaUsdc, solanaUsdt],
  };

  const solanaPrices = { solana: { usd: 105.37 }, "usd-coin": { usd: 1 }, tether: { usd: 1 } };

  /** Токен-аккаунт в том виде, в каком его отдаёт encoding jsonParsed. */
  function tokenAccount(
    mint: string,
    amount: string,
    decimals: number,
    fields: {
      owner?: string;
      program?: string;
      type?: string;
      extensions?: unknown[];
    } = {},
  ) {
    return {
      data: {
        parsed: {
          info: {
            isNative: false,
            mint,
            owner: fields.owner ?? solanaAddress,
            state: "initialized",
            tokenAmount: {
              amount,
              decimals,
              // uiAmount — это f64: именно его нельзя брать на пути количества.
              uiAmount: Number(amount) / 10 ** decimals,
              uiAmountString: String(Number(amount) / 10 ** decimals),
            },
            ...(fields.extensions === undefined ? {} : { extensions: fields.extensions }),
          },
          type: fields.type ?? "account",
        },
        program: fields.program ?? "spl-token",
        space: 165,
      },
      executable: false,
      // Рентный минимум токен-аккаунта. Это не Холдинг владельца в SOL.
      lamports: 2_039_310,
      owner: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
      space: 165,
    };
  }

  /** Как узел отвечает на один вызов батча. */
  type SolanaAnswer = (method: string, params: unknown[]) => unknown;

  /** Узел: лампорты Адреса и карта «адрес токен-аккаунта → ответ». */
  function node(lamports: number, accounts: Record<string, unknown> = {}): SolanaAnswer {
    return (method, params) => {
      if (method === "getBalance") {
        return { result: { context: { slot: 442_729_768 }, value: lamports } };
      }
      if (method === "getMultipleAccounts") {
        const addresses = params[0] as string[];
        return {
          result: {
            context: { slot: 442_729_768 },
            // Отсутствующий токен-аккаунт приходит null на своём месте.
            value: addresses.map((address) => accounts[address] ?? null),
          },
        };
      }
      throw new Error(`Фейковый узел Solana не знает метода ${method}`);
    };
  }

  /**
   * Фейковый узел Solana. Вызовы приходят батчем — массивом на один адрес,
   * поэтому ответ собирается по телу запроса; в `log` запрос попадает адресом
   * вместе с методами батча и адресами, которые в нём спросили.
   */
  function solanaTransport(answer: SolanaAnswer, prices: unknown, log?: string[]): Transport {
    return async (url, init) => {
      if (url.includes(PRICES)) {
        log?.push(url);
        return prices;
      }
      const calls = JSON.parse(init!.body!) as { id: number; method: string; params: unknown[] }[];
      log?.push(
        `${url} ${calls.map((call) => `${call.method}(${JSON.stringify(call.params[0])})`).join(" ")}`,
      );
      return calls.map((call) => ({
        jsonrpc: "2.0",
        id: call.id,
        ...(answer(call.method, call.params) as object),
      }));
    };
  }

  it("читает SOL и SPL-Активы фиксированного списка", async () => {
    const snapshot = await buildSnapshot(
      onlySolana,
      solanaTransport(
        node(2_500_000_000, {
          [usdcAta]: tokenAccount(usdcMint, "1093243450", 6),
          [usdtAta]: tokenAccount(usdtMint, "3100000", 6),
        }),
        solanaPrices,
      ),
      noWait,
    );

    expect(snapshot.holdings.map((holding) => holding.asset.symbol)).toEqual([
      "SOL",
      "USDC",
      "USDT",
    ]);
    expect(snapshot.holdings.map((holding) => holding.amount)).toEqual([
      2_500_000_000n,
      1_093_243_450n,
      3_100_000n,
    ]);
    // Девять знаков у SOL и шесть у SPL: восемнадцать «как в EVM» завысили бы
    // количество на девять порядков, а шесть — на три.
    expect(snapshot.holdings.map((holding) => holding.asset.decimals)).toEqual([9, 6, 6]);
    expect(snapshot.holdings[0]!.sourceKind).toBe("onchain");
    expect(snapshot.holdings[0]!.address).toBe(solanaAddress);
    expect(snapshot.unavailableSources).toEqual([]);
  });

  it("выводит адрес токен-аккаунта, а не перечисляет токен-аккаунты владельца", async () => {
    const requests: string[] = [];

    await buildSnapshot(
      onlySolana,
      solanaTransport(
        node(1, {
          [usdcAta]: tokenAccount(usdcMint, "1", 6),
          [usdtAta]: tokenAccount(usdtMint, "1", 6),
        }),
        solanaPrices,
        requests,
      ),
      noWait,
    );

    const rpc = requests.filter((url) => url.includes(SOLANA));
    // Спрошены ровно выведенные адреса — те самые, что лежат на чейне.
    expect(rpc[0]).toContain(JSON.stringify([usdcAta, usdtAta]));
    // Перечисление узел блокирует, и при фиксированном списке оно не нужно.
    expect(rpc.some((url) => url.includes("getTokenAccountsByOwner"))).toBe(false);
    expect(rpc.some((url) => url.includes("getTokenAccountBalance"))).toBe(false);
  });

  it("спрашивает нативный остаток и токен-аккаунты одним запросом", async () => {
    const requests: string[] = [];

    await buildSnapshot(
      onlySolana,
      solanaTransport(
        node(1, {
          [usdcAta]: tokenAccount(usdcMint, "1", 6),
          [usdtAta]: tokenAccount(usdtMint, "1", 6),
        }),
        solanaPrices,
        requests,
      ),
      noWait,
    );

    const rpc = requests.filter((url) => url.includes(SOLANA));
    // Один HTTP-запрос батчем: ответы приходят одним слотом, как мультиколл.
    expect(rpc).toHaveLength(1);
    expect(rpc[0]).toContain("getBalance");
    expect(rpc[0]).toContain("getMultipleAccounts");
  });

  it("выводит адрес Актива Token-2022 его программой, а не классической", async () => {
    const requests: string[] = [];

    const snapshot = await buildSnapshot(
      { ...onlySolana, solanaAddresses: [{ address: pyusdOwner }], solanaTokens: [pyusd] },
      solanaTransport(
        node(0, {
          [pyusdAta]: tokenAccount(pyusdMint, "7000000", 6, {
            owner: pyusdOwner,
            program: "spl-token-2022",
          }),
          // Классический вывод даёт валидный, но чужой адрес: узел ответил бы
          // по нему value:null, и средства молча выпали бы из суммы.
          [pyusdClassicAta]: null,
        }),
        { "paypal-usd": { usd: 1 } },
        requests,
      ),
      noWait,
    );

    expect(requests[0]).toContain(pyusdAta);
    expect(requests[0]).not.toContain(pyusdClassicAta);
    expect(snapshot.holdings.map((holding) => holding.amount)).toEqual([7_000_000n]);
    expect(snapshot.unavailableSources).toEqual([]);
  });

  it("считает отсутствующий токен-аккаунт нулём, а не недоступностью Источника", async () => {
    const snapshot = await buildSnapshot(
      onlySolana,
      solanaTransport(
        // USDC-аккаунта у владельца нет вовсе: узел отвечает успехом и null.
        node(2_500_000_000, { [usdtAta]: tokenAccount(usdtMint, "3100000", 6) }),
        solanaPrices,
      ),
      noWait,
    );

    expect(snapshot.holdings.map((holding) => holding.asset.symbol)).toEqual(["SOL", "USDT"]);
    expect(snapshot.unavailableSources).toEqual([]);
  });

  it("считает пустой Адрес нулём Холдингов и не делает Снимок неполным", async () => {
    const snapshot = await buildSnapshot(
      onlySolana,
      solanaTransport(node(0), solanaPrices),
      noWait,
    );

    expect(snapshot.holdings).toEqual([]);
    expect(snapshot.unavailableSources).toEqual([]);
  });

  it("не показывает Актив с нулевым остатком", async () => {
    const snapshot = await buildSnapshot(
      onlySolana,
      solanaTransport(
        node(0, {
          [usdcAta]: tokenAccount(usdcMint, "0", 6),
          [usdtAta]: tokenAccount(usdtMint, "3100000", 6),
        }),
        solanaPrices,
      ),
      noWait,
    );

    expect(snapshot.holdings.map((holding) => holding.asset.symbol)).toEqual(["USDT"]);
  });

  it("берёт amount, а не uiAmount с плавающей точкой", async () => {
    const snapshot = await buildSnapshot(
      { ...onlySolana, solanaTokens: [solanaUsdt] },
      solanaTransport(
        // Живой ответ: amount "200000000000100" при uiAmount 200000000.0001.
        node(0, { [usdtAta]: tokenAccount(usdtMint, "200000000000100", 6) }),
        solanaPrices,
      ),
      noWait,
    );

    expect(snapshot.holdings[0]!.amount).toBe(200_000_000_000_100n);
  });

  it("не складывает ренту токен-аккаунтов с нативным остатком", async () => {
    const snapshot = await buildSnapshot(
      onlySolana,
      solanaTransport(
        // У каждого токен-аккаунта свои lamports: это рента, а не SOL владельца.
        node(2_500_000_000, {
          [usdcAta]: tokenAccount(usdcMint, "1093243450", 6),
          [usdtAta]: tokenAccount(usdtMint, "3100000", 6),
        }),
        solanaPrices,
      ),
      noWait,
    );

    expect(snapshot.holdings[0]!.asset.symbol).toBe("SOL");
    expect(snapshot.holdings[0]!.amount).toBe(2_500_000_000n);
  });

  it("не вычитает удержанную комиссию Token-2022 из остатка владельца", async () => {
    const snapshot = await buildSnapshot(
      { ...onlySolana, solanaAddresses: [{ address: pyusdOwner }], solanaTokens: [pyusd] },
      solanaTransport(
        node(0, {
          [pyusdAta]: tokenAccount(pyusdMint, "7000000", 6, {
            owner: pyusdOwner,
            program: "spl-token-2022",
            extensions: [
              { extension: "immutableOwner" },
              // Удержанная комиссия лежит ВНЕ amount: в spl-token-2022 получателю
              // кредитуется base.amount += amount - fee, а fee уходит отдельно
              // в withheld_amount. Вычитание занижало бы Холдинг на неё.
              { extension: "transferFeeAmount", state: { withheldAmount: 250_000 } },
            ],
          }),
        }),
        { "paypal-usd": { usd: 1 } },
      ),
      noWait,
    );

    expect(snapshot.holdings[0]!.amount).toBe(7_000_000n);
  });

  it("не выдаёт нечитаемый Адрес за пустой Адрес", async () => {
    const snapshot = await buildSnapshot(
      // В поле Solana попал EVM-Адрес: в base58 нет ни «0», ни «x».
      { ...onlySolana, solanaAddresses: [{ address: evmAddress }] },
      solanaTransport(node(0), solanaPrices),
      noWait,
    );

    expect(snapshot.holdings).toEqual([]);
    expect(snapshot.unavailableSources.map((source) => source.sourceId)).toEqual(["solana"]);
  });

  it("не выдаёт ошибку в теле успешного ответа за нулевой остаток", async () => {
    const snapshot = await buildSnapshot(
      onlySolana,
      solanaTransport(
        () => ({ error: { code: -32602, message: "Invalid param: Invalid" } }),
        solanaPrices,
      ),
      noWait,
    );

    expect(snapshot.holdings).toEqual([]);
    expect(snapshot.unavailableSources[0]!.reason).toContain("Invalid param");
  });

  it("не принимает токен-аккаунт, принадлежащий чужому Адресу", async () => {
    const snapshot = await buildSnapshot(
      { ...onlySolana, solanaTokens: [solanaUsdc] },
      solanaTransport(
        node(0, {
          [usdcAta]: tokenAccount(usdcMint, "1093243450", 6, { owner: pyusdOwner }),
        }),
        solanaPrices,
      ),
      noWait,
    );

    expect(snapshot.holdings).toEqual([]);
    expect(snapshot.unavailableSources[0]!.reason).toContain(pyusdOwner);
  });

  it("не принимает токен-аккаунт с чужим mint", async () => {
    const snapshot = await buildSnapshot(
      { ...onlySolana, solanaTokens: [solanaUsdc] },
      solanaTransport(
        node(0, { [usdcAta]: tokenAccount(usdtMint, "1093243450", 6) }),
        solanaPrices,
      ),
      noWait,
    );

    expect(snapshot.holdings).toEqual([]);
    expect(snapshot.unavailableSources[0]!.reason).toContain(usdtMint);
  });

  it("не принимает выпуск mint за остаток владельца", async () => {
    const snapshot = await buildSnapshot(
      // В конфигурацию попал сам mint: узел отвечает успехом, но это описание
      // Актива с полем supply, а не токен-аккаунт.
      { ...onlySolana, solanaTokens: [solanaUsdc] },
      solanaTransport(
        (method, params) =>
          method === "getBalance"
            ? { result: { context: { slot: 1 }, value: 0 } }
            : {
                result: {
                  context: { slot: 1 },
                  value: (params[0] as string[]).map(() => ({
                    data: {
                      parsed: {
                        info: { decimals: 6, supply: "7959806016189666" },
                        type: "mint",
                      },
                      program: "spl-token",
                      space: 82,
                    },
                  })),
                },
              },
        solanaPrices,
      ),
      noWait,
    );

    expect(snapshot.holdings).toEqual([]);
    expect(snapshot.unavailableSources[0]!.reason).toContain("не токен-аккаунт");
  });

  it("не принимает Актив, у которого число знаков на чейне другое", async () => {
    const snapshot = await buildSnapshot(
      // Строка конфигурации перенесена из BSC, где у USDC восемнадцать знаков.
      { ...onlySolana, solanaTokens: [{ ...solanaUsdc, decimals: 18 }] },
      solanaTransport(
        node(0, { [usdcAta]: tokenAccount(usdcMint, "1093243450", 6) }),
        solanaPrices,
      ),
      noWait,
    );

    expect(snapshot.holdings).toEqual([]);
    expect(snapshot.unavailableSources[0]!.reason).toContain("6 знаков");
  });

  it("не выдаёт непрочитанный Актив за нулевой остаток", async () => {
    const snapshot = await buildSnapshot(
      onlySolana,
      solanaTransport(
        (method, params) =>
          method === "getBalance"
            ? { result: { context: { slot: 1 }, value: 2_500_000_000 } }
            : // Массив короче спрошенного: это не «аккаунтов нет», а непрочитанные
              // Активы — null внутри массива и отсутствие элемента значат разное.
              {
                result: {
                  context: { slot: 1 },
                  value: (params[0] as string[]).slice(1).map(() => null),
                },
              },
        solanaPrices,
      ),
      noWait,
    );

    expect(snapshot.holdings).toEqual([]);
    expect(snapshot.unavailableSources.map((source) => source.sourceId)).toEqual(["solana"]);
  });

  describe("список длиннее предела узла", () => {
    /** Одиннадцать Активов: узел принимает не больше десяти адресов за раз. */
    const manyMints = [
      "HjgmyLG3M5Bj5ZwcuDz9ycQ7NM5Q1V4nVAc4boocSsKk",
      "GDXXLcJJagjDjmp65czcqFMv34aKB8FWksB8A6zJSe21",
      "CHgZBcbVn1w9NxCURdKCrqHg6d3Ef3RgFA6BFeyP9s8T",
      "BJM4Uk4iabwnEEecVgnfKCSm4Z78c6usw9FWn9krnJwR",
      "HXNaLMRC3ccEWKhSWc4TiGSNCiWNKsP2ovf5YTWhbPmR",
      "E71Msr53ifEpjD7QMftUcyWSnvLCpYdjRjtHUYtHF1X",
      "DaMxT3zTLiZ75EsdZRkLTPKtez1Kob5C6g5h29NF3Shf",
      "FU3oyRWRjmuyfB3rpMR2EpGfFqq6jatxmXiVwkGAGJEY",
      "BcrkoQmHj7wounEQCTMEtCBzANtgJBxozeP3RBm6KSmK",
      "DypPSCbWSregbXzj4StL9nCa61tgNG77trFHtstpZmRv",
      "AgdcQmYa7ddzEbQfnCo98QsaX9J1XD8ELdryL37pncAM",
    ];

    const manyTokens: SolanaTokenAsset[] = manyMints.map((mint, index) => ({
      key: `solana:${mint}`,
      symbol: `T${index}`,
      decimals: 6,
      stable: false,
      price: { kind: "unknown" },
      contract: mint,
      standard: "spl-token",
    }));

    const manyConfig: Config = { ...onlySolana, solanaTokens: manyTokens };

    it("делит список на запросы по десять адресов", async () => {
      const requests: string[] = [];

      const snapshot = await buildSnapshot(
        manyConfig,
        solanaTransport(node(0), solanaPrices, requests),
        noWait,
      );

      const rpc = requests.filter((url) => url.includes(SOLANA));
      expect(rpc).toHaveLength(2);
      // Одиннадцать адресов в одном getMultipleAccounts узел отвергает.
      expect((rpc[0]!.match(/","/g) ?? []).length).toBe(9);
      expect(snapshot.unavailableSources).toEqual([]);
    });

    it("роняет Источник целиком, когда отказал один из запросов", async () => {
      let call = 0;

      const snapshot = await buildSnapshot(
        manyConfig,
        solanaTransport(
          (method, params) => {
            if (method === "getMultipleAccounts") {
              call += 1;
              // Второй кусок отказал. Проглоченный, он молча вычел бы из суммы
              // все свои Активы, а Снимок остался бы формально полным.
              if (call % 2 === 0) {
                throw new HttpError(
                  "https://solana-rpc.publicnode.com",
                  403,
                  { jsonrpc: "2.0", error: { code: -32602, message: "Request blocked" } },
                );
              }
            }
            return node(2_500_000_000)(method, params);
          },
          solanaPrices,
          undefined,
        ),
        noWait,
      );

      // SOL прочитан в первом же батче, но Источник всё равно недоступен.
      expect(snapshot.holdings).toEqual([]);
      expect(snapshot.unavailableSources.map((source) => source.sourceId)).toEqual(["solana"]);
    });
  });

  it("берёт стабильность Актива из конфигурации, а не из symbol", async () => {
    const snapshot = await buildSnapshot(
      // Тот же symbol USDC, но стабильным он владельцем не объявлен.
      { ...onlySolana, solanaTokens: [{ ...solanaUsdc, stable: false }] },
      solanaTransport(
        node(0, { [usdcAta]: tokenAccount(usdcMint, "1093243450", 6) }),
        solanaPrices,
      ),
      noWait,
    );

    expect(snapshot.holdings[0]!.asset.stable).toBe(false);
  });

  it("не отменяет остальные Источники, когда узел Solana недоступен", async () => {
    const snapshot = await buildSnapshot(
      { ...onlySolana, networks: [ethereum] },
      async (url, init) => {
        if (url.includes(PRICES)) {
          return { ...solanaPrices, ethereum: { usd: 2000 } };
        }
        if (url.includes("ethereum-rpc")) {
          return evmBalances([1_500_000_000_000_000_000n]);
        }
        throw new HttpError(url, 503, undefined);
      },
      noWait,
    );

    expect(snapshot.holdings.map((holding) => holding.asset.symbol)).toEqual(["ETH"]);
    expect(snapshot.totalValueUsd).toBe(3000);
    expect(snapshot.unavailableSources.map((source) => source.sourceId)).toEqual(["solana"]);
  });

  it("не спрашивает узел Solana, когда Адрес не задан", async () => {
    const requests: string[] = [];

    const snapshot = await buildSnapshot(
      { evmAddresses: config.evmAddresses, networks: [], solanaTokens: [solanaUsdc] },
      solanaTransport(node(0), solanaPrices, requests),
      noWait,
    );

    expect(requests).toEqual([]);
    expect(snapshot.unavailableSources).toEqual([]);
  });

  /**
   * Несколько Адресов нужны не только в EVM: у владельца несколько Кошельков
   * и здесь. Правило то же — Источник остаётся один на Сеть.
   */
  describe("несколько Адресов", () => {
    /** Второй Адрес владельца и адрес его токен-аккаунта под USDC. */
    const second = pyusdOwner;
    const secondUsdcAta = "5CT2yBVWbMyTqV6vZCBYojKRu2BNCo7Vnu4EKHQ68Biw";

    /** Лампорты у каждого Адреса свои: общий ответ прятал бы, где чьи деньги. */
    function nodes(
      lamportsByAddress: Record<string, number>,
      accounts: Record<string, unknown> = {},
    ): SolanaAnswer {
      return (method, params) => {
        if (method === "getBalance") {
          const address = params[0] as string;
          return node(lamportsByAddress[address] ?? 0, accounts)(method, params);
        }
        return node(0, accounts)(method, params);
      };
    }

    const twoAddresses: Config = {
      ...onlySolana,
      solanaAddresses: [
        { address: solanaAddress, wallet: "холодный" },
        { address: second, wallet: "торговый" },
      ],
      solanaTokens: [solanaUsdc],
    };

    it("читает Активы обоих Адресов одним Источником", async () => {
      const requests: string[] = [];

      const snapshot = await buildSnapshot(
        twoAddresses,
        solanaTransport(
          nodes(
            { [solanaAddress]: 2_500_000_000, [second]: 1_000_000_000 },
            {
              [usdcAta]: tokenAccount(usdcMint, "1093243450", 6),
              [secondUsdcAta]: tokenAccount(usdcMint, "7000000", 6, { owner: second }),
            },
          ),
          solanaPrices,
          requests,
        ),
        noWait,
      );

      // Нативные остатки обоих Адресов и оба токен-аккаунта — одним батчем.
      expect(requests.filter((url) => url.includes(SOLANA))).toHaveLength(1);
      expect(
        snapshot.holdings.map((holding) => `${holding.asset.symbol}:${holding.wallet}`),
      ).toEqual(["SOL:холодный", "SOL:торговый", "USDC:холодный", "USDC:торговый"]);
      expect(snapshot.holdings.map((holding) => holding.amount)).toEqual([
        2_500_000_000n,
        1_000_000_000n,
        1_093_243_450n,
        7_000_000n,
      ]);
      expect(snapshot.holdings.map((holding) => holding.address)).toEqual([
        solanaAddress,
        second,
        solanaAddress,
        second,
      ]);
      expect(snapshot.unavailableSources).toEqual([]);
    });

    it("не портит Снимок пустым Адресом рядом с непустым", async () => {
      const snapshot = await buildSnapshot(
        twoAddresses,
        solanaTransport(
          // Второй Кошелёк пуст: ни SOL, ни токен-аккаунта.
          nodes({ [solanaAddress]: 2_500_000_000 }, {
            [usdcAta]: tokenAccount(usdcMint, "1093243450", 6),
          }),
          solanaPrices,
        ),
        noWait,
      );

      // Пустой Адрес — успех с нулём Холдингов, а не недоступный Источник.
      expect(snapshot.holdings.map((holding) => holding.wallet)).toEqual([
        "холодный",
        "холодный",
      ]);
      expect(snapshot.unavailableSources).toEqual([]);
    });

    it("даёт одну запись в Полноте на недоступный узел, а не по одной на Адрес", async () => {
      const snapshot = await buildSnapshot(
        twoAddresses,
        async (url) => {
          if (url.includes(PRICES)) {
            return solanaPrices;
          }
          throw new HttpError(url, 503, undefined);
        },
        noWait,
      );

      expect(snapshot.unavailableSources).toHaveLength(1);
      expect(snapshot.unavailableSources[0]!.sourceId).toBe("solana");
    });
  });
});

describe("TON", () => {
  /**
   * Живой Адрес в трёх записях. EQ и UQ — это ОДИН и тот же Адрес: различается
   * только флаг возврата, а сырая форма у них общая, и toncenter отвечает
   * на все три одинаково.
   */
  const tonAddressEq = "EQCD39VS5jcptHL8vMjEXrzGaRcCVYto7HUn4bpAOg8xqB2N";
  const tonAddressUq = "UQCD39VS5jcptHL8vMjEXrzGaRcCVYto7HUn4bpAOg8xqEBI";
  const tonAddressRaw = "0:83dfd552e63729b472fcbcc8c45ebcc6691702558b68ec7527e1ba403a0f31a8";

  /** Адрес jetton-мастера USDT и адрес jetton-кошелька владельца: сверены с чейном. */
  const usdtMaster = "EQCxE6mUtQJKFnGfaROTKOt1lZbDiiX1kCixRv7Nw2Id_sDs";
  const usdtMasterRaw = "0:b113a994b5024a16719f69139328eb759596c38a25f59028b146fecdc3621dfe";
  const usdtWallet = "0:BD6D74551CBB5D8D26B810E70B943F2934A84D58B79118B145D273530DF975DE";

  const tonUsdt: TokenAsset = {
    key: `ton:${usdtMasterRaw}`,
    // Стабильность объявлена владельцем: на чейне symbol у этого Актива —
    // «USD₮» с символом U+20AE, и по нему её не угадать.
    symbol: "USDT",
    decimals: 6,
    stable: true,
    price: { kind: "coin", id: "tether" },
    contract: usdtMaster,
  };

  const onlyTon: Config = {
    evmAddresses: config.evmAddresses,
    networks: [],
    tonAddresses: [{ address: tonAddressEq }],
    tonTokens: [tonUsdt],
  };

  const tonPrices = { "the-open-network": { usd: 2 }, tether: { usd: 1 } };

  /** Состояние Адреса в том виде, в каком его отдаёт toncenter v3. */
  function accountStates(balance: unknown, address: string = tonAddressRaw.toUpperCase()) {
    // Неинициализированный Адрес приходит пустым списком, а не записью с нулём.
    return balance === null
      ? { accounts: [], address_book: {}, metadata: {} }
      : { accounts: [{ address, balance, status: "active" }], address_book: {}, metadata: {} };
  }

  type WalletRow = { balance: unknown; owner?: string; jetton?: string };

  /** Ответ про jetton-кошельки владельца вместе с метаданными мастера. */
  function jettonWallets(rows: WalletRow[], decimals: unknown = "6") {
    return {
      jetton_wallets: rows.map((row) => ({
        address: usdtWallet,
        balance: row.balance,
        owner: row.owner ?? tonAddressRaw.toUpperCase(),
        jetton: row.jetton ?? usdtMasterRaw.toUpperCase(),
      })),
      address_book: {},
      metadata:
        decimals === undefined
          ? {}
          : {
              [usdtMasterRaw.toUpperCase()]: {
                is_indexed: true,
                token_info: [
                  {
                    type: "jetton_masters",
                    name: "Tether USD",
                    symbol: "USD₮",
                    extra: { decimals, uri: "https://tether.to/usdt-ton.json" },
                  },
                ],
              },
            },
    };
  }

  it("не удваивает деньги, когда один Адрес записан EQ- и сырой формой", async () => {
    // Один и тот же Адрес TON пишется тремя разными строками. Без сверки
    // по канонической форме владелец получил бы тройную сумму
    // при формально полном Снимке.
    const snapshot = await buildSnapshot(
      {
        ...onlyTon,
        tonAddresses: [
          { address: tonAddressEq },
          { address: tonAddressUq },
          { address: tonAddressRaw },
        ],
      },
      fakeTransport({
        accountStates: accountStates("1592538879646426"),
        "jetton/wallets": jettonWallets([{ balance: "45845070617049" }]),
        [PRICES]: tonPrices,
      }),
      noWait,
    );

    expect(snapshot.holdings).toHaveLength(2);
    expect(snapshot.holdings.map((holding) => holding.amount)).toEqual([
      1_592_538_879_646_426n,
      45_845_070_617_049n,
    ]);
    expect(snapshot.unavailableSources).toEqual([]);
  });

  it("читает TON и jetton-Активы фиксированного списка", async () => {
    const snapshot = await buildSnapshot(
      onlyTon,
      fakeTransport({
        accountStates: accountStates("1592538879646426"),
        "jetton/wallets": jettonWallets([{ balance: "45845070617049" }]),
        [PRICES]: tonPrices,
      }),
      noWait,
    );

    expect(snapshot.holdings.map((holding) => holding.asset.symbol)).toEqual(["TON", "USDT"]);
    expect(snapshot.holdings.map((holding) => holding.amount)).toEqual([
      1_592_538_879_646_426n,
      45_845_070_617_049n,
    ]);
    // Девять знаков у нативного TON и шесть у USDT: оба Актива живут в одном
    // Источнике, и «знаки Сети» занизили бы USDT ровно в тысячу раз.
    expect(snapshot.holdings.map((holding) => holding.asset.decimals)).toEqual([9, 6]);
    expect(snapshot.unavailableSources).toEqual([]);
  });

  it("даёт Холдингу вид Источника «он-чейн» и отслеживаемый Адрес", async () => {
    const snapshot = await buildSnapshot(
      onlyTon,
      fakeTransport({
        accountStates: accountStates("1000000000"),
        "jetton/wallets": jettonWallets([]),
        [PRICES]: tonPrices,
      }),
      noWait,
    );

    expect(snapshot.holdings[0]!.sourceId).toBe("ton");
    expect(snapshot.holdings[0]!.sourceKind).toBe("onchain");
    expect(snapshot.holdings[0]!.valueUsd).toBe(2);
  });

  it("спрашивает узел сырой формой, а Холдингу оставляет запись владельца", async () => {
    const requests: string[] = [];
    const routes = {
      accountStates: accountStates("1000000000"),
      "jetton/wallets": jettonWallets([]),
      [PRICES]: tonPrices,
    };

    const bounceable = await buildSnapshot(onlyTon, fakeTransport(routes, requests), noWait);
    const nonBounceable = await buildSnapshot(
      { ...onlyTon, tonAddresses: [{ address: tonAddressUq }] },
      fakeTransport(routes, requests),
      noWait,
    );

    // В Холдинге — та строка, которую владелец вписал и видит в своём
    // кошельке: канонизированную сырую форму он не узнал бы в разрезе.
    expect(bounceable.holdings[0]!.address).toBe(tonAddressEq);
    expect(nonBounceable.holdings[0]!.address).toBe(tonAddressUq);
    // А спрошено одно и то же: у узла обе записи канонизируются в сырую.
    expect(requests.filter((url) => url.includes(tonAddressEq))).toEqual([]);
    expect(requests.filter((url) => url.includes(tonAddressUq))).toEqual([]);
  });

  it("спрашивает jetton по адресу мастера, а не перечисляет кошельки владельца", async () => {
    const requests: string[] = [];

    await buildSnapshot(
      onlyTon,
      fakeTransport(
        {
          accountStates: accountStates("0"),
          "jetton/wallets": jettonWallets([{ balance: "45845070617049" }]),
          [PRICES]: tonPrices,
        },
        requests,
      ),
      noWait,
    );

    const wallets = requests.find((url) => url.includes("jetton/wallets"))!;
    const query = new URLSearchParams(wallets.slice(wallets.indexOf("?") + 1));
    expect(query.get("owner_address")).toBe(tonAddressRaw);
    // Фильтр по мастеру — это и есть фиксированный список Активов (ADR-0002):
    // без него в Снимок затянуло бы всё, что кто-то прислал владельцу.
    expect(query.get("jetton_address")).toBe(usdtMasterRaw);
  });

  it("берёт цену TON по идентификатору монеты, а не по её символу", async () => {
    const requests: string[] = [];

    const snapshot = await buildSnapshot(
      onlyTon,
      fakeTransport(
        {
          accountStates: accountStates("1500000000"),
          "jetton/wallets": jettonWallets([]),
          [PRICES]: tonPrices,
        },
        requests,
      ),
      noWait,
    );

    // У CoinGecko symbol этой монеты — «gram», а идентификатора «toncoin»
    // не существует вовсе: сопоставление по символу промахнулось бы молча.
    expect(requests.find((url) => url.includes(PRICES))).toContain("the-open-network");
    expect(snapshot.holdings[0]!.valueUsd).toBe(3);
    expect(snapshot.unpricedAssets).toEqual([]);
  });

  it("считает отсутствующий jetton-кошелёк нулём Холдингов, а не недоступностью Источника", async () => {
    const snapshot = await buildSnapshot(
      onlyTon,
      fakeTransport({
        accountStates: accountStates("1000000000"),
        // Владелец никогда не держал этот Актив: toncenter отвечает успехом
        // с пустым списком, а не отказом.
        "jetton/wallets": jettonWallets([]),
        [PRICES]: tonPrices,
      }),
      noWait,
    );

    expect(snapshot.holdings.map((holding) => holding.asset.symbol)).toEqual(["TON"]);
    expect(snapshot.unavailableSources).toEqual([]);
  });

  it("считает неинициализированный Адрес нулём Холдингов и не делает Снимок неполным", async () => {
    const snapshot = await buildSnapshot(
      onlyTon,
      fakeTransport({
        // Пустой список accounts — это ноль, а не сбой: v3 отвечает так,
        // в отличие от v2, где на том же Адресе приходит "0".
        accountStates: accountStates(null),
        "jetton/wallets": jettonWallets([]),
        [PRICES]: tonPrices,
      }),
      noWait,
    );

    expect(snapshot.holdings).toEqual([]);
    expect(snapshot.unavailableSources).toEqual([]);
    expect(snapshot.totalValueUsd).toBe(0);
  });

  it("не показывает Актив с нулевым остатком", async () => {
    const snapshot = await buildSnapshot(
      onlyTon,
      fakeTransport({
        accountStates: accountStates("0"),
        // Существующий jetton-кошелёк с нулём toncenter отдаёт наравне
        // с остальными: на живом Адресе такой лежит среди ста семнадцати.
        "jetton/wallets": jettonWallets([{ balance: "0" }]),
        [PRICES]: tonPrices,
      }),
      noWait,
    );

    expect(snapshot.holdings).toEqual([]);
    expect(snapshot.unpricedAssets).toEqual([]);
    expect(snapshot.unavailableSources).toEqual([]);
  });

  it("сохраняет количество jetton'а без потери точности", async () => {
    const tac: TokenAsset = {
      key: "ton:0:0000000000000000000000000000000000000000000000000000000000000001",
      symbol: "TAC",
      decimals: 18,
      stable: false,
      price: { kind: "unknown" },
      contract: "0:0000000000000000000000000000000000000000000000000000000000000001",
    };

    const snapshot = await buildSnapshot(
      { ...onlyTon, tonTokens: [tac] },
      fakeTransport({
        accountStates: accountStates("0"),
        "jetton/wallets": {
          jetton_wallets: [
            {
              address: usdtWallet,
              // Восемнадцать знаков: через Number количество стало бы мусором.
              balance: "308403216170949690000000000",
              owner: tonAddressRaw.toUpperCase(),
              jetton: tac.contract.toUpperCase(),
            },
          ],
          address_book: {},
          metadata: {},
        },
        [PRICES]: tonPrices,
      }),
      noWait,
    );

    expect(snapshot.holdings[0]!.amount).toBe(308_403_216_170_949_690_000_000_000n);
  });

  it("берёт стабильность Актива из конфигурации, а не из его symbol", async () => {
    const snapshot = await buildSnapshot(
      onlyTon,
      fakeTransport({
        accountStates: accountStates("0"),
        // На чейне symbol — «USD₮» с символом U+20AE: проверка symbol === "USDT"
        // тихо не сработала бы, и Актив разъехался бы с объявленной стабильностью.
        "jetton/wallets": jettonWallets([{ balance: "45845070617049" }]),
        [PRICES]: tonPrices,
      }),
      noWait,
    );

    expect(snapshot.holdings[0]!.asset.symbol).toBe("USDT");
    expect(snapshot.holdings[0]!.asset.stable).toBe(true);
  });

  it("не роняет Источник, когда число знаков пришло числом, а не строкой", async () => {
    const snapshot = await buildSnapshot(
      onlyTon,
      fakeTransport({
        accountStates: accountStates("0"),
        // Одно и то же поле toncenter и tonapi отдают то строкой, то числом.
        "jetton/wallets": jettonWallets([{ balance: "45845070617049" }], 6),
        [PRICES]: tonPrices,
      }),
      noWait,
    );

    expect(snapshot.holdings.map((holding) => holding.amount)).toEqual([45_845_070_617_049n]);
    expect(snapshot.unavailableSources).toEqual([]);
  });

  it("не роняет Источник из-за jetton'а, метаданных о котором нет", async () => {
    const snapshot = await buildSnapshot(
      onlyTon,
      fakeTransport({
        accountStates: accountStates("0"),
        "jetton/wallets": jettonWallets([{ balance: "45845070617049" }], undefined),
        [PRICES]: tonPrices,
      }),
      noWait,
    );

    expect(snapshot.holdings.map((holding) => holding.amount)).toEqual([45_845_070_617_049n]);
    expect(snapshot.unavailableSources).toEqual([]);
  });

  it("не принимает Актив, у которого число знаков на чейне другое", async () => {
    const snapshot = await buildSnapshot(
      onlyTon,
      fakeTransport({
        accountStates: accountStates("0"),
        // Девять вместо шести: молча это занизило бы USDT в тысячу раз.
        "jetton/wallets": jettonWallets([{ balance: "45845070617049" }], "9"),
        [PRICES]: tonPrices,
      }),
      noWait,
    );

    expect(snapshot.holdings).toEqual([]);
    expect(snapshot.unavailableSources[0]!.reason).toContain("9 знаков");
  });

  it("не принимает jetton-кошелёк, принадлежащий чужому Адресу", async () => {
    const snapshot = await buildSnapshot(
      onlyTon,
      fakeTransport({
        accountStates: accountStates("0"),
        "jetton/wallets": jettonWallets([
          {
            balance: "45845070617049",
            owner: "0:9EE8E6653451D75816A2E55DC2CD8B1D3BAF32651D8631D31858EE8D275C188B",
          },
        ]),
        [PRICES]: tonPrices,
      }),
      noWait,
    );

    expect(snapshot.holdings).toEqual([]);
    expect(snapshot.unavailableSources.map((source) => source.sourceId)).toEqual(["ton"]);
  });

  it("не принимает jetton-кошелёк чужого Актива", async () => {
    const snapshot = await buildSnapshot(
      onlyTon,
      fakeTransport({
        accountStates: accountStates("0"),
        "jetton/wallets": jettonWallets([
          {
            balance: "45845070617049",
            jetton: "0:0000000000000000000000000000000000000000000000000000000000000001",
          },
        ]),
        [PRICES]: tonPrices,
      }),
      noWait,
    );

    expect(snapshot.holdings).toEqual([]);
    expect(snapshot.unavailableSources.map((source) => source.sourceId)).toEqual(["ton"]);
  });

  it("не принимает нативный остаток, отданный про другой Адрес", async () => {
    const snapshot = await buildSnapshot(
      onlyTon,
      fakeTransport({
        accountStates: accountStates(
          "1592538879646426",
          "0:9EE8E6653451D75816A2E55DC2CD8B1D3BAF32651D8631D31858EE8D275C188B",
        ),
        "jetton/wallets": jettonWallets([]),
        [PRICES]: tonPrices,
      }),
      noWait,
    );

    expect(snapshot.holdings).toEqual([]);
    expect(snapshot.unavailableSources.map((source) => source.sourceId)).toEqual(["ton"]);
  });

  it("не принимает остаток, пришедший числом вместо строки", async () => {
    const snapshot = await buildSnapshot(
      onlyTon,
      fakeTransport({
        // Так остаток отдаёт tonapi: разбор ответа округляет его раньше,
        // чем читалка успевает что-то решить (ADR-0003).
        accountStates: accountStates(1_592_538_879_646_426),
        "jetton/wallets": jettonWallets([]),
        [PRICES]: tonPrices,
      }),
      noWait,
    );

    expect(snapshot.holdings).toEqual([]);
    expect(snapshot.unavailableSources[0]!.reason).toContain("строкой");
  });

  it("не выдаёт непрочитанный Актив за нулевой остаток", async () => {
    const snapshot = await buildSnapshot(
      onlyTon,
      fakeTransport({
        accountStates: accountStates("1000000000"),
        // Ответ без списка кошельков: это не «кошелька нет», а нечитаемый ответ.
        "jetton/wallets": { address_book: {}, metadata: {} },
        [PRICES]: tonPrices,
      }),
      noWait,
    );

    expect(snapshot.holdings).toEqual([]);
    expect(snapshot.unavailableSources.map((source) => source.sourceId)).toEqual(["ton"]);
  });

  it("не выдаёт опечатку в Адресе за пустой Адрес", async () => {
    const requests: string[] = [];

    const snapshot = await buildSnapshot(
      { ...onlyTon, tonAddresses: [{ address: "EQCD39VS5jcptHL8vMjEXrzGaRcCVYto7HUn4bpAOg8xqB2M" }] },
      fakeTransport(
        {
          accountStates: accountStates("1592538879646426"),
          "jetton/wallets": jettonWallets([{ balance: "45845070617049" }]),
          [PRICES]: tonPrices,
        },
        requests,
      ),
      noWait,
    );

    expect(requests).toEqual([]);
    expect(snapshot.holdings).toEqual([]);
    expect(snapshot.unavailableSources[0]!.reason).toContain("Контрольная сумма");
  });

  it("отвергает EVM-Адрес вместо тихого нуля", async () => {
    const snapshot = await buildSnapshot(
      { ...onlyTon, tonAddresses: [{ address: evmAddress }] },
      fakeTransport({
        accountStates: accountStates("1592538879646426"),
        "jetton/wallets": jettonWallets([]),
        [PRICES]: tonPrices,
      }),
      noWait,
    );

    expect(snapshot.holdings).toEqual([]);
    expect(snapshot.unavailableSources[0]!.reason).toContain("не EVM-Сеть");
  });

  it("не отменяет остальные Источники, когда toncenter отвечает лимитом", async () => {
    const snapshot = await buildSnapshot(
      { ...onlyTon, networks: [ethereum] },
      async (url) => {
        if (url.includes(PRICES)) {
          return { ...tonPrices, ethereum: { usd: 2000 } };
        }
        if (url.includes("ethereum-rpc")) {
          return evmBalances([1_500_000_000_000_000_000n]);
        }
        // Так выглядит недоступность toncenter: HTTP 429 с телом про лимит.
        throw new HttpError(url, 429, { ok: false, result: "Ratelimit exceed", code: 429 });
      },
      noWait,
    );

    expect(snapshot.holdings.map((holding) => holding.asset.symbol)).toEqual(["ETH"]);
    expect(snapshot.totalValueUsd).toBe(3000);
    expect(snapshot.unavailableSources.map((source) => source.sourceId)).toEqual(["ton"]);
    expect(snapshot.unavailableSources[0]!.title).toBe("TON");
  });

  it("не спрашивает toncenter, когда Адрес не задан", async () => {
    const requests: string[] = [];

    const snapshot = await buildSnapshot(
      { evmAddresses: config.evmAddresses, networks: [], tonTokens: [tonUsdt] },
      fakeTransport({ [PRICES]: tonPrices }, requests),
      noWait,
    );

    expect(requests).toEqual([]);
    expect(snapshot.unavailableSources).toEqual([]);
  });

  it("не увеличивает число запросов от числа отслеживаемых Активов", async () => {
    // Регрессия: пока запрос шёл на каждый Актив каждого Адреса, добавление
    // двух жетонов утроило их число, toncenter ответил 429, и весь TON выпал
    // из Снимка — при том что Адрес и его средства никуда не делись.
    const second: TokenAsset = {
      key: "ton:0:2222222222222222222222222222222222222222222222222222222222222222",
      symbol: "USDe",
      decimals: 6,
      stable: true,
      price: { kind: "coin", id: "ethena-usde" },
      contract: "0:2222222222222222222222222222222222222222222222222222222222222222",
    };
    const third: TokenAsset = { ...second, key: `${second.key}-3`, symbol: "sUSDe" };
    let requests = 0;

    await buildSnapshot(
      { ...onlyTon, tonTokens: [...(onlyTon.tonTokens ?? []), second, third] },
      async (url) => {
        if (url.includes(PRICES)) {
          return tonPrices;
        }
        requests += 1;
        return url.includes("accountStates")
          ? accountStates("1592538879646426")
          : jettonWallets([{ balance: "45845070617049" }]);
      },
      noWait,
    );

    expect(requests).toBe(2);
  });

  it("читает несколько Адресов одним Источником", async () => {
    const secondRaw = "0:1111111111111111111111111111111111111111111111111111111111111111";
    const asked: string[] = [];

    const snapshot = await buildSnapshot(
      {
        ...onlyTon,
        tonAddresses: [
          { address: tonAddressEq, wallet: "холодный" },
          { address: secondRaw, wallet: "торговый" },
        ],
      },
      async (url) => {
        if (url.includes(PRICES)) {
          return tonPrices;
        }
        const query = new URL(url).searchParams;
        if (url.includes("accountStates")) {
          const owners = query.getAll("address");
          asked.push(`состояния: ${owners.join(",")}`);
          return {
            accounts: owners.map((owner) => ({
              address: owner.toUpperCase(),
              balance: "1592538879646426",
            })),
          };
        }
        const owners = query.getAll("owner_address");
        asked.push(`кошельки: ${owners.join(",")}`);
        return jettonWallets(
          owners.map((owner) => ({
            balance: owner === secondRaw ? "0" : "45845070617049",
            owner: owner.toUpperCase(),
          })),
        );
      },
      noWait,
    );

    // Оба Адреса канонизированы в сырую форму и спрошены ДВУМЯ запросами
    // на весь Источник, а не двумя на каждый Адрес: число запросов к toncenter
    // не должно расти с числом Адресов — иначе бесплатный лимит выбивает
    // Источник целиком.
    expect(asked).toEqual([
      `состояния: ${tonAddressRaw},${secondRaw}`,
      `кошельки: ${tonAddressRaw},${secondRaw}`,
    ]);
    expect(
      snapshot.holdings.map((holding) => `${holding.asset.symbol}:${holding.wallet}`),
    ).toEqual(["TON:холодный", "USDT:холодный", "TON:торговый"]);
    // В Холдингах — записи владельца, а не канонизированные: одну он дал
    // в EQ-форме, другую сразу сырой, и обе должны вернуться как есть.
    expect(snapshot.holdings.map((holding) => holding.address)).toEqual([
      tonAddressEq,
      tonAddressEq,
      secondRaw,
    ]);
    expect(snapshot.unavailableSources).toEqual([]);
  });
});

describe("отказ источника цен отличается от незнакомого Актива", () => {
  it("сбой источника цен попадает в отказы, а не растворяется в Активах без цены", async () => {
    const snapshot = await buildSnapshot(
      config,
      fakeTransport({
        "ethereum-rpc.publicnode.com": evmBalances([1_500_000_000_000_000_000n]),
        [PRICES]: () => {
          throw new Error("429 Too Many Requests");
        },
      }),
      noWait,
    );

    // ETH объявлен с идентификатором цены, и цену не удалось получить —
    // значит сумма занижена на неизвестную величину, и Снимок неполон.
    expect(snapshot.unpricedAssets).toEqual(["ETH"]);
    expect(snapshot.priceFailures).toHaveLength(1);
    expect(snapshot.priceFailures[0]?.reason).toMatch(/429/);
  });

  it("источник цен ответил и Актива не знает — это не отказ", async () => {
    const snapshot = await buildSnapshot(
      config,
      fakeTransport({
        "ethereum-rpc.publicnode.com": evmBalances([1_500_000_000_000_000_000n]),
        // Ответ пришёл, записи об ethereum в нём нет.
        [PRICES]: {},
      }),
      noWait,
    );

    expect(snapshot.unpricedAssets).toEqual(["ETH"]);
    expect(snapshot.priceFailures).toEqual([]);
  });

  it("цены получены — отказов нет", async () => {
    const snapshot = await buildSnapshot(
      config,
      fakeTransport({
        "ethereum-rpc.publicnode.com": evmBalances([1_500_000_000_000_000_000n]),
        [PRICES]: { ethereum: { usd: 2000 } },
      }),
      noWait,
    );

    expect(snapshot.priceFailures).toEqual([]);
  });
});

describe("граница с хранилищем", () => {
  it("количество переводится в точную десятичную запись без потерь", () => {
    expect(toDecimalText(1_500_000_000_000_000_000n, 18)).toBe("1.5");
    expect(toDecimalText(1003770000000000n, 18)).toBe("0.00100377");
    expect(toDecimalText(1n, 18)).toBe("0.000000000000000001");
    expect(toDecimalText(0n, 18)).toBe("0");
    expect(toDecimalText(123456n, 6)).toBe("0.123456");
    expect(toDecimalText(1_000_000n, 6)).toBe("1");
  });

  it("возвращается тем же числом обратно", () => {
    for (const amount of [0n, 1n, 999n, 123_456_789_012_345_678n, 10n ** 30n]) {
      expect(toMinorUnitsFromText(toDecimalText(amount, 18), 18)).toBe(amount);
    }
  });

  it("количество больше 64 бит переживает круг: bigint в базе не помещается", () => {
    // 9.2·10^18 — предел bigint Postgres; остаток ETH с восемнадцатью знаками
    // выходит за него на обычной сумме.
    const huge = 12_345_678_000_000_000_000_000n;
    expect(toMinorUnitsFromText(toDecimalText(huge, 18), 18)).toBe(huge);
  });
});
