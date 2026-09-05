/**
 * Верхушка разреза и её хвост. Виджет показывает первые несколько строк
 * поимённо, а всё остальное — одной строкой «Остальные» с раскрытием:
 * пятнадцать сегментов в донате неразличимы, а пятнадцать строк не влезают
 * в карточку.
 *
 * Хвост не выбрасывается: его стоимость и доля показываются, иначе сумма
 * виджета разошлась бы с суммой Портфеля.
 */
export type Folded<Row> = {
  top: Row[];
  others: {
    rows: Row[];
    valueUsd: number;
    /** Доля от общей стоимости Портфеля — сумма долей хвоста. */
    share: number;
  };
};

/** Сколько строк показывается поимённо. */
export const TOP_ROWS = 5;

export function foldTail<Row extends { valueUsd: number; share: number }>(
  rows: Row[],
  top = TOP_ROWS,
): Folded<Row> {
  const tail = rows.slice(top);
  return {
    top: rows.slice(0, top),
    others: {
      rows: tail,
      valueUsd: tail.reduce((sum, row) => sum + row.valueUsd, 0),
      share: tail.reduce((sum, row) => sum + row.share, 0),
    },
  };
}
