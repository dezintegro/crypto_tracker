import { BadRequestException, Controller, Get, Query } from "@nestjs/common";
import { CurrentUserId } from "../auth/current-user.decorator";
import { PrismaService } from "../prisma/prisma.service";

/** Сколько Попыток отдавать без просьбы и сколько максимум. */
const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 500;

/** Запись журнала: чем кончилась сборка и, если не вышла, почему. */
export type AttemptRecord = {
  id: string;
  startedAt: string;
  finishedAt?: string;
  /** «snapshot» — вышел Снимок, «failed» — не вышел, отсутствует — идёт до сих пор. */
  outcome?: string;
  reason?: string;
  /** Идентификатор Снимка удачной Попытки: от журнала можно перейти к состоянию. */
  snapshotId?: string;
  failures: { kind: string; subject: string; reason: string }[];
};

/**
 * Журнал сборок. Отвечает на вопрос «почему в истории дыра»: неудачная
 * Попытка Снимка не порождает и прочитанных количеств не хранит (ADR-0011),
 * поэтому без журнала пропуск был бы необъясним.
 *
 * Причины перечислены поимённо, а не одной строкой: «не ответил Источник» —
 * это не диагноз, а «TronGrid ответил 429» — диагноз.
 */
@Controller("attempts")
export class AttemptsController {
  constructor(private readonly prisma: PrismaService) {}

  @Get()
  async list(
    @CurrentUserId() userId: string,
    @Query("limit") limit?: string,
  ): Promise<{ attempts: AttemptRecord[] }> {
    const rows = await this.prisma.attempt.findMany({
      where: { userId },
      orderBy: { startedAt: "desc" },
      take: parseLimit(limit),
      include: { failures: true, snapshot: { select: { id: true } } },
    });

    return {
      attempts: rows.map((row) => ({
        id: row.id,
        startedAt: row.startedAt.toISOString(),
        ...(row.finishedAt === null ? {} : { finishedAt: row.finishedAt.toISOString() }),
        ...(row.outcome === null ? {} : { outcome: row.outcome }),
        ...(row.reason === null ? {} : { reason: row.reason }),
        ...(row.snapshot === null ? {} : { snapshotId: row.snapshot.id }),
        failures: row.failures.map((failure) => ({
          kind: failure.kind,
          subject: failure.subject,
          reason: failure.reason,
        })),
      })),
    };
  }
}

/**
 * Сколько записей отдать. Мусор отвергается, а не подменяется умолчанием:
 * журнал читают, когда что-то пошло не так, и молчаливо укороченный ответ
 * в этот момент — худшее, что может случиться.
 */
function parseLimit(raw: string | undefined): number {
  if (raw === undefined || raw.trim() === "") return DEFAULT_LIMIT;
  const limit = Number(raw);
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) {
    throw new BadRequestException(`limit должен быть целым от 1 до ${MAX_LIMIT}: ${raw}`);
  }
  return limit;
}
