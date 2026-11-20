import { describe, expect, it } from "vitest";
import { EMPTY_WATCHLIST } from "@crypto-tracker/domain/watchlist";
import type { Watchlist } from "@crypto-tracker/domain/watchlist";
import {
  canSend,
  decodeServerImport,
  encodeServerImport,
  importBody,
  importMessage,
  ownerLine,
  readApiAccess,
  readImportAnswer,
} from "./watchlistImport";

const list: Watchlist = {
  entries: [
    { family: "evm", address: "0x1111111111111111111111111111111111111111", wallet: "холодный", perp: true },
    { family: "bitcoin", address: "bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4" },
    { family: "ton", address: "EQAA", wallet: "   " },
  ],
  perpDexes: { hyperliquid: true, lighter: false, "lighter-rh": false },
};

describe("показывать ли кнопку переезда", () => {
  it("без адреса сервера или без токена операции не существует", () => {
    expect(readApiAccess({})).toBeUndefined();
    expect(readApiAccess({ VITE_API_URL: "http://localhost:3001" })).toBeUndefined();
    expect(readApiAccess({ VITE_API_TOKEN: "секрет" })).toBeUndefined();
    expect(readApiAccess({ VITE_API_URL: "  ", VITE_API_TOKEN: "  " })).toBeUndefined();
  });

  it("хвостовая косая черта в адресе не превращается в двойной слэш", () => {
    expect(readApiAccess({ VITE_API_URL: " http://localhost:3199// ", VITE_API_TOKEN: " секрет " })).toEqual({
      url: "http://localhost:3199",
      token: "секрет",
    });
  });
});

describe("тело запроса", () => {
  it("несёт ровно то, что сервер принимает", () => {
    expect(importBody(list)).toEqual({
      entries: [
        {
          family: "evm",
          address: "0x1111111111111111111111111111111111111111",
          wallet: "холодный",
          perp: true,
        },
        { family: "bitcoin", address: "bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4" },
        { family: "ton", address: "EQAA" },
      ],
      perpDexes: { hyperliquid: true, lighter: false, "lighter-rh": false },
    });
  });

  it("пустой Список — пустые записи, а не отсутствие поля", () => {
    expect(importBody(EMPTY_WATCHLIST)).toEqual({
      entries: [],
      perpDexes: { hyperliquid: false, lighter: false, "lighter-rh": false },
    });
  });
});

describe("разбор ответа сервера", () => {
  it("успех считает переехавшие Адреса по представлению Списка", () => {
    const view = { entries: [{ id: "a" }, { id: "b" }], perpDexes: { hyperliquid: true, lighter: false } };
    expect(readImportAnswer(201, view)).toEqual({ ok: true, imported: 2 });
    expect(readImportAnswer(200, view)).toEqual({ ok: true, imported: 2 });
  });

  it("успех в непонятной форме остаётся успехом, но без числа", () => {
    expect(readImportAnswer(200, "ok")).toEqual({ ok: true });
    expect(readImportAnswer(204, undefined)).toEqual({ ok: true });
  });

  it("отказ несёт причину сервера дословно и виновную запись", () => {
    expect(
      readImportAnswer(409, {
        statusCode: 409,
        message: "Этот Адрес уже в Списке",
        address: "0x1111111111111111111111111111111111111111",
      }),
    ).toEqual({
      ok: false,
      reason: "Этот Адрес уже в Списке",
      address: "0x1111111111111111111111111111111111111111",
    });
  });

  it("отказ без виновной записи её не выдумывает", () => {
    expect(readImportAnswer(400, { statusCode: 400, message: "Запись №2: Адрес не вписан" })).toEqual({
      ok: false,
      reason: "Запись №2: Адрес не вписан",
    });
  });

  it("отказ без внятного тела называет хотя бы код", () => {
    expect(readImportAnswer(502, "<html>")).toEqual({
      ok: false,
      reason: "сервер ответил кодом 502 и причины не назвал",
    });
    expect(readImportAnswer(500, { statusCode: 500, message: "  " })).toEqual({
      ok: false,
      reason: "сервер ответил кодом 500 и причины не назвал",
    });
  });
});

