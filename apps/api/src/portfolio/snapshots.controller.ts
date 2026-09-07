import { BadRequestException, Controller, Get, Param, Post, Query } from "@nestjs/common";
import {
  toWireDiff,
  toWireSnapshot,
  type WireDiff,
  type WireSnapshot,
} from "@crypto-tracker/domain/snapshotWire";
import { CurrentUserId } from "../auth/current-user.decorator";
import { HistoryService, type SnapshotWithDiff } from "./history.service";
import { SnapshotService, type AttemptFailure } from "./snapshot.service";

/**
 * Съёмка и чтение разделены намеренно. `GET` отдаёт готовое мгновенно
 * и лимитов узлов и CoinGecko не расходует; `POST` идёт в сеть. Дашборд
 * открывается одним `POST`, потому что смотреть на вчерашние деньги владелец
 * не хочет, — но кто угодно другой может читать историю сколько угодно,
 * ничего при этом не тратя.
 */
@Controller("snapshots")
export class SnapshotsController {
  constructor(
    private readonly snapshots: SnapshotService,
    private readonly history: HistoryService,
  ) {}

  /**
   * Снять Снимок. Синхронно и с жёстким дедлайном: владелец ждёт ответа
   * на открытие страницы, а не идентификатор задачи, за которым надо ходить.
   */
  @Post()
  async take(
    @CurrentUserId() userId: string,
    @Query("horizonMs") horizon?: string,
  ): Promise<TakeResponse> {
    const horizonMs = parseHorizon(horizon);
    const outcome = await this.snapshots.takeIfStale(userId);

    // Порог свежести: Снимок минутной давности и есть текущее состояние,
    // и обход дюжины узлов ради него ничего бы не уточнил.
    if (outcome.kind === "reused") {
      const latest = await this.history.latest(userId, horizonMs);
      // Свежий Снимок только что был в базе, а теперь его нет: единственный
      // способ — чужое удаление между двумя запросами. Молчать об этом нельзя.
      if (latest === undefined) throw new BadRequestException("Снимок исчез между запросами");
      return { outcome: "reused", ...wireHistory(latest) };
    }

    const { attempt } = outcome;

    // Брак не притворяется успехом: Снимок отдаётся (свежий неполный честнее
    // вчерашней суммы, выданной за текущую), но исход назван, а причины
    // перечислены поимённо. В историю он не попал, поэтому и Диффа у него
    // нет — сравнивать неполный Снимок с полным значило бы показать
    // не ответивший Источник убылью.
    if (!attempt.stored) {
      return {
        outcome: "incomplete",
        attemptId: attempt.attemptId,
        snapshot: toWireSnapshot(attempt.snapshot),
        failures: attempt.failures,
      };
    }

    const stored = await this.history.diffOf(userId, attempt.snapshotId, undefined, horizonMs);
    return { outcome: "stored", attemptId: attempt.attemptId, ...wireHistory(stored) };
  }

  /**
   * Последний Снимок с Диффом от Базы по умолчанию — открытие дашборда
   * остаётся одним запросом.
   */
  @Get("latest")
  async latest(
    @CurrentUserId() userId: string,
    @Query("horizonMs") horizon?: string,
  ): Promise<LatestResponse> {
    const latest = await this.history.latest(userId, parseHorizon(horizon));
    // Пустая история — не ошибка: сервер только что подняли. Отдельный исход,
    // а не пустой Снимок с нулевой суммой, который выглядел бы как ноль денег.
    return latest === undefined ? { outcome: "empty" } : { outcome: "snapshot", ...wireHistory(latest) };
  }

  /** Дифф произвольного Снимка: `baseline` задаёт Базу явно, `horizonMs` — сроком. */
  @Get(":id/diff")
  async diff(
    @CurrentUserId() userId: string,
    @Param("id") id: string,
    @Query("baseline") baseline?: string,
    @Query("horizonMs") horizon?: string,
  ): Promise<HistoryResponse> {
    const result = await this.history.diffOf(userId, id, emptyToUndefined(baseline), parseHorizon(horizon));
    return wireHistory(result);
  }
}

/** Снимок и его Дифф по проводам. Одно без другого не отдаётся: см. ADR-0012. */
export type HistoryResponse = {
  snapshotId: string;
  snapshot: WireSnapshot;
  diff: WireDiff;
  baselineId?: string;
};

/**
 * Исход `POST /snapshots`. Разбор случая обязателен: три события,
 * и клиент, показавший их одинаково, соврал бы владельцу либо о свежести,
 * либо о Полноте.
 */
export type TakeResponse =
  | ({ outcome: "stored"; attemptId: string } & HistoryResponse)
  | ({ outcome: "reused" } & HistoryResponse)
  | {
      outcome: "incomplete";
      attemptId: string;
      snapshot: WireSnapshot;
      failures: AttemptFailure[];
    };

export type LatestResponse = { outcome: "empty" } | ({ outcome: "snapshot" } & HistoryResponse);

function wireHistory(result: SnapshotWithDiff): HistoryResponse {
  return {
    snapshotId: result.snapshotId,
    snapshot: toWireSnapshot(result.snapshot),
    diff: toWireDiff(result.diff),
    ...(result.baselineId === undefined ? {} : { baselineId: result.baselineId }),
  };
}

/**
 * Горизонт Базы из строки запроса. Мусор отвергается, а не подменяется
 * умолчанием: «сутки» вместо непонятого «неделя» — это ответ не на тот
 * вопрос, и увидеть его молча хуже, чем получить отказ.
 */
function parseHorizon(raw: string | undefined): number | undefined {
  if (raw === undefined || raw.trim() === "") return undefined;
  const horizonMs = Number(raw);
  if (!Number.isFinite(horizonMs) || horizonMs < 0) {
    throw new BadRequestException(`horizonMs должен быть неотрицательным числом миллисекунд: ${raw}`);
  }
  return horizonMs;
}

function emptyToUndefined(raw: string | undefined): string | undefined {
  return raw === undefined || raw.trim() === "" ? undefined : raw;
}
