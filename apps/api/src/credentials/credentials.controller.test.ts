import "reflect-metadata";
import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import request from "supertest";
import type { Transport } from "@crypto-tracker/domain/types";
import { PrismaModule } from "../prisma/prisma.module";
import { PrismaService } from "../prisma/prisma.service";
import { UsersModule } from "../users/users.module";
import { UsersService } from "../users/users.service";
import { AuthModule } from "../auth/auth.module";
import { NETWORK_TRANSPORT } from "../http/network.transport";
import { CredentialsModule } from "./credentials.module";

/**
 * Эндпоинты проверяются на настоящем DI-графе, но без AppModule: модуль
 * учётных данных подключается сам по себе. Транспорт подменяется провайдером,
 * чтобы PUT не ходил в сеть.
 */
function token(): string {
  const t = process.env.API_TOKEN;
  if (t === undefined) throw new Error("Тестовое окружение не задало API_TOKEN");
  return t;
}

const READ_ONLY: Transport = async () => ({
  retCode: 0,
  retMsg: "OK",
  result: { readOnly: 1, permissions: { Wallet: ["AccountTransfer"] } },
});

describe("эндпоинты учётных данных Bybit", () => {
  let app: INestApplication;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [PrismaModule, UsersModule, AuthModule, CredentialsModule],
    })
      .overrideProvider(NETWORK_TRANSPORT)
      .useValue(READ_ONLY)
      .compile();
    app = moduleRef.createNestApplication();
    await app.init();

    const prisma = app.get(PrismaService);
    await prisma.apiCredential.deleteMany();
    await prisma.user.deleteMany();
    await app.get(UsersService).ensureOwner();
  });

  afterAll(async () => {
    await app.close();
  });

  const auth = (): string => `Bearer ${token()}`;

  it("без токена не пускает", async () => {
    const response = await request(app.getHttpServer())
      .put("/credentials/bybit")
      .send({ key: "k", secret: "s" });
    expect(response.status).toBe(401);
  });

  it("PUT сохраняет ключ и не возвращает секрет", async () => {
    const response = await request(app.getHttpServer())
      .put("/credentials/bybit")
      .set("Authorization", auth())
      .send({ key: "открытый-ключ", secret: "секрет-который-нельзя-выдавать" });
    expect(response.status).toBe(200);
    expect(JSON.stringify(response.body)).not.toContain("секрет-который-нельзя-выдавать");
  });

  it("GET отдаёт наличие и права, но никогда секрет", async () => {
    const response = await request(app.getHttpServer())
      .get("/credentials/bybit")
      .set("Authorization", auth());
    expect(response.status).toBe(200);
    expect(response.body.present).toBe(true);
    expect(JSON.stringify(response.body)).not.toContain("секрет-который-нельзя-выдавать");
    expect(JSON.stringify(response.body)).not.toContain("secretCipher");
  });

  it("PUT без обязательных полей отвергается", async () => {
    const response = await request(app.getHttpServer())
      .put("/credentials/bybit")
      .set("Authorization", auth())
      .send({ key: "только-ключ" });
    expect(response.status).toBe(400);
  });
});
