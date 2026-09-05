import type { INestApplication } from "@nestjs/common";
import request from "supertest";
import { resetDatabase, startTestApp, testToken } from "../testing/app";
import { UsersService } from "../users/users.service";

describe("доступ по токену", () => {
  let app: INestApplication;
  let ownerId: string;

  beforeAll(async () => {
    app = await startTestApp();
    await resetDatabase(app);
    ownerId = (await app.get(UsersService).ensureOwner()).id;
  });

  afterAll(async () => {
    await app.close();
  });

  it("без токена не пускает", async () => {
    const response = await request(app.getHttpServer()).get("/me");
    expect(response.status).toBe(401);
  });

  it("с чужим токеном не пускает", async () => {
    const response = await request(app.getHttpServer())
      .get("/me")
      .set("Authorization", "Bearer wrong-token");
    expect(response.status).toBe(401);
  });

  it("с токеном той же длины, но другим, не пускает", async () => {
    const wrong = "z".repeat(Buffer.from(testToken()).length);
    const response = await request(app.getHttpServer())
      .get("/me")
      .set("Authorization", `Bearer ${wrong}`);
    expect(response.status).toBe(401);
  });

  it("отказ не называет причину: она полезна только подбирающему", async () => {
    const empty = await request(app.getHttpServer()).get("/me");
    const wrong = await request(app.getHttpServer())
      .get("/me")
      .set("Authorization", "Bearer someone-else");
    expect(empty.body).toEqual(wrong.body);
  });

  it("с верным токеном отдаёт владельца", async () => {
    const response = await request(app.getHttpServer())
      .get("/me")
      .set("Authorization", `Bearer ${testToken()}`);
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ userId: ownerId });
  });
});
