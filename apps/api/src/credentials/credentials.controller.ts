import { BadRequestException, Body, Controller, Get, Put } from "@nestjs/common";
import { CurrentUserId } from "../auth/current-user.decorator";
import { CredentialsService, type CredentialsDescription } from "./credentials.service";

/**
 * Учётные данные Bybit. Секрет входит только через PUT и наружу не выходит
 * ни здесь, ни где-либо: GET отдаёт лишь факт наличия ключа и его права.
 */
@Controller("credentials/bybit")
export class CredentialsController {
  constructor(private readonly credentials: CredentialsService) {}

  @Put()
  async save(
    @CurrentUserId() userId: string,
    @Body() body: unknown,
  ): Promise<{ ok: true }> {
    const input = parseBody(body);
    await this.credentials.save(userId, input);
    return { ok: true };
  }

  @Get()
  describe(@CurrentUserId() userId: string): Promise<CredentialsDescription> {
    return this.credentials.describe(userId);
  }
}

/** Тело проверяется руками: class-validator в зависимости не тащим. */
function parseBody(body: unknown): { key: string; secret: string } {
  if (typeof body !== "object" || body === null) {
    throw new BadRequestException("Ожидается тело с полями key и secret");
  }
  const record = body as { key?: unknown; secret?: unknown };
  if (typeof record.key !== "string" || record.key === "") {
    throw new BadRequestException("Поле key обязательно");
  }
  if (typeof record.secret !== "string" || record.secret === "") {
    throw new BadRequestException("Поле secret обязательно");
  }
  return { key: record.key, secret: record.secret };
}
