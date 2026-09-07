import type { INestApplication } from "@nestjs/common";
import type { Transport } from "@crypto-tracker/domain/types";
import { resetDatabase, startTestApp } from "../testing/app";
import { PrismaService } from "../prisma/prisma.service";
import { UsersService } from "../users/users.service";
import { BybitClient } from "../bybit/bybit.client";
import { CredentialsCrypto } from "./credentials.crypto";
import { CredentialsService } from "./credentials.service";

/** Ключ шифрования теста — свой, не из окружения. */
const KEY = Buffer.alloc(32, 3);

/** Транспорт, отдающий заранее заданный конверт Bybit. */
function envelope(body: unknown): Transport {
  return async () => body;
}

/** Права ключа: read-only и без права вывода — годный ключ. */
const READ_ONLY = envelope({
  retCode: 0,
  retMsg: "OK",
  result: { readOnly: 1, permissions: { Wallet: ["AccountTransfer", "SubMemberTransfer"] } },
});

function serviceWith(prisma: PrismaService, transport: Transport): CredentialsService {
  return new CredentialsService(prisma, new CredentialsCrypto(KEY), new BybitClient(transport));
}

describe("хранение ключа Bybit", () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let userId: string;

  beforeAll(async () => {
    app = await startTestApp();
    prisma = app.get(PrismaService);
  });

  beforeEach(async () => {
    await resetDatabase(app);
    userId = (await app.get(UsersService).ensureOwner()).id;
  });

  afterAll(async () => {
    await app.close();
  });

  it("годный ключ сохраняется, а в базе лежит не открытым текстом", async () => {
    const service = serviceWith(prisma, READ_ONLY);
    await service.save(userId, { key: "МОЙ-КЛЮЧ-BYBIT", secret: "МОЙ-СЕКРЕТ-BYBIT" });

    const row = await prisma.apiCredential.findFirstOrThrow();
    expect(row.keyCipher).not.toContain("МОЙ-КЛЮЧ-BYBIT");
    expect(row.secretCipher).not.toContain("МОЙ-СЕКРЕТ-BYBIT");
    // Круг замыкается: read расшифровывает то, что сохранили.
    expect(await service.read(userId)).toEqual({ key: "МОЙ-КЛЮЧ-BYBIT", secret: "МОЙ-СЕКРЕТ-BYBIT" });
  });

  it("ключ с правом вывода отвергается и в базе не появляется", async () => {
    const withdraw = envelope({
      retCode: 0,
      retMsg: "OK",
      result: { readOnly: 1, permissions: { Wallet: ["AccountTransfer", "Withdraw"] } },
    });
    const service = serviceWith(prisma, withdraw);
    await expect(service.save(userId, { key: "k", secret: "s" })).rejects.toThrow(/вывод/i);
    expect(await prisma.apiCredential.count()).toBe(0);
  });

  it("ключ на запись (readOnly: 0) отвергается и в базе не появляется", async () => {
    const writable = envelope({
      retCode: 0,
      retMsg: "OK",
      result: { readOnly: 0, permissions: { Wallet: [] } },
    });
    const service = serviceWith(prisma, writable);
    await expect(service.save(userId, { key: "k", secret: "s" })).rejects.toThrow(/запис/i);
    expect(await prisma.apiCredential.count()).toBe(0);
  });

  it("ненулевой retCode при проверке доносится с текстом и ключ не сохраняется", async () => {
    const denied = envelope({ retCode: 10003, retMsg: "API key is invalid", result: {} });
    const service = serviceWith(prisma, denied);
    await expect(service.save(userId, { key: "k", secret: "s" })).rejects.toThrow(/API key is invalid/);
    expect(await prisma.apiCredential.count()).toBe(0);
  });

  it("расхождение часов даёт названную ошибку про timestamp, а не «подпись не сошлась»", async () => {
    const skew = envelope({
      retCode: 10002,
      retMsg: "invalid request, please check your server timestamp or recv_window param",
      result: {},
    });
    const service = serviceWith(prisma, skew);
    await expect(service.save(userId, { key: "k", secret: "s" })).rejects.toThrow(/server timestamp/);
  });

  it("повторное сохранение обновляет ключ, а не заводит второй", async () => {
    const service = serviceWith(prisma, READ_ONLY);
    await service.save(userId, { key: "первый", secret: "s1" });
    await service.save(userId, { key: "второй", secret: "s2" });
    expect(await prisma.apiCredential.count()).toBe(1);
    expect((await service.read(userId))?.key).toBe("второй");
  });

  describe("время правки состава", () => {
    /**
     * Отодвигает время правки на минуту назад и говорит, вернула ли его
     * правка обратно. Сравнивать два подряд идущих вызова напрямую нельзя:
     * оба могут уложиться в одну миллисекунду, и верный код выглядел бы
     * сломанным через раз.
     */
    async function moves(change: () => Promise<unknown>): Promise<boolean> {
      const before = new Date(Date.now() - 60_000);
      await prisma.user.update({ where: { id: userId }, data: { sourcesChangedAt: before } });
      await change().catch(() => undefined);
      const after = (await prisma.user.findUniqueOrThrow({ where: { id: userId } }))
        .sourcesChangedAt;
      return after !== null && after.getTime() > before.getTime();
    }

    it("подключённый ключ двигает его: биржа появляется в обходе", async () => {
      // Ключ ДОБАВЛЯЕТ Источник — без него биржи нет в обходе вовсе. Не
      // отметить правку значило бы показывать владельцу целый порог свежести
      // Портфель без только что подключённой биржи.
      const service = serviceWith(prisma, READ_ONLY);
      expect(await moves(() => service.save(userId, { key: "ключ", secret: "секрет" }))).toBe(true);
    });

    it("отвергнутый ключ его не двигает", async () => {
      const withdraw = envelope({
        retCode: 0,
        retMsg: "OK",
        result: { readOnly: 1, permissions: { Wallet: ["Withdraw"] } },
      });
      // Состав не изменился — и Снимок, снятый по нему, остался свежим.
      const service = serviceWith(prisma, withdraw);
      expect(await moves(() => service.save(userId, { key: "k", secret: "s" }))).toBe(false);
    });
  });

  it("describe отдаёт факт наличия и права, но не секрет", async () => {
    const service = serviceWith(prisma, READ_ONLY);
    expect(await service.describe(userId)).toEqual({ present: false });

    await service.save(userId, { key: "ключ", secret: "секрет-наружу-нельзя" });
    const described = await service.describe(userId);
    expect(described.present).toBe(true);
    expect(JSON.stringify(described)).not.toContain("секрет-наружу-нельзя");
    expect(JSON.stringify(described)).not.toContain("ключ");
  });
});
