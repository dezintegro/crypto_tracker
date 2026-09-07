import { restoreAsset } from "./assets";
import { bybitKeySource, bybitSignString, bybitSignature, BybitError } from "./bybit";
import type { ReadContext, Reading, TransportInit } from "./types";

const credentials = { apiKey: "ключ", apiSecret: "секрет" };

type Call = { url: string; init?: TransportInit };

/**
 * Подставной транспорт: отвечает по пути запроса и запоминает вызовы.
 * Сети в тестах нет — живой Bybit падал бы от чужого таймаута и от того,
 * что владелец переложил деньги.
 */
function transportOf(answers: Record<string, unknown>, calls: Call[] = []) {
  return {
    calls,
    context: {
      transport: async (url: string, init?: TransportInit): Promise<unknown> => {
        calls.push({ url, init });
        const path = new URL(url).pathname;
        const answer = answers[path];
        if (answer === undefined) throw new Error(`Тест не подготовил ответ для ${path}`);
        if (answer instanceof Error) throw answer;
        return answer;
      },
      signal: new AbortController().signal,
      sleep: async (): Promise<void> => {},
    } satisfies ReadContext,
  };
}

const ok = (result: unknown): unknown => ({ retCode: 0, retMsg: "OK", result });

/** Торговый счёт без позиций и без займа — обычное состояние растяжки. */
const cleanWallet = ok({
  list: [{ accountType: "UNIFIED", coin: [{ coin: "USDT", unrealisedPnl: "0", spotBorrow: "0" }] }],
});

function overview(list: unknown): unknown {
  return ok({ totalEquity: "1", list });
}

/** Публичные котировки спота: пара и её последняя цена. */
function tickers(pairs: ReadonlyArray<[string, string]>): unknown {
  return ok({ list: pairs.map(([symbol, lastPrice]) => ({ symbol, lastPrice })) });
}

async function read(answers: Record<string, unknown>, stable: string[] = []): Promise<Reading[]> {
  const { context } = transportOf(answers);
  return bybitKeySource(credentials, stable).read(context);
}

describe("подпись Bybit V5", () => {
  /**
   * Контрольный пример из документации: timestamp 1658384314791,
   * apiKey XXXXXXXXXX, recvWindow 5000, queryString
   * category=option&symbol=BTC-29JUL22-25000-C. Документация приводит итоговую
   * подпись, но САМ СЕКРЕТ в ней замаскирован, поэтому воспроизвести число
   * нельзя. Закрепляется ФОРМА подписываемой строки — её и сверяет биржа, —
   * а значение подписи закреплено на своём известном секрете.
   */
  const control = {
    timestamp: "1658384314791",
    apiKey: "XXXXXXXXXX",
    recvWindow: "5000",
    payload: "category=option&symbol=BTC-29JUL22-25000-C",
  };

  it("складывает строку как timestamp+apiKey+recvWindow+payload без разделителей", () => {
    expect(bybitSignString(control)).toBe(
      "1658384314791XXXXXXXXXX5000category=option&symbol=BTC-29JUL22-25000-C",
    );
  });

  it("на известном секрете даёт закреплённую подпись, hex в нижнем регистре", async () => {
    const signature = await bybitSignature("crypto-tracker-test-secret", control);
    expect(signature).toBe("9c1143d5844a802438a621327685e3553fd114624d3d95383c6b67082711fe71");
    expect(signature).toBe(signature.toLowerCase());
  });

  it("для POST подписывает тело JSON той же формой", () => {
    const body = '{"category":"option"}';
    expect(bybitSignString({ ...control, payload: body })).toBe(`1658384314791XXXXXXXXXX5000${body}`);
  });
});

