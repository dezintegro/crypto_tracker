import "reflect-metadata";
import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import request from "supertest";
import { AppModule } from "../app.module";
import { PrismaService } from "../prisma/prisma.service";
import { resetDatabase, testToken } from "../testing/app";
import { UsersService } from "../users/users.service";
import { WatchlistModule } from "./watchlist.module";
import { WatchlistService, type WatchlistItem, type WatchlistView } from "./watchlist.service";

/** Записи, у которых контрольная сумма настоящая: проверка домена её считает. */
const EVM = "0xAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
const EVM_LOWER = EVM.toLowerCase();
const EVM_OTHER = "0x1111111111111111111111111111111111111111";
const TRON = "TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t";
const BITCOIN = "1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa";
const SOLANA = "So11111111111111111111111111111111111111112";

/**
 * Модуль Списка доклеивается явно: в AppModule он попадает отдельной правкой,
 * а Nest один и тот же модуль дважды не заводит — набор останется верным
 * и после неё.
 */
async function startApp(): Promise<INestApplication> {
  const moduleRef = await Test.createTestingModule({
    imports: [AppModule, WatchlistModule],
  }).compile();
  const app = moduleRef.createNestApplication();
  await app.init();
  return app;
}

describe("Список отслеживания", () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let watchlist: WatchlistService;
  let ownerId: string;

  const bearer = (): string => `Bearer ${testToken()}`;
  const add = (body: object): request.Test =>
    request(app.getHttpServer()).post("/watchlist").set("Authorization", bearer()).send(body);
  const importAll = (body: object): request.Test =>
    request(app.getHttpServer())
      .post("/watchlist/import")
      .set("Authorization", bearer())
      .send(body);
  const rename = (id: string, body: object): request.Test =>
    request(app.getHttpServer())
      .patch(`/watchlist/${id}`)
      .set("Authorization", bearer())
      .send(body);
  const drop = (id: string): request.Test =>
    request(app.getHttpServer()).delete(`/watchlist/${id}`).set("Authorization", bearer());
  const read = async (): Promise<WatchlistView> => {
    const response = await request(app.getHttpServer())
      .get("/watchlist")
      .set("Authorization", bearer());
    expect(response.status).toBe(200);
    return response.body as WatchlistView;
  };

  beforeAll(async () => {
    app = await startApp();
    prisma = app.get(PrismaService);
    watchlist = app.get(WatchlistService);
  });

  beforeEach(async () => {
    await resetDatabase(app);
    ownerId = (await app.get(UsersService).ensureOwner()).id;
  });

  afterAll(async () => {
    await app.close();
  });

  it("заводит Адрес и показывает его в Списке", async () => {
    const created = await add({ family: "evm", address: EVM, wallet: "холодный", perp: true });
    expect(created.status).toBe(201);

    const list = await read();
    expect(list.entries).toEqual([
      { id: (created.body as WatchlistItem).id, family: "evm", address: EVM, wallet: "холодный", perp: true },
    ]);
  });

  it("хранит Адрес таким, каким его вернула проверка, а не таким, каким его вставили", async () => {
    await add({ family: "tron", address: `  ${TRON}  ` });

    const list = await read();
    expect(list.entries[0]?.address).toBe(TRON);
  });

  it("Адрес Tron в форме 0x отвергается с названной причиной", async () => {
    const response = await add({ family: "tron", address: EVM_OTHER });

    expect(response.status).toBe(400);
    // TronGrid такую запись принимает и отвечает пустотой, то есть молчаливым
    // нулём вместо средств: причина обязана назвать именно это.
    expect(response.body.message).toMatch(/TronGrid/);
    expect(response.body.message).toMatch(/base58/);
  });

  it("непонятное тело отвергается с названной причиной, а не молча", async () => {
    const noFamily = await add({ address: EVM });
    expect(noFamily.status).toBe(400);
    expect(noFamily.body.message).toMatch(/семейство/i);

    const noAddress = await add({ family: "evm" });
    expect(noAddress.status).toBe(400);
    expect(noAddress.body.message).toMatch(/Адрес/);
  });

  it("удаление мягкое: из Списка Адрес исчезает, из базы — нет", async () => {
    const created = await add({ family: "evm", address: EVM, wallet: "холодный" });
    const { id } = created.body as WatchlistItem;

    const removed = await drop(id);
    expect(removed.status).toBe(204);
    expect((await read()).entries).toEqual([]);

    const row = await prisma.watchedAddress.findUniqueOrThrow({ where: { id } });
    expect(row.deletedAt).not.toBeNull();
    // Подпись Кошелька переживает удаление: на неё ссылаются прошлые Снимки.
    expect(row.wallet).toBe("холодный");
  });

  it("повторное добавление удалённого Адреса воскрешает прежнюю запись", async () => {
    const created = await add({ family: "evm", address: EVM, wallet: "холодный" });
    const { id } = created.body as WatchlistItem;
    await drop(id);

    const again = await add({ family: "evm", address: EVM, wallet: "торговый" });

    expect(again.status).toBe(201);
    expect((again.body as WatchlistItem).id).toBe(id);
    expect((again.body as WatchlistItem).wallet).toBe("торговый");
    expect(await prisma.watchedAddress.count()).toBe(1);
  });

  it("повторное добавление живого Адреса отвергается", async () => {
    await add({ family: "evm", address: EVM });

    const again = await add({ family: "evm", address: EVM });

    expect(again.status).toBe(409);
    expect(again.body.message).toMatch(/уже в Списке/);
    expect(await prisma.watchedAddress.count()).toBe(1);
  });

  it("тот же Адрес, записанный иначе, вторым не считается", async () => {
    await add({ family: "evm", address: EVM });

    const again = await add({ family: "evm", address: EVM_LOWER });

    expect(again.status).toBe(409);
    // Названо, под какой записью Адрес уже лежит: иначе отказ выглядит ошибкой.
    expect(again.body.message).toMatch(EVM);
    expect(await prisma.watchedAddress.count()).toBe(1);
  });

  it("переименовывает Кошелёк", async () => {
    const created = await add({ family: "evm", address: EVM, wallet: "холодный" });
    const { id } = created.body as WatchlistItem;

    const renamed = await rename(id, { wallet: "торговый" });

    expect(renamed.status).toBe(200);
    expect((renamed.body as WatchlistItem).wallet).toBe("торговый");
    expect((await read()).entries[0]?.wallet).toBe("торговый");
  });

  it("пустой ярлык снимает подпись, а не заводит пустую", async () => {
    const created = await add({ family: "evm", address: EVM, wallet: "холодный" });
    const { id } = created.body as WatchlistItem;

    await rename(id, { wallet: "   " });

    expect((await read()).entries[0]).not.toHaveProperty("wallet");
  });

  it("чужой Адрес не правится и не удаляется: его как будто нет", async () => {
    // Владелец — первая строка таблицы, поэтому чужой заводится заведомо позже.
    const stranger = await prisma.user.create({ data: { createdAt: new Date(Date.now() + 60_000) } });
    const alien = await prisma.watchedAddress.create({
      data: { userId: stranger.id, family: "evm", address: EVM, wallet: "чужой" },
    });

    expect((await rename(alien.id, { wallet: "мой" })).status).toBe(404);
    expect((await drop(alien.id)).status).toBe(404);

    const row = await prisma.watchedAddress.findUniqueOrThrow({ where: { id: alien.id } });
    expect(row.wallet).toBe("чужой");
    expect(row.deletedAt).toBeNull();
  });

  it("несуществующий Адрес даёт тот же отказ, что и чужой", async () => {
    expect((await drop("нет-такой-строки")).status).toBe(404);
  });

  describe("разовый импорт", () => {
    it("применяет весь Список сразу", async () => {
      const response = await importAll({
        entries: [
          { family: "evm", address: EVM, wallet: "холодный", perp: true },
          { family: "tron", address: TRON },
          { family: "bitcoin", address: BITCOIN, wallet: "старый" },
        ],
        perpDexes: { hyperliquid: true, lighter: false },
      });

      expect(response.status).toBe(201);
      const list = response.body as WatchlistView;
      // Порядок не проверяется: у строк одной транзакции общая отметка времени,
      // и обещать по нему что-либо значило бы обещать порядок сортировки базы.
      expect(list.entries.map((entry) => entry.address).sort()).toEqual(
        [EVM, TRON, BITCOIN].sort(),
      );
      expect(list.perpDexes).toEqual({ hyperliquid: true, lighter: false });
      expect((await read()).entries).toHaveLength(3);
    });

    it("при одном негодном Адресе не применяет ничего", async () => {
      await add({ family: "evm", address: EVM, wallet: "холодный" });
      const before = await prisma.watchedAddress.findMany();

      const response = await importAll({
        entries: [
          { family: "solana", address: SOLANA },
          { family: "tron", address: EVM_OTHER },
          { family: "bitcoin", address: BITCOIN },
        ],
        perpDexes: { hyperliquid: true, lighter: true },
      });

      expect(response.status).toBe(400);
      // Виновный Адрес назван: в списке их сотня, и «что-то не так» бесполезно.
      expect(response.body.address).toBe(EVM_OTHER);
      expect(response.body.message).toMatch(/TronGrid/);

      expect(await prisma.watchedAddress.findMany()).toEqual(before);
      expect(await prisma.enabledPerpDex.count()).toBe(0);
    });

    it("отказывается от Списка, в котором один Адрес назван дважды", async () => {
      const response = await importAll({
        entries: [
          { family: "evm", address: EVM },
          { family: "evm", address: EVM_LOWER },
        ],
        perpDexes: {},
      });

      expect(response.status).toBe(400);
      expect(response.body.message).toMatch(/дважды/);
      expect(await prisma.watchedAddress.count()).toBe(0);
    });

    it("мягко удаляет Адреса, которых во входящем Списке нет", async () => {
      const kept = await add({ family: "evm", address: EVM });
      const gone = await add({ family: "tron", address: TRON, wallet: "торговый" });

      await importAll({ entries: [{ family: "evm", address: EVM }], perpDexes: {} });

      const list = await read();
      expect(list.entries.map((entry) => entry.id)).toEqual([(kept.body as WatchlistItem).id]);

      const row = await prisma.watchedAddress.findUniqueOrThrow({
        where: { id: (gone.body as WatchlistItem).id },
      });
      expect(row.deletedAt).not.toBeNull();
      expect(row.wallet).toBe("торговый");
    });

    it("воскрешает прежнюю запись, а не заводит вторую", async () => {
      const created = await add({ family: "evm", address: EVM });
      await drop((created.body as WatchlistItem).id);

      await importAll({
        entries: [{ family: "evm", address: EVM, wallet: "холодный" }],
        perpDexes: {},
      });

      expect(await prisma.watchedAddress.count()).toBe(1);
      expect((await read()).entries[0]?.id).toBe((created.body as WatchlistItem).id);
    });
  });

  describe("время правки состава", () => {
    /** Когда СОСТАВ читаемого менялся в последний раз. Пусто — не менялся вовсе. */
    const changedAt = async (): Promise<Date | null> =>
      (await prisma.user.findUniqueOrThrow({ where: { id: ownerId } })).sourcesChangedAt;

    it("у нетронутого Списка его нет вовсе", async () => {
      // Не «эпоха» и не время заведения владельца: правок не было, и порог
      // свежести решает один.
      expect(await changedAt()).toBeNull();
    });

    /**
     * Отодвигает время правки на минуту назад и говорит, вернула ли его
     * правка обратно. Сравнивать два подряд идущих вызова напрямую нельзя:
     * обе правки могут уложиться в одну миллисекунду, и верный код выглядел
     * бы сломанным через раз.
     */
    async function moves(change: () => Promise<unknown>): Promise<boolean> {
      const before = new Date(Date.now() - 60_000);
      await prisma.user.update({
        where: { id: ownerId },
        data: { sourcesChangedAt: before },
      });
      await change();
      const after = await changedAt();
      return after !== null && after.getTime() > before.getTime();
    }

    it("двигается добавлением, удалением, переключением перп-декса и импортом", async () => {
      const created = await add({ family: "evm", address: EVM });
      const { id } = created.body as WatchlistItem;

      expect(await moves(() => add({ family: "tron", address: TRON }))).toBe(true);
      expect(await moves(() => watchlist.setPerpDex(ownerId, "hyperliquid", true))).toBe(true);
      expect(await moves(() => drop(id))).toBe(true);
      expect(
        await moves(() =>
          importAll({
            entries: [{ family: "bitcoin", address: BITCOIN }],
            perpDexes: { hyperliquid: false, lighter: false },
          }),
        ),
      ).toBe(true);
    });

    it("переименованием Кошелька не двигается", async () => {
      const created = await add({ family: "evm", address: EVM, wallet: "холодный" });
      const { id } = created.body as WatchlistItem;

      // Ярлык подставляется при чтении: состав тот же, и снятый Снимок
      // остался верным — пересъёмка вернула бы ровно те же числа.
      expect(await moves(() => rename(id, { wallet: "торговый" }))).toBe(false);
    });

    it("отвергнутая правка его не двигает", async () => {
      await add({ family: "evm", address: EVM });

      // Список не изменился — и Снимок, снятый по нему, остался свежим.
      expect(await moves(() => add({ family: "evm", address: EVM }).expect(409))).toBe(false);
      expect(await moves(() => drop("нет-такой-строки").expect(404))).toBe(false);
    });
  });

  describe("перп-дексы", () => {
    it("включаются и выключаются", async () => {
      await watchlist.setPerpDex(ownerId, "hyperliquid", true);
      expect((await read()).perpDexes).toEqual({ hyperliquid: true, lighter: false });

      await watchlist.setPerpDex(ownerId, "lighter", true);
      expect((await read()).perpDexes).toEqual({ hyperliquid: true, lighter: true });

      await watchlist.setPerpDex(ownerId, "hyperliquid", false);
      expect((await read()).perpDexes).toEqual({ hyperliquid: false, lighter: true });
    });

    it("повторное включение не заводит вторую строку", async () => {
      await watchlist.setPerpDex(ownerId, "hyperliquid", true);
      await watchlist.setPerpDex(ownerId, "hyperliquid", true);

      expect(await prisma.enabledPerpDex.count()).toBe(1);
    });

    it("пустой Список отслеживания перп-дексов не включает", async () => {
      expect(await watchlist.list(ownerId)).toEqual({
        entries: [],
        perpDexes: { hyperliquid: false, lighter: false },
      });
    });
  });
});
