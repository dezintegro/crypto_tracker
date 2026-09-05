import "reflect-metadata";
import { Test } from "@nestjs/testing";
import type { INestApplication } from "@nestjs/common";
import { AppModule } from "../app.module";
import { PrismaService } from "../prisma/prisma.service";

/** Токен, которым тесты представляются серверу. Задаётся общей настройкой. */
export const testToken = (): string => {
  const token = process.env.API_TOKEN;
  if (token === undefined) throw new Error("Тестовое окружение не задало API_TOKEN");
  return token;
};

export async function startTestApp(): Promise<INestApplication> {
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
  const app = moduleRef.createNestApplication();
  await app.init();
  return app;
}

/**
 * Чистая база перед каждым набором. Каскады описаны схемой, поэтому хватает
 * удаления пользователей — но полагаться на это молча нельзя, и таблицы
 * перечислены явно.
 */
export async function resetDatabase(app: INestApplication): Promise<void> {
  const prisma = app.get(PrismaService);
  await prisma.attempt.deleteMany();
  await prisma.apiCredential.deleteMany();
  await prisma.watchedAddress.deleteMany();
  await prisma.enabledPerpDex.deleteMany();
  await prisma.user.deleteMany();
}
