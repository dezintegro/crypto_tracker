import "reflect-metadata";
import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import type { Transport } from "@crypto-tracker/domain/types";
import { AppModule } from "../app.module";
import { NETWORK_TRANSPORT } from "../http/network.transport";
import { PrismaService } from "../prisma/prisma.service";
import { UsersService } from "../users/users.service";
import { CredentialsService } from "../credentials/credentials.service";
import { WatchlistService } from "../watchlist/watchlist.service";
import { SnapshotService } from "./snapshot.service";

/**
 * Сборка проверяется на Источнике-бирже, а не на Сети: он читается двумя
 * понятными ответами, тогда как узел Сети потребовал бы кодировать
 * мультиколл — то есть проверять кодировщик виема, а не сборку Снимка.
 */
const ok = (result: unknown): unknown => ({ retCode: 0, retMsg: "OK", result });

type Answers = Record<string, unknown>;

function transportOf(answers: Answers, seen: string[] = []): Transport {
  return async (url) => {
    seen.push(url);
    const key = Object.keys(answers).find((candidate) => url.includes(candidate));
    if (key === undefined) throw new Error(`Тест не подготовил ответ для ${url}`);
    const answer = answers[key];
    if (answer instanceof Error) throw answer;
    return answer;
  };
}

const READ_ONLY_KEY = ok({ readOnly: 1, permissions: { Wallet: ["AccountTransfer"] } });
const NO_POSITIONS = ok({ list: [] });

function overview(coinDetail: Array<{ coin: string; equity: string }>): unknown {
  return ok({ totalEquity: "1", list: [{ accountType: "FundingAccount", coinDetail }] });
}

