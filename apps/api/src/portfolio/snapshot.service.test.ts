import "reflect-metadata";
import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import type { Transport } from "@crypto-tracker/domain/types";
import { AppModule } from "../app.module";
import { NETWORK_TRANSPORT } from "../http/network.transport";
import { PrismaService } from "../prisma/prisma.service";
import { UsersService } from "../users/users.service";
import { CredentialsService } from "../credentials/credentials.service";
import { markSourcesChanged, WatchlistService } from "../watchlist/watchlist.service";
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

/**
 * Адрес Bitcoin с настоящей контрольной суммой и остаток на нём, как его
 * отдаёт blockstream. Из всех семейств это самое дешёвое в подмене: один
 * запрос с одним ответом, тогда как узел EVM потребовал бы кодировать
 * мультиколл — то есть проверять кодировщик, а не свежесть.
 */
const BITCOIN = "1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa";
const ONE_BTC = {
  chain_stats: { funded_txo_sum: 100_000_000, spent_txo_sum: 0 },
  mempool_stats: { funded_txo_sum: 0, spent_txo_sum: 0 },
};

/** Сутки: порог свежести, при котором готовый Снимок заведомо не устарел по времени. */
const DAY = 24 * 60 * 60 * 1000;

/** Символы Активов Снимка — чем и проверяется, по какому составу он снят. */
const symbols = (result: {
  snapshot: { holdings: Array<{ asset: { symbol: string } }> };
}): string[] => result.snapshot.holdings.map((holding) => holding.asset.symbol);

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

  /** Дождаться, пока идущая съёмка дойдёт до названного запроса. */
  async function reached(fragment: string): Promise<void> {
    for (let tick = 0; tick < 400; tick += 1) {
      if (seen.some((url) => url.includes(fragment))) return;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    throw new Error(`Съёмка не дошла до ${fragment}`);
  }

  it("правка, пришедшая после чтения состава, не оставляет Снимок свежим", async () => {
    await startWith({
      "/v5/user/query-api": READ_ONLY_KEY,
      "/v5/account/wallet-balance": NO_POSITIONS,
      "/v5/asset/asset-overview": overview([{ coin: "USDT", equity: "10" }]),
      "blockstream.info": ONE_BTC,
      "api.coingecko.com": { tether: { usd: 1 }, bitcoin: { usd: 100_000 } },
    });

    // Правка вклинивается ровно в ту щель, из-за которой проверка и чинилась:
    // Список УЖЕ прочитан — `PortfolioConfigService.forUser` читает его перед
    // ключом площадки, — а метку времени `buildSnapshot` ещё не поставил.
    // Снимок выходит без нового Адреса, но с `takenAt` МОЛОЖЕ правки, и
    // сравнение по `takenAt` признавало его свежим на весь порог.
    const watchlist = app.get(WatchlistService);
    const credentials = app.get(CredentialsService);
    const readKey = credentials.read.bind(credentials);
    let edited = false;
    credentials.read = async (id: string) => {
      const secrets = await readKey(id);
      if (!edited) {
        edited = true;
        await watchlist.add(id, { family: "bitcoin", address: BITCOIN });
      }
      return secrets;
    };

    const first = await snapshots.take(userId);
    // Нового Адреса в нём и правда нет: он завёлся позже чтения Списка.
    expect(symbols(first)).toEqual(["USDT"]);
    // И в историю такой Снимок не идёт: состав, по которому он собран,
    // к моменту записи уже сменился.
    expect(first.stored).toBe(false);
    expect(first.failures.map((failure) => failure.kind)).toEqual(["composition"]);
    expect(await prisma.snapshot.count()).toBe(0);

    const outcome = await snapshots.takeIfStale(userId, DAY);
    expect(outcome.kind).toBe("attempt");
    if (outcome.kind !== "attempt") return;
    // Средства нового Кошелька на месте: сняли заново по нынешнему составу.
    expect(symbols(outcome.attempt)).toContain("BTC");
  });

  it("к съёмке, начатой до правки, второе открытие не присоединяется", async () => {
    let release = (): void => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });

    await startWith({
      "/v5/user/query-api": READ_ONLY_KEY,
      "/v5/account/wallet-balance": NO_POSITIONS,
      // Обход подвисает на бирже — это и есть окно, в котором приходит правка.
      "/v5/asset/asset-overview": gate.then(() => overview([{ coin: "USDT", equity: "10" }])),
      "blockstream.info": ONE_BTC,
      "api.coingecko.com": { tether: { usd: 1 }, bitcoin: { usd: 100_000 } },
    });

    const first = snapshots.takeIfStale(userId, DAY);
    await reached("/v5/asset/asset-overview");

    // Владелец завёл Кошелёк, пока первая вкладка обходит Источники.
    await app.get(WatchlistService).add(userId, { family: "bitcoin", address: BITCOIN });

    // Вторая вкладка открывает дашборд. Присоединиться к идущему обходу
    // значило бы выдать Снимок без нового Кошелька за только что снятый.
    const second = snapshots.takeIfStale(userId, DAY);
    release();

    const [before, after] = await Promise.all([first, second]);
    expect(before.kind).toBe("attempt");
    expect(after.kind).toBe("attempt");
    if (before.kind !== "attempt" || after.kind !== "attempt") return;

    expect(after.attempt.attemptId).not.toBe(before.attempt.attemptId);
    expect(symbols(before.attempt)).toEqual(["USDT"]);
    expect(symbols(after.attempt)).toContain("BTC");
  });

  it("Снимок по составу, которого уже нет, в историю не идёт — но владельцу отдаётся", async () => {
    let release = (): void => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });

    await startWith({
      "/v5/user/query-api": READ_ONLY_KEY,
      "/v5/account/wallet-balance": NO_POSITIONS,
      // Первая съёмка виснет на бирже: это те двадцать секунд, за которые
      // состав успевает поменяться, а вторая Попытка — начаться и кончиться.
      "/v5/asset/asset-overview": gate.then(() => overview([{ coin: "USDT", equity: "10" }])),
      "blockstream.info": ONE_BTC,
      "api.coingecko.com": { tether: { usd: 1 }, bitcoin: { usd: 100_000 } },
    });

    const slow = snapshots.takeIfStale(userId, DAY);
    await reached("/v5/asset/asset-overview");
    await app.get(WatchlistService).add(userId, { family: "bitcoin", address: BITCOIN });

    // Вторая вкладка снимает по НОВОМУ составу и успевает записать Снимок
    // раньше первой: биржа отвечает ей сразу, пока первая всё ещё висит.
    answers["/v5/asset/asset-overview"] = overview([{ coin: "USDT", equity: "10" }]);
    const quick = await snapshots.takeIfStale(userId, DAY);
    if (quick.kind !== "attempt" || !quick.attempt.stored) {
      throw new Error("Съёмка по нынешнему составу должна была попасть в историю");
    }
    expect(symbols(quick.attempt)).toContain("BTC");

    release();
    const outcome = await slow;
    if (outcome.kind !== "attempt") throw new Error("Первая съёмка обязана была состояться");

    // Снимок владельцу отдан: он полон и свеж, просто снят по составу,
    // которого уже нет.
    expect(symbols(outcome.attempt)).toEqual(["USDT"]);
    expect(outcome.attempt.snapshot.unavailableSources).toEqual([]);
    // А в историю не попал: сравнивать его с соседями по истории нельзя.
    expect(outcome.attempt.stored).toBe(false);
    expect(outcome.attempt.failures.map((failure) => failure.kind)).toEqual(["composition"]);
    expect(await prisma.snapshot.count()).toBe(1);

    // Дыра в истории объяснена журналом, а не догадкой.
    const attempt = await prisma.attempt.findUniqueOrThrow({
      where: { id: outcome.attempt.attemptId },
      include: { failures: true },
    });
    expect(attempt.outcome).toBe("failed");
    expect(attempt.reason).toMatch(/состав Источников изменился/);
    expect(attempt.failures).toHaveLength(1);
  });

  it("правка, ещё не зафиксированная в базе, не оставляет Снимок свежим", async () => {
    let release = (): void => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });

    await startWith({
      "/v5/user/query-api": READ_ONLY_KEY,
      "/v5/account/wallet-balance": NO_POSITIONS,
      "/v5/asset/asset-overview": gate.then(() => overview([{ coin: "USDT", equity: "10" }])),
      "blockstream.info": ONE_BTC,
      "api.coingecko.com": { tether: { usd: 1 }, bitcoin: { usd: 100_000 } },
    });

    // Щель между UPDATE и COMMIT воспроизводится настоящей транзакцией,
    // а не подрисованными метками: время правки ставится часами процесса
    // при UPDATE, а видимой правка становится только при COMMIT. Съёмка,
    // начатая внутри этого окна, читает состав БЕЗ правки, но по часам
    // выглядит начатой ПОСЛЕ неё.
    let commit = (): void => {};
    const committing = new Promise<void>((resolve) => {
      commit = resolve;
    });
    let stamp = (): void => {};
    const stamped = new Promise<void>((resolve) => {
      stamp = resolve;
    });
    const edit = prisma.$transaction(
      async (tx) => {
        // Ровно то, что делает `WatchlistService.add`: строка Списка и отметка
        // состава одной транзакцией. Своя транзакция нужна теста ради — иначе
        // момент фиксации не в нашей власти.
        await tx.watchedAddress.create({ data: { userId, family: "bitcoin", address: BITCOIN } });
        await markSourcesChanged(tx, userId);
        stamp();
        await committing;
      },
      { timeout: 30_000, maxWait: 10_000 },
    );

    try {
      await stamped;
      const shooting = snapshots.take(userId);
      // Съёмка уже прочитала состав — правки в нём нет, она не зафиксирована.
      await reached("/v5/asset/asset-overview");
      commit();
      await edit;
      release();
      const first = await shooting;
      expect(symbols(first)).toEqual(["USDT"]);

      // Следующее открытие дашборда обязано снять заново: Снимок собран
      // по составу без Кошелька, каким бы поздним ни выглядел его старт.
      const outcome = await snapshots.takeIfStale(userId, DAY);
      if (outcome.kind !== "attempt") {
        throw new Error("Снимок без только что заведённого Кошелька признан свежим");
      }
      expect(symbols(outcome.attempt)).toContain("BTC");
    } finally {
      commit();
      await edit.catch(() => undefined);
    }
  });
});
