/**
 * Цвета сегментов. Цвет закреплён за МЕСТОМ в верхушке разреза, а не за
 * Активом: первая строка всегда первого цвета. Так донат и тримап одного
 * разреза читаются одинаково, а палитра из пяти цветов проверена
 * на различимость при цветовой слепоте и на контраст с обоими фонами.
 *
 * Хвост — всегда серый: у «Остальных» нет тождественности, которую стоило
 * бы красить.
 */
export const SERIES_COLORS = 5;

export function seriesColor(rank: number): string {
  return rank < SERIES_COLORS ? `var(--series-${rank + 1})` : "var(--series-other)";
}

/** Два серых тона хвоста в тримапе: соседние плитки должны различаться. */
export function tailColor(rank: number): string {
  return rank % 2 === 0 ? "var(--series-other)" : "var(--series-other-2)";
}
