import "reflect-metadata";
import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import request from "supertest";
import { toMinorUnitsFromText } from "@crypto-tracker/domain/decimal";
import type { Transport } from "@crypto-tracker/domain/types";
import { AppModule } from "../app.module";
import { CredentialsService } from "../credentials/credentials.service";
import { NETWORK_TRANSPORT } from "../http/network.transport";
import { PrismaService } from "../prisma/prisma.service";
import { testToken } from "../testing/app";
import { UsersService } from "../users/users.service";
import { WatchlistService } from "../watchlist/watchlist.service";
import type { AttemptRecord } from "./attempts.controller";
import type { LatestResponse, TakeResponse } from "./snapshots.controller";

/**
 * Эндпоинты проверяются насквозь: HTTP → сборка → Postgres → чтение обратно
 * → Дифф. Подменена ровно одна вещь — сеть, и подменена на границе, где
 * приложение с ней и разговаривает.
 *
 * Источник — биржа: он читается двумя понятными ответами, тогда как узел
 * Сети потребовал бы кодировать мультиколл, то есть проверять кодировщик,
 * а не эндпоинт.
 */
const ok = (result: unknown): unknown => ({ retCode: 0, retMsg: "OK", result });

type Answers = Record<string, unknown>;

const READ_ONLY_KEY = ok({ readOnly: 1, permissions: { Wallet: ["AccountTransfer"] } });
const NO_POSITIONS = ok({ list: [] });

function overview(coinDetail: Array<{ coin: string; equity: string }>): unknown {
  return ok({ totalEquity: "1", list: [{ accountType: "FundingAccount", coinDetail }] });
}

