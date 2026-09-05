/**
 * Раскладка тримапа: прямоугольник делится на плитки, площадь каждой
 * пропорциональна её значению. Алгоритм squarify (Bruls, Huizing, van Wijk):
 * плитки укладываются рядами так, чтобы каждая была как можно ближе
 * к квадрату — вытянутая полоска нечитаема и не сравнима с соседями на глаз.
 *
 * Чистая функция над числами: ни про Активы, ни про Источники она не знает,
 * и от React не зависит.
 */

export type Rect = { x: number; y: number; w: number; h: number };

export type Tile<T> = { item: T; rect: Rect };

/**
 * Раскладывает `items` в `rect`. Элементы с нулевым или отрицательным
 * значением плиток не получают: у них нет площади. Порядок плиток — по
 * убыванию значения, как того требует алгоритм; вызывающий может сортировать
 * заранее, но не обязан.
 */
export function squarify<T>(items: T[], valueOf: (item: T) => number, rect: Rect): Tile<T>[] {
  const positive = items
    .map((item) => ({ item, value: valueOf(item) }))
    .filter((entry) => entry.value > 0)
    .sort((a, b) => b.value - a.value);

  const total = positive.reduce((sum, entry) => sum + entry.value, 0);
  if (total === 0 || rect.w <= 0 || rect.h <= 0) {
    return [];
  }

  const scale = (rect.w * rect.h) / total;
  const areas = positive.map((entry) => ({ item: entry.item, area: entry.value * scale }));

  const tiles: Tile<T>[] = [];
  let free: Rect = { ...rect };
  let row: { item: T; area: number }[] = [];

  for (const entry of areas) {
    const side = Math.min(free.w, free.h);
    if (row.length === 0 || worst([...row, entry], side) <= worst(row, side)) {
      row.push(entry);
    } else {
      free = placeRow(row, free, tiles);
      row = [entry];
    }
  }
  if (row.length > 0) {
    placeRow(row, free, tiles);
  }

  return tiles;
}

/** Худшее соотношение сторон в ряду, уложенном вдоль стороны длиной `side`. */
function worst(row: { area: number }[], side: number): number {
  const sum = row.reduce((total, entry) => total + entry.area, 0);
  const sideSquared = side * side;
  const sumSquared = sum * sum;
  let result = 0;
  for (const entry of row) {
    const ratio = Math.max((sideSquared * entry.area) / sumSquared, sumSquared / (sideSquared * entry.area));
    result = Math.max(result, ratio);
  }
  return result;
}

/**
 * Укладывает ряд вдоль короткой стороны свободного прямоугольника и
 * возвращает то, что от него осталось.
 */
function placeRow<T>(row: { item: T; area: number }[], free: Rect, tiles: Tile<T>[]): Rect {
  const sum = row.reduce((total, entry) => total + entry.area, 0);

  if (free.w >= free.h) {
    // Ряд стоит столбиком у левого края.
    const width = sum / free.h;
    let y = free.y;
    for (const entry of row) {
      const height = entry.area / width;
      tiles.push({ item: entry.item, rect: { x: free.x, y, w: width, h: height } });
      y += height;
    }
    return { x: free.x + width, y: free.y, w: free.w - width, h: free.h };
  }

  // Ряд лежит полосой у верхнего края.
  const height = sum / free.w;
  let x = free.x;
  for (const entry of row) {
    const width = entry.area / height;
    tiles.push({ item: entry.item, rect: { x, y: free.y, w: width, h: height } });
    x += width;
  }
  return { x: free.x, y: free.y + height, w: free.w, h: free.h - height };
}
