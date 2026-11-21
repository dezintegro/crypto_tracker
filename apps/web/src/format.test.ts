import { describe, expect, it } from "vitest";
import {
  formatAgo,
  formatQuantity,
  formatShare,
  formatSnapshotMoment,
  formatUsd,
  sumAmounts,
} from "./format";

/** Пробелы локали неразрывные; сравнение идёт по смыслу, а не по их виду. */
const plain = (text: string): string => text.replace(/\s/g, " ");

describe("formatUsd", () => {
  it("меньше цента — мелочь, а не ноль", () => {
    expect(plain(formatUsd(0.004))).toBe("<0,01 $");
  });

  it("цент и больше — как обычно", () => {
    expect(plain(formatUsd(0.01))).toBe("0,01 $");
    expect(plain(formatUsd(1019.72))).toBe("1 019,72 $");
  });

  it("ноль и отрицательные границу не получают", () => {
    expect(plain(formatUsd(0))).toBe("0,00 $");
    expect(plain(formatUsd(-5))).toBe("-5,00 $");
  });
});

describe("formatShare", () => {
  it("меньше десятой процента — мелочь", () => {
    expect(plain(formatShare(0.0004))).toBe("<0,1 %");
  });

  it("десятая процента и больше — как обычно", () => {
    expect(plain(formatShare(0.001))).toBe("0,1 %");
    expect(plain(formatShare(0.593))).toBe("59,3 %");
    expect(plain(formatShare(0))).toBe("0,0 %");
  });
});

describe("formatQuantity", () => {
  it("целое с дробью — не больше двух знаков", () => {
    expect(plain(formatQuantity(1_019_720_000n, 6))).toBe("1 019,72");
    expect(plain(formatQuantity(1_210_000_000n, 6))).toBe("1 210");
    expect(formatQuantity(667_000000000000000000n, 18)).toBe("667");
  });

  it("меньше единицы — две значащие цифры", () => {
    expect(formatQuantity(6116n, 6)).toBe("0,0061");
    expect(formatQuantity(230n, 6)).toBe("0,00023");
    expect(formatQuantity(1000n, 6)).toBe("0,001");
  });

  it("обрезает, а не округляет: показанное не больше настоящего", () => {
    expect(formatQuantity(1_999n, 3)).toBe("1,99");
  });

  it("ноль и Актив без знаков", () => {
    expect(formatQuantity(0n, 6)).toBe("0");
    expect(formatQuantity(5n, 0)).toBe("5");
  });
});

describe("sumAmounts", () => {
  it("приводит к большему числу знаков и складывает", () => {
    expect(
      sumAmounts([
        { amount: 1_000000n, decimals: 6 },
        { amount: 1_00000000n, decimals: 8 },
      ]),
    ).toEqual({ amount: 2_00000000n, decimals: 8 });
  });

  it("пустой список — ноль", () => {
    expect(sumAmounts([])).toEqual({ amount: 0n, decimals: 0 });
  });
});

describe("formatAgo", () => {
  const at = new Date(2026, 8, 5, 23, 47);
  const later = (ms: number): Date => new Date(at.getTime() + ms);

  it("только что, минуты, часы", () => {
    expect(formatAgo(at, later(30_000))).toBe("только что");
    expect(formatAgo(at, later(5 * 60_000))).toBe("5 мин назад");
    expect(formatAgo(at, later(3 * 3_600_000))).toBe("3 ч назад");
  });

  it("старше суток — моментом", () => {
    expect(formatAgo(at, later(2 * 86_400_000))).toBe(formatSnapshotMoment(at));
  });
});

describe("formatSnapshotMoment", () => {
  it("день, месяц и время", () => {
    expect(formatSnapshotMoment(new Date(2026, 8, 5, 23, 47))).toBe("5 сентября в 23:47");
    expect(formatSnapshotMoment(new Date(2026, 8, 5, 9, 5))).toBe("5 сентября в 09:05");
  });
});
