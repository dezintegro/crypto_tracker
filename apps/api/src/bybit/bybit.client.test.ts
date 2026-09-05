import type { Transport, TransportInit } from "@crypto-tracker/domain/types";
import { bybitSignString, bybitSignature } from "./signature";
import { BybitClient, BybitError } from "./bybit.client";

/** Ответ Bybit — конверт с retCode/retMsg/result при HTTP 200. */
function envelope(body: unknown): Transport {
  return async () => body;
}

const CREDS = { apiKey: "ключ", apiSecret: "секрет" };

describe("клиент Bybit", () => {
  it("отдаёт права ключа из result", async () => {
    const client = new BybitClient(
      envelope({
        retCode: 0,
        retMsg: "OK",
        result: { readOnly: 1, permissions: { Wallet: ["AccountTransfer"], Spot: ["SpotTrade"] } },
      }),
    );
    const info = await client.queryApi(CREDS);
    expect(info.readOnly).toBe(1);
    expect(info.permissions["Wallet"]).toEqual(["AccountTransfer"]);
  });

  it("ненулевой retCode доносится ошибкой с текстом retMsg", async () => {
    const client = new BybitClient(
      envelope({ retCode: 33004, retMsg: "Your api key has expired", result: {} }),
    );
    await expect(client.queryApi(CREDS)).rejects.toThrow(/Your api key has expired/);
    await expect(client.queryApi(CREDS)).rejects.toBeInstanceOf(BybitError);
  });

  it("расхождение часов доносит текст биржи про timestamp, а не «подпись не сошлась»", async () => {
    const client = new BybitClient(
      envelope({
        retCode: 10002,
        retMsg: "invalid request, please check your server timestamp or recv_window param",
        result: {},
      }),
    );
    await expect(client.queryApi(CREDS)).rejects.toThrow(/server timestamp/);
  });

  it("подписывает заголовками X-BAPI-* и шлёт GET без параметров на query-api", async () => {
    let seenUrl = "";
    let seenInit: TransportInit | undefined;
    const spy: Transport = async (url, init) => {
      seenUrl = url;
      seenInit = init;
      return { retCode: 0, retMsg: "OK", result: { readOnly: 1, permissions: {} } };
    };
    const client = new BybitClient(spy, "https://api.bybit.com");
    await client.queryApi(CREDS);

    expect(seenUrl).toBe("https://api.bybit.com/v5/user/query-api");
    expect(seenInit?.method).toBe("GET");
    const headers = seenInit?.headers ?? {};
    expect(headers["X-BAPI-API-KEY"]).toBe("ключ");
    expect(headers["X-BAPI-RECV-WINDOW"]).toBe("5000");
    const timestamp = headers["X-BAPI-TIMESTAMP"] ?? "";
    // Подпись сходится с той, что даёт форма над пустой строкой запроса.
    expect(headers["X-BAPI-SIGN"]).toBe(
      bybitSignature("секрет", { timestamp, apiKey: "ключ", recvWindow: "5000", payload: "" }),
    );
    // Форма подписи над пустым payload — это ровно timestamp+apiKey+recvWindow.
    expect(bybitSignString({ timestamp, apiKey: "ключ", recvWindow: "5000", payload: "" })).toBe(
      `${timestamp}ключ5000`,
    );
  });
});