describe("сборка Снимка на сервере", () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let snapshots: SnapshotService;
  let userId: string;
  let seen: string[];
  let answers: Answers;

  async function startWith(prepared: Answers): Promise<void> {
    answers = prepared;
    seen = [];
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(NETWORK_TRANSPORT)
      .useValue(((url, init) => transportOf(answers, seen)(url, init)) satisfies Transport)
      .compile();
    app = moduleRef.createNestApplication();
    await app.init();

    prisma = app.get(PrismaService);
    snapshots = app.get(SnapshotService);
    await prisma.attempt.deleteMany();
    await prisma.apiCredential.deleteMany();
    await prisma.watchedAddress.deleteMany();
    await prisma.enabledPerpDex.deleteMany();
    await prisma.user.deleteMany();
    userId = (await app.get(UsersService).ensureOwner()).id;

    // Список пуст: он-чейн Источники выключены, и Полнота от этого не страдает.
    await app.get(WatchlistService).setPerpDex(userId, "hyperliquid", false);
    await app.get(WatchlistService).setPerpDex(userId, "lighter", false);
    await app.get(CredentialsService).save(userId, { key: "ключ", secret: "секрет" });
  }

  afterEach(async () => {
    await app?.close();
  });

  it("полный Снимок сохраняется целиком: Холдинги и цены", async () => {
    await startWith({
      "/v5/user/query-api": READ_ONLY_KEY,
      "/v5/account/wallet-balance": NO_POSITIONS,
      "/v5/asset/asset-overview": overview([{ coin: "USDT", equity: "10.5" }]),
      "api.coingecko.com": { tether: { usd: 1 } },
    });

    const result = await snapshots.take(userId);
    expect(result.stored).toBe(true);
    expect(result.failures).toEqual([]);

    const stored = await prisma.snapshot.findFirstOrThrow({
      include: { holdings: true, prices: true },
    });
    expect(stored.holdings).toHaveLength(1);
    expect(stored.holdings[0]?.assetKey).toBe("bybit:USDT");
    expect(stored.holdings[0]?.symbol).toBe("USDT");
    expect(stored.holdings[0]?.sourceKind).toBe("exchange");
    expect(stored.holdings[0]?.account).toBe("переводы");
    expect(stored.prices).toHaveLength(1);
    expect(stored.prices[0]?.origin).toBe("coingecko");
    expect(Number(stored.totalUsd)).toBeCloseTo(10.5, 6);
  });

  it("Снимок — исход Попытки, один к одному", async () => {
    await startWith({
      "/v5/user/query-api": READ_ONLY_KEY,
      "/v5/account/wallet-balance": NO_POSITIONS,
      "/v5/asset/asset-overview": overview([{ coin: "USDT", equity: "1" }]),
      "api.coingecko.com": { tether: { usd: 1 } },
    });

    const result = await snapshots.take(userId);
    if (!result.stored) throw new Error(`Снимок не попал в историю: ${JSON.stringify(result.failures)}`);
    const attempt = await prisma.attempt.findUniqueOrThrow({
      where: { id: result.attemptId },
      include: { snapshot: true },
    });
    expect(attempt.outcome).toBe("snapshot");
    expect(attempt.reason).toBeNull();
    expect(attempt.snapshot?.id).toBe(result.snapshotId);
    expect(attempt.finishedAt).not.toBeNull();
  });

  it("не ответивший Источник бракует Снимок, и в базу не попадает ни один Холдинг", async () => {
    await startWith({
      "/v5/user/query-api": READ_ONLY_KEY,
      "/v5/account/wallet-balance": NO_POSITIONS,
      "/v5/asset/asset-overview": new Error("Bybit не ответил"),
      "api.coingecko.com": {},
    });

    const result = await snapshots.take(userId);
    expect(result.stored).toBe(false);
    expect(result.failures.map((failure) => failure.kind)).toEqual(["source"]);
    // Снимок при этом отдан наружу: свежий неполный честнее вчерашней суммы.
    expect(result.snapshot.unavailableSources).toHaveLength(1);

    expect(await prisma.snapshot.count()).toBe(0);
    expect(await prisma.holding.count()).toBe(0);
  });

  it("неудачная Попытка хранит причину и разбор, а не данные", async () => {
    await startWith({
      "/v5/user/query-api": READ_ONLY_KEY,
      "/v5/account/wallet-balance": NO_POSITIONS,
      "/v5/asset/asset-overview": new Error("узел молчит"),
      "api.coingecko.com": {},
    });

    const result = await snapshots.take(userId);
    const attempt = await prisma.attempt.findUniqueOrThrow({
      where: { id: result.attemptId },
      include: { failures: true },
    });
    expect(attempt.outcome).toBe("failed");
    expect(attempt.reason).toMatch(/не ответили Источники: bybit/);
    expect(attempt.failures).toHaveLength(1);
    expect(attempt.failures[0]?.kind).toBe("source");
    expect(attempt.failures[0]?.reason).toMatch(/узел молчит/);
  });

  it("отказ источника цен бракует Снимок: сумма занижена на неизвестную величину", async () => {
    await startWith({
      "/v5/user/query-api": READ_ONLY_KEY,
      "/v5/account/wallet-balance": NO_POSITIONS,
      "/v5/asset/asset-overview": overview([{ coin: "USDT", equity: "10" }]),
      "api.coingecko.com": new Error("429 Too Many Requests"),
    });

    const result = await snapshots.take(userId);
    expect(result.stored).toBe(false);
    expect(result.failures.map((failure) => failure.kind)).toEqual(["price"]);
    expect(await prisma.snapshot.count()).toBe(0);
  });

  it("Актив, цену которого спрашивать негде, Снимок не бракует", async () => {
    await startWith({
      "/v5/user/query-api": READ_ONLY_KEY,
      "/v5/account/wallet-balance": NO_POSITIONS,
      "/v5/asset/asset-overview": overview([{ coin: "SERAPH", equity: "42" }]),
      // Ни в справочнике, ни у самой биржи цены нет.
      "/v5/market/tickers": ok({ list: [] }),
      "api.coingecko.com": {},
    });

    const result = await snapshots.take(userId);
    expect(result.stored).toBe(true);
    expect(result.snapshot.unpricedAssets).toEqual(["SERAPH"]);

    const stored = await prisma.snapshot.findFirstOrThrow({
      include: { holdings: true, prices: true },
    });
    // Количество есть, строки цены нет: недостача видна поимённо.
    expect(stored.holdings).toHaveLength(1);
    expect(stored.prices).toHaveLength(0);
    expect(Number(stored.totalUsd)).toBe(0);
  });

  it("цена от площадки отмечается своим происхождением", async () => {
    await startWith({
      "/v5/user/query-api": READ_ONLY_KEY,
      "/v5/account/wallet-balance": NO_POSITIONS,
      "/v5/asset/asset-overview": overview([{ coin: "SERAPH", equity: "10" }]),
      "/v5/market/tickers": ok({ list: [{ symbol: "SERAPHUSDT", lastPrice: "2" }] }),
      "api.coingecko.com": {},
    });

    await snapshots.take(userId);
    const stored = await prisma.snapshot.findFirstOrThrow({ include: { prices: true } });
    expect(stored.prices[0]?.origin).toBe("venue");
  });

  it("количество переживает запись и чтение без потерь на восемнадцати знаках", async () => {
    await startWith({
      "/v5/user/query-api": READ_ONLY_KEY,
      "/v5/account/wallet-balance": NO_POSITIONS,
      "/v5/asset/asset-overview": overview([{ coin: "USDT", equity: "12345678.00100377" }]),
      "api.coingecko.com": { tether: { usd: 1 } },
    });

    await snapshots.take(userId);
    const stored = await prisma.snapshot.findFirstOrThrow({ include: { holdings: true } });
    // Ни округления, ни хвостовых нулей: в базе ровно то, что прочитано.
    expect(stored.holdings[0]?.amount.toString()).toBe("12345678.00100377");
  });

});
