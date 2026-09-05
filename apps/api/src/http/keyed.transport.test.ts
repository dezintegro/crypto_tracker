import type { Transport, TransportInit } from "@crypto-tracker/domain/types";
import { withApiKeys } from "./keyed.transport";

type Call = { url: string; headers: Record<string, string> };

function recorder(calls: Call[]): Transport {
  return async (url: string, init?: TransportInit) => {
    calls.push({ url, headers: init?.headers ?? {} });
    return {};
  };
}

const env = { COINGECKO_API_KEY: "ключ-цен", TONCENTER_API_KEY: "ключ-тона" };

describe("ключи источников данных", () => {
  it("ключ CoinGecko уходит только на свой хост", async () => {
    const calls: Call[] = [];
    const transport = withApiKeys(recorder(calls), env);

    await transport("https://api.coingecko.com/api/v3/simple/price?ids=tether");
    await transport("https://api.bybit.com/v5/asset/asset-overview");
    await transport("https://ethereum-rpc.publicnode.com");

    expect(calls[0]?.headers["x-cg-demo-api-key"]).toBe("ключ-цен");
    expect(calls[1]?.headers["x-cg-demo-api-key"]).toBeUndefined();
    expect(calls[2]?.headers["x-cg-demo-api-key"]).toBeUndefined();
  });

  it("ключ toncenter уходит только на свой хост", async () => {
    const calls: Call[] = [];
    const transport = withApiKeys(recorder(calls), env);

    await transport("https://toncenter.com/api/v2/getAddressInformation");
    await transport("https://api.coingecko.com/api/v3/simple/price");

    expect(calls[0]?.headers["X-Api-Key"]).toBe("ключ-тона");
    expect(calls[1]?.headers["X-Api-Key"]).toBeUndefined();
  });

  it("незаданный ключ не превращается в пустой заголовок", async () => {
    const calls: Call[] = [];
    const transport = withApiKeys(recorder(calls), { COINGECKO_API_KEY: "" });

    await transport("https://api.coingecko.com/api/v3/simple/price");

    expect(calls[0]?.headers["x-cg-demo-api-key"]).toBeUndefined();
  });

  it("свои заголовки запроса сохраняются", async () => {
    const calls: Call[] = [];
    const transport = withApiKeys(recorder(calls), env);

    await transport("https://api.bybit.com/v5/user/query-api", {
      headers: { "X-BAPI-API-KEY": "ключ" },
    });

    expect(calls[0]?.headers["X-BAPI-API-KEY"]).toBe("ключ");
  });
});