/** Биржа с одним USDT и ценой доллара: сумма Снимка равна количеству. */
function answersWith(usdt: string, priceUsd = 1): Answers {
  return {
    "/v5/user/query-api": READ_ONLY_KEY,
    "/v5/account/wallet-balance": NO_POSITIONS,
    "/v5/asset/asset-overview": overview([{ coin: "USDT", equity: usdt }]),
    "api.coingecko.com": { tether: { usd: priceUsd }, bitcoin: { usd: 100_000 } },
  };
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

describe("эндпоинты Снимка", () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let userId: string;
  let answers: Answers;

  const bearer = (): string => `Bearer ${testToken()}`;
  const take = (query = ""): request.Test =>
    request(app.getHttpServer()).post(`/snapshots${query}`).set("Authorization", bearer());
  const latest = (query = ""): request.Test =>
    request(app.getHttpServer()).get(`/snapshots/latest${query}`).set("Authorization", bearer());
  const diffOf = (id: string, query = ""): request.Test =>
    request(app.getHttpServer())
      .get(`/snapshots/${id}/diff${query}`)
      .set("Authorization", bearer());
  const attempts = (query = ""): request.Test =>
    request(app.getHttpServer()).get(`/attempts${query}`).set("Authorization", bearer());
  /** Правка Списка идёт тем же путём, что и из браузера: через HTTP. */
  const addAddress = (body: object): request.Test =>
    request(app.getHttpServer()).post("/watchlist").set("Authorization", bearer()).send(body);
  const renameWallet = (id: string, body: object): request.Test =>
    request(app.getHttpServer())
      .patch(`/watchlist/${id}`)
      .set("Authorization", bearer())
      .send(body);

  beforeEach(async () => {
    // Порог свежести выключен: почти каждый набор снимает два Снимка подряд,
    // и умолчание в минуту превратило бы второй в повторную выдачу первого.
    // Порог проверяется отдельно и явно.
    process.env["SNAPSHOT_FRESHNESS_MS"] = "0";
    answers = answersWith("10");

    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(NETWORK_TRANSPORT)
      .useValue((async (url) => {
        const key = Object.keys(answers).find((candidate) => url.includes(candidate));
        if (key === undefined) throw new Error(`Тест не подготовил ответ для ${url}`);
        const answer = answers[key];
        if (answer instanceof Error) throw answer;
        return answer;
      }) satisfies Transport)
      .compile();
    app = moduleRef.createNestApplication();
    await app.init();

    prisma = app.get(PrismaService);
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
  });

  afterEach(async () => {
    delete process.env["SNAPSHOT_FRESHNESS_MS"];
    await app?.close();
  });

  /** Снять Снимок и получить исход разобранным, а не как `unknown`. */
  async function snap(query = ""): Promise<TakeResponse> {
    const response = await take(query);
    expect(response.status).toBe(201);
    return response.body as TakeResponse;
  }

  /** Сдвинуть Снимок в прошлое: иначе оба окажутся моложе горизонта Базы. */
  async function backdate(snapshotId: string, ms: number): Promise<void> {
    const row = await prisma.snapshot.findUniqueOrThrow({ where: { id: snapshotId } });
    await prisma.snapshot.update({
      where: { id: snapshotId },
      data: { takenAt: new Date(row.takenAt.getTime() - ms) },
    });
  }

  const DAY = 24 * 60 * 60 * 1000;

  it("POST снимает Снимок, кладёт в историю и отдаёт его целиком", async () => {
    const result = await snap();

    expect(result.outcome).toBe("stored");
    if (result.outcome !== "stored") return;
    expect(result.snapshot.totalValueUsd).toBeCloseTo(10, 6);
    expect(result.snapshot.holdings).toHaveLength(1);
    expect(result.snapshot.unavailableSources).toEqual([]);
    expect(result.snapshot.priceFailures).toEqual([]);
    // Снимок самодостаточен: время едет вместе с числами.
    expect(new Date(result.snapshot.at).getTime()).toBeGreaterThan(0);
    // Сравнивать не с чем — это отдельный ответ, а не нулевой Дифф.
    expect(result.diff.kind).toBe("no-baseline");
  });

  it("количество едет точной десятичной строкой, а не числом с плавающей точкой", async () => {
    // Восемнадцать значащих знаков в IEEE-754 не помещаются: через `number`
    // это количество вернулось бы искажённым (ADR-0003).
    answers = answersWith("1.234567890123456789");
    const result = await snap();
    if (result.outcome !== "stored") throw new Error("Снимок не попал в историю");

    const amount = result.snapshot.holdings[0]?.amount;
    expect(amount?.decimal).toBe("1.234567890123456789");
    expect(toMinorUnitsFromText(amount!.decimal, amount!.decimals)).toBe(
      1_234_567_890_123_456_789n,
    );
  });

  it("пыль на счету читается из базы наравне с целой монетой", async () => {
    // Decimal переходит на экспоненциальную запись («1e-7») ниже миллионной
    // доли, и разбор десятичной дроби на ней спотыкался: настоящий счёт
    // такую пыль приносит постоянно, а моки — нет.
    answers = answersWith("0.0000001");
    const result = await snap();

    expect(result.outcome).toBe("stored");
    if (result.outcome !== "stored") return;
    expect(result.snapshot.holdings[0]?.amount.decimal).toBe("0.0000001");

    // И то же самое на обратном пути, из базы: Снимок читается целиком.
    const back = (await latest()).body as LatestResponse;
    expect(back.outcome).toBe("snapshot");
    if (back.outcome !== "snapshot") return;
    expect(back.snapshot.holdings[0]?.amount.decimal).toBe("0.0000001");
  });

  it("порог свежести отдаёт готовый Снимок, не ходя в сеть", async () => {
    const first = await snap();
    if (first.outcome !== "stored") throw new Error("Снимок не попал в историю");

    process.env["SNAPSHOT_FRESHNESS_MS"] = String(DAY);
    // Сеть отвечает ошибкой на всё: если сервер туда пойдёт, набор упадёт.
    answers = { "": new Error("сеть трогать не должны были") };

    const second = await snap();
    expect(second.outcome).toBe("reused");
    if (second.outcome !== "reused") return;
    expect(second.snapshotId).toBe(first.snapshotId);
    expect(await prisma.snapshot.count()).toBe(1);
  });

  it("добавленный Адрес делает готовый Снимок несвежим: сервер снимает заново", async () => {
    const first = await snap();
    if (first.outcome !== "stored") throw new Error("Снимок не попал в историю");

    // Порог с запасом: по одному только времени второй POST вернул бы первый
    // Снимок — тот, в котором нового Кошелька нет.
    process.env["SNAPSHOT_FRESHNESS_MS"] = String(DAY);
    answers = { ...answersWith("10"), "blockstream.info": ONE_BTC };

    const added = await addAddress({ family: "bitcoin", address: BITCOIN, wallet: "холодный" });
    expect(added.status).toBe(201);

    const second = await snap();
    expect(second.outcome).toBe("stored");
    if (second.outcome !== "stored") return;

    expect(second.snapshotId).not.toBe(first.snapshotId);
    // Средства нового Кошелька в Портфеле есть: Снимок снят по нынешнему Списку.
    expect(second.snapshot.holdings.map((holding) => holding.asset.symbol)).toContain("BTC");
    expect(await prisma.snapshot.count()).toBe(2);
  });

  it("переименование Кошелька готовый Снимок несвежим не делает", async () => {
    answers = { ...answersWith("10"), "blockstream.info": ONE_BTC };
    const added = await addAddress({ family: "bitcoin", address: BITCOIN, wallet: "холодный" });
    const first = await snap();
    if (first.outcome !== "stored") throw new Error("Снимок не попал в историю");

    process.env["SNAPSHOT_FRESHNESS_MS"] = String(DAY);
    await renameWallet((added.body as { id: string }).id, { wallet: "основной" });

    // Сеть отвечает ошибкой на всё: пересъёмка уронила бы набор. Ярлык
    // подставляется при чтении, и заново обходить дюжину узлов ради него
    // значило бы снимать Снимок на каждое переименование.
    answers = { "": new Error("сеть трогать не должны были") };
    const second = await snap();
    expect(second.outcome).toBe("reused");
    if (second.outcome !== "reused") return;
    expect(second.snapshotId).toBe(first.snapshotId);
  });

  it("GET /snapshots/latest отдаёт последний Снимок и Дифф с Базой", async () => {
    const older = await snap();
    if (older.outcome !== "stored") throw new Error("Снимок не попал в историю");
    // Первый Снимок уезжает за горизонт: иначе он моложе суток и Базой не станет.
    await backdate(older.snapshotId, 2 * DAY);

    answers = answersWith("15");
    const newer = await snap();
    if (newer.outcome !== "stored") throw new Error("Снимок не попал в историю");

    const response = await latest();
    expect(response.status).toBe(200);
    const body = response.body as LatestResponse;
    expect(body.outcome).toBe("snapshot");
    if (body.outcome !== "snapshot") return;

    expect(body.snapshotId).toBe(newer.snapshotId);
    expect(body.baselineId).toBe(older.snapshotId);
    expect(body.diff.kind).toBe("diff");
    if (body.diff.kind !== "diff") return;
    // Монеты стало на пять больше по той же цене: это количество, не рынок.
    expect(body.diff.total.changeUsd).toBeCloseTo(5, 6);
    expect(body.diff.total.byQuantityUsd).toBeCloseTo(5, 6);
    expect(body.diff.total.byPriceUsd).toBeCloseTo(0, 6);
    expect(body.diff.assets[0]?.amount.change).toBe("5");
  });

  it("GET /snapshots/latest на пустой истории отвечает «пусто», а не нулём денег", async () => {
    const response = await latest();
    expect(response.status).toBe(200);
    expect((response.body as LatestResponse).outcome).toBe("empty");
  });

  it("GET /snapshots/:id/diff считает Дифф с указанной Базой", async () => {
    const older = await snap();
    if (older.outcome !== "stored") throw new Error("Снимок не попал в историю");

    // Цена выросла вдвое при том же количестве: движение рынка, не покупка.
    answers = answersWith("10", 2);
    const newer = await snap();
    if (newer.outcome !== "stored") throw new Error("Снимок не попал в историю");

    const response = await diffOf(newer.snapshotId, `?baseline=${older.snapshotId}`);
    expect(response.status).toBe(200);
    const body = response.body as { diff: { kind: string } } & Record<string, unknown>;
    expect(body.baselineId).toBe(older.snapshotId);

    const diff = body.diff as { kind: "diff"; total: Record<string, number> };
    expect(diff.total.byPriceUsd).toBeCloseTo(10, 6);
    expect(diff.total.byQuantityUsd).toBeCloseTo(0, 6);
  });

  it("горизонт Базы задаётся запросом", async () => {
    const older = await snap();
    if (older.outcome !== "stored") throw new Error("Снимок не попал в историю");
    // Час назад: суточному горизонту не подходит, часовому — подходит.
    await backdate(older.snapshotId, 90 * 60 * 1000);

    answers = answersWith("15");
    const newer = await snap();
    if (newer.outcome !== "stored") throw new Error("Снимок не попал в историю");

    const bySutki = (await diffOf(newer.snapshotId)).body as { diff: { kind: string } };
    expect(bySutki.diff.kind).toBe("no-baseline");

    const byHour = (await diffOf(newer.snapshotId, "?horizonMs=3600000")).body as {
      diff: { kind: string };
      baselineId?: string;
    };
    expect(byHour.diff.kind).toBe("diff");
    expect(byHour.baselineId).toBe(older.snapshotId);
  });

  it("при нулевом горизонте Базой становится предыдущий Снимок, а не сам Снимок", async () => {
    const older = await snap();
    if (older.outcome !== "stored") throw new Error("Снимок не попал в историю");

    answers = answersWith("15");
    const newer = await snap();
    if (newer.outcome !== "stored") throw new Error("Снимок не попал в историю");

    const body = (await diffOf(newer.snapshotId, "?horizonMs=0")).body as {
      diff: { kind: string; total?: Record<string, number> };
      baselineId?: string;
    };

    // Сам с собой Снимок дал бы ровные нули — «ничего не изменилось» вместо
    // настоящей разницы.
    expect(body.baselineId).toBe(older.snapshotId);
    expect(body.diff.total?.changeUsd).toBeCloseTo(5, 6);
  });

  it("первому Снимку в истории сравнивать не с чем даже при нулевом горизонте", async () => {
    const only = await snap();
    if (only.outcome !== "stored") throw new Error("Снимок не попал в историю");

    const body = (await diffOf(only.snapshotId, "?horizonMs=0")).body as { diff: { kind: string } };
    expect(body.diff.kind).toBe("no-baseline");
  });

  it("Снимок не может быть Базой самому себе", async () => {
    const only = await snap();
    if (only.outcome !== "stored") throw new Error("Снимок не попал в историю");

    // Полный Дифф из нулей означал бы «ничего не изменилось» вместо
    // «сравнить не с чем».
    const response = await diffOf(only.snapshotId, `?baseline=${only.snapshotId}`);
    expect(response.status).toBe(400);
  });

  it("Активы, оценённые площадкой, переживают запись и чтение", async () => {
    // Монета вне справочника оценивается котировкой биржи (ADR-0012), и список
    // таких Активов обязан доехать до фронта — иначе сумма держится на слове
    // площадки молча. Кто дал цену, хранится колонкой `origin`.
    answers = {
      "/v5/user/query-api": READ_ONLY_KEY,
      "/v5/account/wallet-balance": NO_POSITIONS,
      // SERAPH в справочнике Активов нет: цену ему даёт только биржа.
      "/v5/asset/asset-overview": overview([{ coin: "SERAPH", equity: "10" }]),
      "/v5/market/tickers": ok({ list: [{ symbol: "SERAPHUSDT", lastPrice: "2" }] }),
      "api.coingecko.com": {},
    };
    const fresh = await snap();
    if (fresh.outcome !== "stored") throw new Error("Снимок не попал в историю");
    // Проверять пустой список против пустого смысла бы не имело.
    expect(fresh.snapshot.venuePricedAssets).toEqual(["SERAPH"]);

    // Свежесобранный и восстановленный из базы обязаны говорить одно и то же.
    const back = (await latest()).body as LatestResponse;
    expect(back.outcome).toBe("snapshot");
    if (back.outcome !== "snapshot") return;
    expect(back.snapshot.venuePricedAssets).toEqual(["SERAPH"]);
  });

  it("пустая переменная срока не отменяет съёмку молча", async () => {
    // `SNAPSHOT_DEADLINE_MS=` в .env даёт не «нет значения», а пустую строку,
    // и Number("") равен нулю: нулевой дедлайн отменял бы каждый запрос
    // на следующем такте, а причина этого ниоткуда не видна.
    process.env["SNAPSHOT_DEADLINE_MS"] = "";
    try {
      const result = await snap();
      expect(result.outcome).toBe("stored");
    } finally {
      delete process.env["SNAPSHOT_DEADLINE_MS"];
    }
  });

  it("две одновременные съёмки дают одну Попытку, а не две", async () => {
    const [first, second] = await Promise.all([snap(), snap()]);

    // Обе видят одинаково несвежую историю; вторая присоединяется к первой,
    // а не уходит вторым обходом дюжины узлов.
    expect(first.outcome).toBe("stored");
    expect(second.outcome).toBe("stored");
    if (first.outcome !== "stored" || second.outcome !== "stored") return;
    expect(second.attemptId).toBe(first.attemptId);
    expect(await prisma.snapshot.count()).toBe(1);
  });

  it("непонятый горизонт отвергается, а не подменяется умолчанием", async () => {
    const response = await take("?horizonMs=неделя");
    expect(response.status).toBe(400);
  });

  it("чужой и несуществующий Снимок отвечают одинаково", async () => {
    const response = await diffOf("00000000-0000-4000-8000-000000000000");
    expect(response.status).toBe(404);
  });

  it("брак не притворяется успехом: причина названа, в историю Снимок не попал", async () => {
    answers = {
      "/v5/user/query-api": READ_ONLY_KEY,
      "/v5/account/wallet-balance": NO_POSITIONS,
      "/v5/asset/asset-overview": new Error("Bybit не ответил"),
      "api.coingecko.com": {},
    };

    const result = await snap();
    expect(result.outcome).toBe("incomplete");
    if (result.outcome !== "incomplete") return;

    expect(result.failures).toEqual([
      { kind: "source", subject: "bybit", reason: expect.stringContaining("Bybit не ответил") },
    ]);
    // Снимок отдан, хоть и неполный: свежий неполный честнее вчерашней суммы.
    expect(result.snapshot.unavailableSources).toHaveLength(1);
    expect(await prisma.snapshot.count()).toBe(0);
  });

  it("журнал сборок объясняет дыру в истории", async () => {
    await snap();
    answers = {
      "/v5/user/query-api": READ_ONLY_KEY,
      "/v5/account/wallet-balance": NO_POSITIONS,
      "/v5/asset/asset-overview": new Error("Bybit не ответил"),
      "api.coingecko.com": {},
    };
    await snap();

    const response = await attempts();
    expect(response.status).toBe(200);
    const list = (response.body as { attempts: AttemptRecord[] }).attempts;

    expect(list).toHaveLength(2);
    // От свежих к старым: последняя сборка — неудачная.
    expect(list[0]?.outcome).toBe("failed");
    expect(list[0]?.snapshotId).toBeUndefined();
    expect(list[0]?.failures).toEqual([
      { kind: "source", subject: "bybit", reason: expect.stringContaining("Bybit не ответил") },
    ]);
    expect(list[1]?.outcome).toBe("snapshot");
    expect(list[1]?.snapshotId).toEqual(expect.any(String));
    expect(list[1]?.failures).toEqual([]);
  });

  it("без токена не отдаётся ничего", async () => {
    expect((await request(app.getHttpServer()).get("/snapshots/latest")).status).toBe(401);
    expect((await request(app.getHttpServer()).post("/snapshots")).status).toBe(401);
    expect((await request(app.getHttpServer()).get("/attempts")).status).toBe(401);
  });
});
