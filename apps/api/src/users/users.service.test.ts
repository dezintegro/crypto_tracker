import type { INestApplication } from "@nestjs/common";
import { resetDatabase, startTestApp } from "../testing/app";
import { PrismaService } from "../prisma/prisma.service";
import { UsersService } from "./users.service";

describe("владелец", () => {
  let app: INestApplication;
  let users: UsersService;
  let prisma: PrismaService;

  beforeAll(async () => {
    app = await startTestApp();
    users = app.get(UsersService);
    prisma = app.get(PrismaService);
  });

  beforeEach(async () => {
    await resetDatabase(app);
  });

  afterAll(async () => {
    await app.close();
  });

  it("заводится сидом", async () => {
    const owner = await users.ensureOwner();
    expect(await users.ownerId()).toBe(owner.id);
  });

  it("повторный сид не заводит второго", async () => {
    const first = await users.ensureOwner();
    const second = await users.ensureOwner();
    expect(second.id).toBe(first.id);
    expect(await prisma.user.count()).toBe(1);
  });

  it("без сида ownerId говорит причину, а не отдаёт пустоту", async () => {
    await expect(users.ownerId()).rejects.toThrow(/сид/i);
  });

  it("удаление владельца уносит его учётные данные", async () => {
    const owner = await users.ensureOwner();
    await prisma.apiCredential.create({
      data: {
        userId: owner.id,
        exchange: "bybit",
        keyCipher: "шифр",
        secretCipher: "шифр",
      },
    });
    await prisma.user.delete({ where: { id: owner.id } });
    expect(await prisma.apiCredential.count()).toBe(0);
  });

  it("двух ключей одной площадки у владельца быть не может", async () => {
    const owner = await users.ensureOwner();
    const data = {
      userId: owner.id,
      exchange: "bybit",
      keyCipher: "шифр",
      secretCipher: "шифр",
    };
    await prisma.apiCredential.create({ data });
    await expect(prisma.apiCredential.create({ data })).rejects.toThrow();
  });
});
