import type { INestApplication } from "@nestjs/common";
import request from "supertest";
import { startTestApp } from "../testing/app";

describe("проверка здоровья", () => {
  let app: INestApplication;

  beforeAll(async () => {
    app = await startTestApp();
  });

  afterAll(async () => {
    await app.close();
  });

  it("отвечает без токена: у docker его нет", async () => {
    const response = await request(app.getHttpServer()).get("/health");
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ status: "ok" });
  });
});
