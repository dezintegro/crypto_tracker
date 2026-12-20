import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HttpError } from "@crypto-tracker/domain/httpError";
import { httpTransport } from "./transport";

const STORAGE_KEY = "crypto-tracker/keys/v1";

function installStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  vi.stubGlobal("window", {
    localStorage: {
      getItem: (key: string) => data.get(key) ?? null,
      setItem: (key: string, value: string) => data.set(key, value),
      removeItem: (key: string) => data.delete(key),
    },
  });
  return {
    setKeys(keys: Record<string, string>) {
      data.set(STORAGE_KEY, JSON.stringify(keys));
    },
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function stubFetch(responder: (url: string, init?: RequestInit) => Response | Promise<Response> = () => jsonResponse({})) {
  const fn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) =>
    responder(String(input), init),
  );
  vi.stubGlobal("fetch", fn);
  return fn;
}

function headersOf(fn: ReturnType<typeof stubFetch>, call = 0): Record<string, string> {
  const init = fn.mock.calls[call]?.[1] as RequestInit | undefined;
  return (init?.headers ?? {}) as Record<string, string>;
}

beforeEach(() => {
  // Корневой .env в рабочей копии может содержать настоящие ключи: явно
  // говорим, что окружение в этом тесте пустое, и задаём его сами.
  vi.stubEnv("VITE_COINGECKO_API_KEY", "");
  vi.stubEnv("VITE_TONCENTER_API_KEY", "");
  installStorage();
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("ключи в transport", () => {
  it("ключ из браузера важнее ключа из окружения", async () => {
    installStorage({
      [STORAGE_KEY]: JSON.stringify({ coingecko: "browser-cg", toncenter: "browser-ton" }),
    });
    vi.stubEnv("VITE_COINGECKO_API_KEY", "env-cg");
    vi.stubEnv("VITE_TONCENTER_API_KEY", "env-ton");
    const fetchMock = stubFetch();

    await httpTransport("https://api.coingecko.com/api/v3/simple/price?ids=bitcoin");
    await httpTransport("https://toncenter.com/api/v3/accountStates");

    expect(headersOf(fetchMock, 0)["x-cg-demo-api-key"]).toBe("browser-cg");
    expect(headersOf(fetchMock, 1)["X-Api-Key"]).toBe("browser-ton");
  });

  it("без ключа в браузере берётся ключ из окружения (для pnpm dev)", async () => {
    vi.stubEnv("VITE_COINGECKO_API_KEY", " env-cg ");
    vi.stubEnv("VITE_TONCENTER_API_KEY", "env-ton");
    const fetchMock = stubFetch();

    await httpTransport("https://api.coingecko.com/api/v3/simple/price?ids=bitcoin");
    await httpTransport("https://toncenter.com/api/v3/accountStates");

    expect(headersOf(fetchMock, 0)["x-cg-demo-api-key"]).toBe("env-cg");
    expect(headersOf(fetchMock, 1)["X-Api-Key"]).toBe("env-ton");
  });

  it("без ключей вовсе заголовка ключа нет", async () => {
    const fetchMock = stubFetch();

    await httpTransport("https://api.coingecko.com/api/v3/simple/price?ids=bitcoin");
    await httpTransport("https://toncenter.com/api/v3/accountStates");

    expect(headersOf(fetchMock, 0)).not.toHaveProperty("x-cg-demo-api-key");
    expect(headersOf(fetchMock, 1)).not.toHaveProperty("X-Api-Key");
  });

  it("ключ не уходит на чужой хост, даже если он упомянут в адресе", async () => {
    installStorage({
      [STORAGE_KEY]: JSON.stringify({ coingecko: "cg-secret", toncenter: "ton-secret" }),
    });
    const fetchMock = stubFetch();

    await httpTransport("https://evil.example/?api.coingecko.com");
    await httpTransport("https://api.coingecko.com.evil.example/path");
    await httpTransport("https://evil.example/toncenter.com");
    await httpTransport("https://toncenter.com.evil.example/path");

    for (let call = 0; call < 4; call += 1) {
      expect(headersOf(fetchMock, call)).not.toHaveProperty("x-cg-demo-api-key");
      expect(headersOf(fetchMock, call)).not.toHaveProperty("X-Api-Key");
    }
  });

  it("ключ читается в момент каждого запроса, а не один раз при загрузке", async () => {
    const storage = installStorage({ [STORAGE_KEY]: JSON.stringify({ coingecko: "first" }) });
    const fetchMock = stubFetch();

    await httpTransport("https://api.coingecko.com/api/v3/ping");
    storage.setKeys({ coingecko: "second" });
    await httpTransport("https://api.coingecko.com/api/v3/ping");

    expect(headersOf(fetchMock, 0)["x-cg-demo-api-key"]).toBe("first");
    expect(headersOf(fetchMock, 1)["x-cg-demo-api-key"]).toBe("second");
  });
});

describe("отвергнутый ключ не прячется", () => {
  it("401 от CoinGecko называет отвергнутый ключ CoinGecko", async () => {
    installStorage({ [STORAGE_KEY]: JSON.stringify({ coingecko: "wrong" }) });
    stubFetch(() => jsonResponse({ error: "invalid key" }, 401));

    const error = await httpTransport("https://api.coingecko.com/api/v3/simple/price").catch(
      (cause: unknown) => cause,
    );

    expect(error).toBeInstanceOf(HttpError);
    expect((error as HttpError).status).toBe(401);
    expect((error as Error).message).toContain("ключ CoinGecko отвергнут");
  });

  it("403 от toncenter называет отвергнутый ключ toncenter", async () => {
    installStorage({ [STORAGE_KEY]: JSON.stringify({ toncenter: "wrong" }) });
    stubFetch(() => jsonResponse({ error: "forbidden" }, 403));

    await expect(httpTransport("https://toncenter.com/api/v3/accountStates")).rejects.toThrow(
      /ключ toncenter отвергнут/,
    );
  });

  it("отказ без видимого статуса при заданном ключе говорит о возможном отказе ключа", async () => {
    installStorage({ [STORAGE_KEY]: JSON.stringify({ coingecko: "wrong" }) });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("Failed to fetch");
      }),
    );

    await expect(httpTransport("https://api.coingecko.com/api/v3/simple/price")).rejects.toThrow(
      "не ответил — возможно, ключ отвергнут",
    );
  });

  it("без ключа сетевая ошибка остаётся прежней", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("Failed to fetch");
      }),
    );

    await expect(httpTransport("https://api.coingecko.com/api/v3/simple/price")).rejects.toThrow(
      "Failed to fetch",
    );
  });

  it("429 с ключом — не отказ ключа, сообщение остаётся общим", async () => {
    installStorage({ [STORAGE_KEY]: JSON.stringify({ coingecko: "good" }) });
    stubFetch(() => jsonResponse({ error: "rate limited" }, 429));

    const error = await httpTransport("https://api.coingecko.com/api/v3/simple/price").catch(
      (cause: unknown) => cause,
    );

    expect((error as Error).message).not.toContain("отвергнут");
    expect((error as HttpError).status).toBe(429);
  });
});
