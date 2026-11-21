import { describe, expect, it } from "vitest";
import { parseTip } from "./tip";

describe("parseTip", () => {
  it("главная строка и тихие", () => {
    expect(parseTip("Стабильные — 1 $|k:USDT, USDC")).toEqual({ main: "Стабильные — 1 $", keys: ["USDT, USDC"] });
  });

  it("только тихая строка", () => {
    expect(parseTip("k:Открыть панель")).toEqual({ main: "", keys: ["Открыть панель"] });
  });
});