describe("Источник Bybit", () => {
  it("складывает счета в Холдинги и подписывает каждый своим счётом", async () => {
    const readings = await read({
      "/v5/account/wallet-balance": cleanWallet,
      "/v5/asset/asset-overview": overview([
        { accountType: "FundingAccount", coinDetail: [{ coin: "USDT", equity: "10.5" }] },
        {
          accountType: "UnifiedTradingAccount",
          categories: [{ category: "CRYPTO", coinDetail: [{ coin: "BTC", equity: "0.25" }] }],
        },
        {
          accountType: "TradingBot",
          categories: [{ category: "DCA Bot", coinDetail: [{ coin: "ETH", equity: "2" }] }],
        },
      ]),
    });

    expect(readings.map((r) => [r.asset.key, r.account])).toEqual([
      ["bybit:USDT", "переводы"],
      ["bybit:BTC", "торговый · CRYPTO"],
      ["bybit:ETH", "бот · DCA Bot"],
    ]);
    // Адреса у биржи нет вовсе.
    expect(readings.every((r) => r.address === undefined)).toBe(true);
  });

  it("количество разбирается точно, без плавающей точки", async () => {
    const [reading] = await read({
      "/v5/account/wallet-balance": cleanWallet,
      "/v5/asset/asset-overview": overview([
        { accountType: "FundingAccount", coinDetail: [{ coin: "USDT", equity: "0.00100377" }] },
      ]),
    });
    expect(reading?.amount).toBe(1003770000000000n);
    expect(reading?.asset.decimals).toBe(18);
  });

  it("нулевые остатки Холдингами не становятся", async () => {
    const readings = await read({
      "/v5/account/wallet-balance": cleanWallet,
      "/v5/asset/asset-overview": overview([
        {
          accountType: "FundingAccount",
          coinDetail: [
            { coin: "USDT", equity: "0" },
            { coin: "USDC", equity: "0.00000000" },
            { coin: "BTC", equity: "" },
          ],
        },
      ]),
    });
    expect(readings).toEqual([]);
  });

  it("монета из справочника несёт цену и Базовый актив", async () => {
    const [reading] = await read({
      "/v5/account/wallet-balance": cleanWallet,
      "/v5/asset/asset-overview": overview([
        { accountType: "FundingAccount", coinDetail: [{ coin: "USDC", equity: "1" }] },
      ]),
    });
    expect(reading?.asset.price).toEqual({ kind: "coin", id: "usd-coin" });
    // Один USDC на бирже — это ровно один USDC при выводе.
    expect(reading?.asset.base).toBe("USDC");
  });

  it("Актив съёмки и он же, поднятый из истории, — один и тот же", async () => {
    // Правило толкования одно на съёмку и на восстановление. Два правила —
    // это два разных Портфеля: свежий Снимок сводит BTC биржи с BTC в Сети
    // в одну строку разреза, а перечитанный из истории — уже нет.
    const [reading] = await read({
      "/v5/account/wallet-balance": cleanWallet,
      "/v5/asset/asset-overview": overview([
        { accountType: "FundingAccount", coinDetail: [{ coin: "BTC", equity: "1" }] },
      ]),
    });

    expect(reading?.asset).toEqual(restoreAsset("bybit:BTC", "BTC", 18));
  });

  it("монета вне справочника получает тот же ключ и цену от самой биржи", async () => {
    const [reading] = await read({
      "/v5/account/wallet-balance": cleanWallet,
      "/v5/asset/asset-overview": overview([
        { accountType: "FundingAccount", coinDetail: [{ coin: "SERAPH", equity: "42" }] },
      ]),
      "/v5/market/tickers": tickers([["SERAPHUSDT", "0.1234"]]),
    });
    expect(reading?.asset.key).toBe("bybit:SERAPH");
    expect(reading?.asset.price).toEqual({ kind: "fixed", priceUsd: 0.1234, venue: "Bybit" });
    expect(reading?.asset.base).toBeUndefined();
  });

  it("объявленная монета котировку биржи не спрашивает вовсе", async () => {
    const { context, calls } = transportOf({
      "/v5/account/wallet-balance": cleanWallet,
      "/v5/asset/asset-overview": overview([
        { accountType: "FundingAccount", coinDetail: [{ coin: "BTC", equity: "1" }] },
      ]),
    });
    await bybitKeySource(credentials, []).read(context);
    expect(calls.some((call) => call.url.includes("tickers"))).toBe(false);
  });

  it("котировки берутся одним запросом на все незнакомые монеты, а не по одной", async () => {
    const { context, calls } = transportOf({
      "/v5/account/wallet-balance": cleanWallet,
      "/v5/asset/asset-overview": overview([
        {
          accountType: "FundingAccount",
          coinDetail: [
            { coin: "SERAPH", equity: "1" },
            { coin: "FLOCK", equity: "2" },
            { coin: "XO", equity: "3" },
          ],
        },
      ]),
      "/v5/market/tickers": tickers([
        ["SERAPHUSDT", "1"],
        ["FLOCKUSDT", "2"],
        ["XOUSDT", "3"],
      ]),
    });
    await bybitKeySource(credentials, []).read(context);
    expect(calls.filter((call) => call.url.includes("tickers"))).toHaveLength(1);
  });

  it("отказ котировок оставляет Актив без цены, а Источник — доступным", async () => {
    const readings = await read({
      "/v5/account/wallet-balance": cleanWallet,
      "/v5/asset/asset-overview": overview([
        { accountType: "FundingAccount", coinDetail: [{ coin: "SERAPH", equity: "42" }] },
      ]),
      "/v5/market/tickers": new Error("рынок не ответил"),
    });
    expect(readings).toHaveLength(1);
    expect(readings[0]?.asset.price).toEqual({ kind: "unknown" });
  });

  it("монета без пары к USDT остаётся без цены, а не оценивается наугад", async () => {
    const [reading] = await read({
      "/v5/account/wallet-balance": cleanWallet,
      "/v5/asset/asset-overview": overview([
        { accountType: "FundingAccount", coinDetail: [{ coin: "OBT", equity: "5" }] },
      ]),
      "/v5/market/tickers": tickers([["OBTBTC", "0.5"]]),
    });
    expect(reading?.asset.price).toEqual({ kind: "unknown" });
  });

  it("нулевая котировка не годится: ноль вычел бы Актив из суммы бесследно", async () => {
    const [reading] = await read({
      "/v5/account/wallet-balance": cleanWallet,
      "/v5/asset/asset-overview": overview([
        { accountType: "FundingAccount", coinDetail: [{ coin: "XO", equity: "5" }] },
      ]),
      "/v5/market/tickers": tickers([["XOUSDT", "0"]]),
    });
    expect(reading?.asset.price).toEqual({ kind: "unknown" });
  });

  it("стабильность объявляется конфигурацией, а не угадывается по символу", async () => {
    const [reading] = await read(
      {
        "/v5/account/wallet-balance": cleanWallet,
        "/v5/asset/asset-overview": overview([
          { accountType: "FundingAccount", coinDetail: [{ coin: "USDT", equity: "1" }] },
        ]),
      },
      ["USDT"],
    );
    expect(reading?.asset.stable).toBe(true);
  });

  it("строка в долларах вместо монет бракует Снимок, а не толкуется наугад", async () => {
    await expect(
      read({
        "/v5/account/wallet-balance": cleanWallet,
        "/v5/asset/asset-overview": overview([
          {
            accountType: "Alpha",
            categories: [
              {
                category: "farm",
                coinDetail: [{ coin: "TAC", equity: "100", extMap: { equityUnit: "USD" } }],
              },
            ],
          },
        ]),
      }),
    ).rejects.toThrow(/в единицах USD/);
  });

  it("незнакомый тип счёта с деньгами бракует Снимок", async () => {
    await expect(
      read({
        "/v5/account/wallet-balance": cleanWallet,
        "/v5/asset/asset-overview": overview([
          { accountType: "CryptoLoans", coinDetail: [{ coin: "BTC", equity: "0.5" }] },
        ]),
      }),
    ).rejects.toThrow(/CryptoLoans/);
  });

  it("незнакомый тип счёта без денег ничего не ломает", async () => {
    const readings = await read({
      "/v5/account/wallet-balance": cleanWallet,
      "/v5/asset/asset-overview": overview([
        { accountType: "PayLater", coinDetail: [{ coin: "USDT", equity: "0" }] },
      ]),
    });
    expect(readings).toEqual([]);
  });

  it("считает счета, которых нет в примерах документации: TradFi и Launchpool", async () => {
    const readings = await read({
      "/v5/account/wallet-balance": cleanWallet,
      "/v5/asset/asset-overview": overview([
        { accountType: "TradFi", coinDetail: [{ coin: "USDT", equity: "100" }] },
        { accountType: "Launchpool", coinDetail: [{ coin: "SOL", equity: "3" }] },
      ]),
    });
    expect(readings.map((r) => r.account)).toEqual(["TradFi", "Launchpool"]);
  });

  it("константы биржи сверяются по факту ответа: обе записи PayLater бракуют одинаково", async () => {
    // Документация обещает тип PayLater, а пример ответа отдаёт BybitPayLater.
    // Список считаемых счетов закрытый, поэтому обе записи ловятся правилом,
    // а не совпадением с документацией.
    for (const accountType of ["PayLater", "BybitPayLater"]) {
      await expect(
        read({
          "/v5/account/wallet-balance": cleanWallet,
          "/v5/asset/asset-overview": overview([
            { accountType, coinDetail: [{ coin: "USDT", equity: "5" }] },
          ]),
        }),
      ).rejects.toThrow(new RegExp(accountType));
    }
  });

  it("отрицательное количество — это заём, и оно бракует Снимок", async () => {
    await expect(
      read({
        "/v5/account/wallet-balance": cleanWallet,
        "/v5/asset/asset-overview": overview([
          { accountType: "FundingAccount", coinDetail: [{ coin: "BTC", equity: "-0.001" }] },
        ]),
      }),
    ).rejects.toThrow(/заём/);
  });

  it("минус ноль — артефакт округления, а не заём", async () => {
    // «-0» бракует весь Снимок, если знак проверяется раньше нуля, — и биржа
    // присылает его обычной пустой строкой счёта.
    const snapshot = await read({
      "/v5/account/wallet-balance": cleanWallet,
      "/v5/asset/asset-overview": overview([
        {
          accountType: "FundingAccount",
          coinDetail: [
            { coin: "BTC", equity: "-0.00000000" },
            { coin: "USDT", equity: "7" },
          ],
        },
      ]),
    });

    // Нулевая строка Холдингом не становится, а соседняя доезжает как обычно.
    expect(snapshot.map((holding) => holding.asset.symbol)).toEqual(["USDT"]);
  });

  it("непонятое значение сторожевой проверки не сходит за ноль", async () => {
    // Проверка обязана падать в сторону отказа: пропущенный PnL завысил бы
    // Снимок при ЧИСТОЙ Полноте, то есть соврал бы, ничем этого не выдав.
    await expect(
      read({
        "/v5/account/wallet-balance": ok({
          list: [{ accountType: "UNIFIED", coin: [{ coin: "BTC", unrealisedPnl: 12.5 }] }],
        }),
        "/v5/asset/asset-overview": overview([]),
      }),
    ).rejects.toThrow(/нереализованным PnL/);
  });

  it("отсутствующее поле сторожевой проверки Снимок не бракует", async () => {
    // Поля может не быть у счёта вовсе — проверять тогда нечего.
    const snapshot = await read({
      "/v5/account/wallet-balance": ok({
        list: [{ accountType: "UNIFIED", coin: [{ coin: "USDT" }] }],
      }),
      "/v5/asset/asset-overview": overview([
        { accountType: "FundingAccount", coinDetail: [{ coin: "USDT", equity: "3" }] },
      ]),
    });

    expect(snapshot).toHaveLength(1);
  });

  it("открытая позиция бракует Снимок: вычесть PnL система не умеет", async () => {
    await expect(
      read({
        "/v5/account/wallet-balance": ok({
          list: [
            { accountType: "UNIFIED", coin: [{ coin: "BTC", unrealisedPnl: "12.5", spotBorrow: "0" }] },
          ],
        }),
        "/v5/asset/asset-overview": overview([]),
      }),
    ).rejects.toThrow(/нереализованным PnL/);
  });

  it("заёмные средства бракуют Снимок", async () => {
    await expect(
      read({
        "/v5/account/wallet-balance": ok({
          list: [
            { accountType: "UNIFIED", coin: [{ coin: "USDT", unrealisedPnl: "0", spotBorrow: "1000" }] },
          ],
        }),
        "/v5/asset/asset-overview": overview([]),
      }),
    ).rejects.toThrow(/заёмные средства/);
  });

  it("ошибка биржи доносится её же текстом", async () => {
    await expect(
      read({
        "/v5/account/wallet-balance": { retCode: 10002, retMsg: "invalid request, please check your timestamp" },
        "/v5/asset/asset-overview": overview([]),
      }),
    ).rejects.toThrow(/10002.*timestamp/);
  });

  it("не ответил любой из запросов — недоступен весь Источник, частичной биржи не бывает", async () => {
    await expect(
      read({
        "/v5/account/wallet-balance": cleanWallet,
        "/v5/asset/asset-overview": new Error("узел не ответил"),
      }),
    ).rejects.toThrow(/узел не ответил/);
  });

  it("подписывает каждый запрос и шлёт заголовки Bybit", async () => {
    const { context, calls } = transportOf({
      "/v5/account/wallet-balance": cleanWallet,
      "/v5/asset/asset-overview": overview([]),
    });
    await bybitKeySource(credentials, []).read(context);

    const wallet = calls.find((call) => call.url.includes("wallet-balance"));
    expect(wallet?.url).toContain("?accountType=UNIFIED");
    const headers = wallet?.init?.headers ?? {};
    expect(headers["X-BAPI-API-KEY"]).toBe("ключ");
    expect(headers["X-BAPI-RECV-WINDOW"]).toBe("5000");
    expect(headers["X-BAPI-SIGN"]).toMatch(/^[0-9a-f]{64}$/);

    // Подпись считается от той же строки запроса, что уходит в URL.
    const timestamp = headers["X-BAPI-TIMESTAMP"] ?? "";
    const expected = await bybitSignature(credentials.apiSecret, {
      timestamp,
      apiKey: credentials.apiKey,
      recvWindow: "5000",
      payload: "accountType=UNIFIED",
    });
    expect(headers["X-BAPI-SIGN"]).toBe(expected);
  });

  it("у обзора счетов параметров нет, поэтому подписывается пустая строка", async () => {
    const { context, calls } = transportOf({
      "/v5/account/wallet-balance": cleanWallet,
      "/v5/asset/asset-overview": overview([]),
    });
    await bybitKeySource(credentials, []).read(context);

    const overviewCall = calls.find((call) => call.url.includes("asset-overview"));
    expect(overviewCall?.url).not.toContain("?");
  });

  it("ошибка биржи опознаётся классом, а не текстом", async () => {
    const { context } = transportOf({
      "/v5/account/wallet-balance": { retCode: 10003, retMsg: "API key is invalid" },
      "/v5/asset/asset-overview": overview([]),
    });
    await expect(bybitKeySource(credentials, []).read(context)).rejects.toBeInstanceOf(BybitError);
  });
});
