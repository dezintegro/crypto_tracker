import { describe, expect, it } from "vitest";
import { squarify } from "./treemapLayout";
import type { Rect } from "./treemapLayout";

const rect: Rect = { x: 0, y: 0, w: 600, h: 400 };
const area = (r: Rect): number => r.w * r.h;
const inside = (r: Rect, outer: Rect): boolean =>
  r.x >= outer.x - 1e-6 &&
  r.y >= outer.y - 1e-6 &&
  r.x + r.w <= outer.x + outer.w + 1e-6 &&
  r.y + r.h <= outer.y + outer.h + 1e-6;

describe("squarify", () => {
  it("одна плитка занимает весь прямоугольник", () => {
    const tiles = squarify([{ v: 7 }], (t) => t.v, rect);
    expect(tiles).toHaveLength(1);
    const only = tiles[0]!.rect;
    expect(only.x).toBe(0);
    expect(only.y).toBe(0);
    expect(only.w).toBeCloseTo(600, 6);
    expect(only.h).toBeCloseTo(400, 6);
  });

  it("площади пропорциональны значениям и складываются в площадь целого", () => {
    const items = [{ v: 6 }, { v: 6 }, { v: 4 }, { v: 3 }, { v: 2 }, { v: 2 }, { v: 1 }];
    const tiles = squarify(items, (t) => t.v, rect);
    const total = tiles.reduce((sum, tile) => sum + area(tile.rect), 0);
    expect(total).toBeCloseTo(area(rect), 6);
    for (const tile of tiles) {
      expect(area(tile.rect) / area(rect)).toBeCloseTo(tile.item.v / 24, 6);
      expect(inside(tile.rect, rect)).toBe(true);
    }
  });

  it("плитки не пересекаются", () => {
    const items = [5, 4, 3, 2, 2, 1, 1, 1].map((v) => ({ v }));
    const tiles = squarify(items, (t) => t.v, rect);
    for (let i = 0; i < tiles.length; i += 1) {
      for (let j = i + 1; j < tiles.length; j += 1) {
        const a = tiles[i]!.rect;
        const b = tiles[j]!.rect;
        const overlapX = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
        const overlapY = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
        expect(Math.min(overlapX, overlapY)).toBeLessThanOrEqual(1e-6);
      }
    }
  });

  it("нулевые и отрицательные значения плиток не получают", () => {
    const tiles = squarify([{ v: 3 }, { v: 0 }, { v: -1 }], (t) => t.v, rect);
    expect(tiles.map((tile) => tile.item.v)).toEqual([3]);
  });

  it("плитки идут по убыванию значения", () => {
    const tiles = squarify([{ v: 1 }, { v: 9 }, { v: 4 }], (t) => t.v, rect);
    expect(tiles.map((tile) => tile.item.v)).toEqual([9, 4, 1]);
  });

  it("пустой вход и вырожденный прямоугольник дают пустую раскладку", () => {
    expect(squarify([], () => 1, rect)).toEqual([]);
    expect(squarify([{ v: 1 }], (t) => t.v, { x: 0, y: 0, w: 0, h: 100 })).toEqual([]);
  });

  it("предпочитает квадратные плитки вытянутым", () => {
    const items = Array.from({ length: 8 }, () => ({ v: 1 }));
    const tiles = squarify(items, (t) => t.v, { x: 0, y: 0, w: 400, h: 200 });
    for (const tile of tiles) {
      const ratio = Math.max(tile.rect.w / tile.rect.h, tile.rect.h / tile.rect.w);
      expect(ratio).toBeLessThan(2.5);
    }
  });
});
