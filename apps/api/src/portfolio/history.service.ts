import { BadRequestException, Injectable, NotFoundException } from "@nestjs/common";
import {
  baselineBorder,
  chooseBaseline,
  diffSnapshots,
  type SnapshotDiff,
} from "@crypto-tracker/domain/diff";
import type { Snapshot } from "@crypto-tracker/domain/types";
import { SnapshotStoreService } from "./snapshot-store.service";

/** Снимок из истории вместе с его Диффом и Базой, если она нашлась. */
export type SnapshotWithDiff = {
  snapshotId: string;
  snapshot: Snapshot;
  diff: SnapshotDiff;
  baselineId?: string;
};

/**
 * История Портфеля: Снимок плюс Дифф.
 *
 * Дифф — чистая функция домена над двумя Снимками; здесь только выбор Базы
 * и подъём её из хранилища. Правило выбора при этом остаётся в домене:
 * граница горизонта приходит оттуда готовой, и запрос сужает выборку ею,
 * а не собственным условием.
 */
@Injectable()
export class HistoryService {
  constructor(private readonly store: SnapshotStoreService) {}

  /**
   * Последний Снимок владельца с Диффом от Базы по умолчанию. Пустая
   * история — законный ответ, а не ошибка: сервер только что поднялся,
   * и Снимков ещё нет.
   */
  async latest(userId: string, horizonMs?: number): Promise<SnapshotWithDiff | undefined> {
    const pointer = (await this.store.pointers(userId))[0];
    return pointer === undefined
      ? undefined
      : this.assemble(userId, pointer.id, undefined, horizonMs);
  }

  /**
   * Дифф произвольного Снимка. `baselineId` задаёт Базу явно, какой бы она
   * ни была: спрашивают её именно потому, что умолчание не подошло.
   * Без него База выбирается горизонтом — тем же правилом, что и у `latest`.
   */
  async diffOf(
    userId: string,
    snapshotId: string,
    baselineId?: string,
    horizonMs?: number,
  ): Promise<SnapshotWithDiff> {
    return this.assemble(userId, snapshotId, baselineId, horizonMs);
  }

  private async assemble(
    userId: string,
    snapshotId: string,
    explicitBaselineId: string | undefined,
    horizonMs: number | undefined,
  ): Promise<SnapshotWithDiff> {
    const snapshot = await this.store.byId(userId, snapshotId);
    if (snapshot === undefined) {
      // Чужой Снимок и несуществующий отвечают одинаково: разный ответ
      // сказал бы предъявителю токена, что такой Снимок вообще есть.
      throw new NotFoundException("Снимок не найден");
    }

    // Снимок сам себе Базой не бывает: сравнение с собой дало бы полный Дифф
    // из нулей, то есть «ничего не изменилось» вместо «сравнить не с чем», —
    // ровно ту подмену, ради которой заведён отдельный случай `no-baseline`.
    if (explicitBaselineId === snapshotId) {
      throw new BadRequestException("База не может быть тем же Снимком");
    }

    const baselineId =
      explicitBaselineId ?? (await this.chosenBaselineId(userId, snapshotId, snapshot, horizonMs));
    if (baselineId === undefined) {
      return { snapshotId, snapshot, diff: diffSnapshots(snapshot, undefined) };
    }

    const baseline = await this.store.byId(userId, baselineId);
    if (baseline === undefined) {
      throw new NotFoundException("База не найдена");
    }

    return { snapshotId, snapshot, baselineId, diff: diffSnapshots(snapshot, baseline) };
  }

  /**
   * База по умолчанию: самый свежий Снимок не моложе границы горизонта.
   *
   * Кандидатов берётся два, а нужен один: при нулевом горизонте граница
   * совпадает с моментом самого Снимка, и первым кандидатом окажется он сам.
   * Сравнение Снимка с собой дало бы ровные нули — то есть «ничего
   * не изменилось» вместо «сравнить не с чем».
   */
  private async chosenBaselineId(
    userId: string,
    snapshotId: string,
    snapshot: Snapshot,
    horizonMs: number | undefined,
  ): Promise<string | undefined> {
    const options = { at: snapshot.at, ...(horizonMs === undefined ? {} : { horizonMs }) };
    const candidates = (await this.store.pointers(userId, baselineBorder(options), 2)).filter(
      (candidate) => candidate.id !== snapshotId,
    );
    return chooseBaseline(candidates, options)?.id;
  }
}
