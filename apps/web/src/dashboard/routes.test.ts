import { describe, expect, it } from "vitest";
import { drawerRoute, parseDrawer } from "./routes";
import type { DrawerTarget } from "./routes";

describe("маршруты боковой панели", () => {
  const targets: DrawerTarget[] = [
    { kind: "asset", identity: "base:SOL" },
    { kind: "asset", identity: "ethereum:0xdac17f958d2ee523a2206206994597c13d831ec7" },
    { kind: "asset-others" },
    { kind: "source", sourceId: "hyperliquid" },
    { kind: "source-others" },
    { kind: "address", key: "0xAbC/with slash" },
    { kind: "address-others" },
  ];

  it.each(targets)("туда и обратно: %o", (target) => {
    expect(parseDrawer(drawerRoute(target))).toEqual(target);
  });

  it("главная и страница Адресов панель не открывают", () => {
    expect(parseDrawer("")).toBeUndefined();
    expect(parseDrawer("#/")).toBeUndefined();
    expect(parseDrawer("#/addresses")).toBeUndefined();
    expect(parseDrawer("#/asset/")).toBeUndefined();
  });
});
