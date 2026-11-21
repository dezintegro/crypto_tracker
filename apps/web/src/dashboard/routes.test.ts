import { describe, expect, it } from "vitest";
import { addressesRoute, drawerRoute, parseAddresses, parseDrawer } from "./routes";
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

describe("маршрут модалки Адресов", () => {
  it("открыта, с фокусом в первом пустом ярлыке и в ярлыке Адреса", () => {
    expect(parseAddresses("#/addresses")).toEqual({});
    expect(parseAddresses("#/addresses/label")).toEqual({ focus: "first" });
    expect(parseAddresses(addressesRoute("0xAb/c"))).toEqual({ focus: "0xAb/c" });
    expect(parseAddresses(addressesRoute("first"))).toEqual({ focus: "first" });
  });

  it("хвост Адресов и главная — не модалка", () => {
    expect(parseAddresses("#/addresses/others")).toBeUndefined();
    expect(parseAddresses("#/")).toBeUndefined();
    expect(parseDrawer(addressesRoute("0xAb"))).toBeUndefined();
  });
});
