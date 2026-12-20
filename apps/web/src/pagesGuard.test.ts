import { describe, expect, it } from "vitest";
import { FORBIDDEN_PAGES_ENV, pagesBuildProblems } from "./pagesGuard";

describe("предохранитель сборки для Pages", () => {
  it("чистая сборка проходит", () => {
    expect(pagesBuildProblems({ hasLocalConfig: false, env: {} })).toEqual([]);
    expect(
      pagesBuildProblems({
        hasLocalConfig: false,
        env: { VITE_COINGECKO_API_KEY: "  ", VITE_API_URL: "" },
      }),
    ).toEqual([]);
  });

  it("личный config.local.ts не даёт собрать Pages", () => {
    const problems = pagesBuildProblems({ hasLocalConfig: true, env: {} });
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain("config.local.ts");
  });

  it.each(FORBIDDEN_PAGES_ENV)("заданная %s не даёт собрать Pages", (name) => {
    const problems = pagesBuildProblems({
      hasLocalConfig: false,
      env: { [name]: "секрет" },
    });
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain(name);
    // Значение в текст ошибки не попадает: оно может осесть в логах.
    expect(problems[0]).not.toContain("секрет");
  });
});