describe("состояние кнопки", () => {
  it("пустой Список заливать нечего, и это сказано", () => {
    expect(canSend({ kind: "idle" }, 0)).toBe(false);
    expect(importMessage({ kind: "idle" }, 0)).toEqual({
      tone: "hint",
      text: "Список пуст — заливать нечего.",
    });
  });

  it("непустой Список готов к отправке и лишнего не пишет", () => {
    expect(canSend({ kind: "idle" }, 3)).toBe(true);
    expect(importMessage({ kind: "idle" }, 3)).toBeUndefined();
  });

  it("пока идёт запрос, кнопка заблокирована, и ожидание видно", () => {
    expect(canSend({ kind: "sending" }, 3)).toBe(false);
    expect(importMessage({ kind: "sending" }, 3)).toEqual({
      tone: "hint",
      text: "Заливаю Список на сервер…",
    });
  });

  it("успех называет число Адресов и нового хозяина", () => {
    expect(importMessage({ kind: "done", imported: 3 }, 3)).toEqual({
      tone: "hint",
      text: "Список переехал целиком. Переехало Адресов: 3. Хозяин Списка теперь сервер, а не этот браузер.",
    });
  });

  it("успех без числа всё равно называет нового хозяина", () => {
    expect(importMessage({ kind: "done" }, 3)).toEqual({
      tone: "hint",
      text: "Список переехал целиком. Хозяин Списка теперь сервер, а не этот браузер.",
    });
  });

  it("отказ виден тревогой, назван причиной сервера и виновной записью", () => {
    expect(
      importMessage({ kind: "failed", reason: "Этот Адрес уже в Списке", address: "0x11" }, 3),
    ).toEqual({
      tone: "alert",
      text:
        "Сервер не принял Список, на сервере ничего не изменилось. " +
        "Этот Адрес уже в Списке — виновная запись: 0x11",
    });
  });

  it("после отказа кнопку можно нажать снова", () => {
    expect(canSend({ kind: "failed", reason: "любая" }, 3)).toBe(true);
  });
});

describe("кто хозяин Списка", () => {
  it("до переезда хозяин — браузер", () => {
    expect(ownerLine(undefined)).toContain("Хозяин Списка — этот браузер");
  });

  it("после переезда хозяин — сервер, с числом Адресов и моментом", () => {
    const line = ownerLine({ count: 7, moment: "5 сент. 2026 г., 12:00:00" });
    expect(line).toContain("Хозяин Списка — сервер");
    expect(line).toContain("переехало Адресов: 7");
    expect(line).toContain("5 сент. 2026 г., 12:00:00");
  });
});

describe("отметка о переезде переживает перезагрузку", () => {
  it("туда и обратно", () => {
    const mark = { at: "2026-09-05T12:00:00.000Z", count: 7 };
    expect(decodeServerImport(encodeServerImport(mark))).toEqual(mark);
  });

  it("отметки нет — переезда не было", () => {
    expect(decodeServerImport(null)).toBeUndefined();
  });

  it("испорченная отметка читается как «переезда не было»", () => {
    expect(decodeServerImport("не json")).toBeUndefined();
    expect(decodeServerImport("[]")).toBeUndefined();
    expect(decodeServerImport('{"count":7}')).toBeUndefined();
    expect(decodeServerImport('{"at":"вчера","count":7}')).toBeUndefined();
    expect(decodeServerImport('{"at":"2026-09-05T12:00:00.000Z"}')).toBeUndefined();
    expect(decodeServerImport('{"at":"2026-09-05T12:00:00.000Z","count":-1}')).toBeUndefined();
    expect(decodeServerImport('{"at":"2026-09-05T12:00:00.000Z","count":"7"}')).toBeUndefined();
  });
});

describe("Lighter Robinhood в теле импорта", () => {
  it("флаг уезжает на сервер вместе с остальными", () => {
    const withRobinhood: Watchlist = {
      ...list,
      perpDexes: { hyperliquid: false, lighter: false, "lighter-rh": true },
    };
    expect(importBody(withRobinhood).perpDexes).toEqual({
      hyperliquid: false,
      lighter: false,
      "lighter-rh": true,
    });
  });
});
