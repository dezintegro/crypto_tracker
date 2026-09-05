import { describe, expect, it } from "vitest";
import { foldTail } from "./fold";

const row = (valueUsd: number, share: number) => ({ valueUsd, share });

describe("foldTail", () => {
  it("первые строки идут поимённо, хвост складывается", () => {
    const rows = [row(50, 0.5), row(30, 0.3), row(15, 0.15), row(5, 0.05)];
    const folded = foldTail(rows, 2);
    expect(folded.top).toEqual([row(50, 0.5), row(30, 0.3)]);
    expect(folded.others.rows).toEqual([row(15, 0.15), row(5, 0.05)]);
    expect(folded.others.valueUsd).toBe(20);
    expect(folded.others.share).toBeCloseTo(0.2);
  });

  it("короткий разрез хвоста не имеет", () => {
    const folded = foldTail([row(10, 1)], 5);
    expect(folded.top).toHaveLength(1);
    expect(folded.others.rows).toEqual([]);
    expect(folded.others.valueUsd).toBe(0);
    expect(folded.others.share).toBe(0);
  });
});
