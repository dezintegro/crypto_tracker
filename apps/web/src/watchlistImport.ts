import { PERP_DEX_IDS } from "@crypto-tracker/domain/types";
import type { PerpDexId } from "@crypto-tracker/domain/types";
import type { Family, Watchlist } from "@crypto-tracker/domain/watchlist";

/**
 * Разовый переезд Списка отслеживания из браузера на сервер (ADR-0009).
 *
 * Всё, кроме одного запроса в самом низу файла, — чистые функции: сборка
 * тела, разбор ответа, решение «показывать ли кнопку» и текст состояния.
 * Проверяются они без браузера и без сервера.
 *
 * Переезд разовый и односторонний: сервер становится хозяином Списка, но
 * фронт на серверный Список в этом этапе не переключается — Портфель
 * по-прежнему считается по браузерному.
 */

/** Куда и с чем идти. Без обоих значений операции не существует вовсе. */
export type ApiAccess = { url: string; token: string };

/**
 * Решение «показывать ли кнопку». Адрес сервера и токен приходят из окружения
 * сборки: без них кнопка не сломается при нажатии — её просто нет, потому что
 * переезжать некуда.
 */
export function readApiAccess(env: {
  readonly VITE_API_URL?: string | undefined;
  readonly VITE_API_TOKEN?: string | undefined;
}): ApiAccess | undefined {
  // Хвостовая косая черта в адресе — обычная опечатка в .env, и склеенный
  // из неё двойной слэш дал бы 404 вместо переезда.
  const url = (env.VITE_API_URL ?? "").trim().replace(/\/+$/, "");
  const token = (env.VITE_API_TOKEN ?? "").trim();
  if (url === "" || token === "") {
    return undefined;
  }
  return { url, token };
}

/** Запись Списка в том виде, в каком её принимает `POST /watchlist/import`. */
export type ImportEntry = {
  family: Family;
  address: string;
  wallet?: string;
  perp?: boolean;
};

export type ImportBody = {
  entries: ImportEntry[];
  perpDexes: Record<PerpDexId, boolean>;
};

/**
 * Тело запроса из Списка. Поля перечислены поимённо, а не отдаётся Список
 * целиком: то, что фронт когда-нибудь добавит к записи для своих нужд,
 * не должно молча уезжать в чужую карту средств.
 *
 * Пустой ярлык Кошелька не отправляется вовсе: пустая строка подписью
 * не является, а сервер всё равно приведёт её к «ярлыка нет».
 */
export function importBody(list: Watchlist): ImportBody {
  return {
    entries: list.entries.map((entry) => ({
      family: entry.family,
      address: entry.address,
      ...(entry.wallet === undefined || entry.wallet.trim() === ""
        ? {}
        : { wallet: entry.wallet.trim() }),
      ...(entry.perp === undefined ? {} : { perp: entry.perp }),
    })),
    perpDexes: Object.fromEntries(
      PERP_DEX_IDS.map((dex) => [dex, list.perpDexes[dex]]),
    ) as Record<PerpDexId, boolean>,
  };
}

/**
 * Чем кончился переезд. Импорт применяется одной транзакцией, поэтому третьего
 * состояния — «половина переехала» — здесь нет и быть не может.
 */
export type ImportOutcome =
  /** `imported` не задан, если сервер ответил успехом в непонятной форме. */
  | { ok: true; imported?: number }
  | { ok: false; reason: string; address?: string };

/**
 * Разбор ответа сервера. Причина отказа берётся у сервера дословно: он один
 * знает, какая запись ему не понравилась и чем, и подменять его слова своими
 * значило бы прятать эту причину.
 */
export function readImportAnswer(status: number, body: unknown): ImportOutcome {
  const fields =
    typeof body === "object" && body !== null && !Array.isArray(body)
      ? (body as Record<string, unknown>)
      : {};

  if (status >= 200 && status < 300) {
    const entries = fields["entries"];
    return Array.isArray(entries) ? { ok: true, imported: entries.length } : { ok: true };
  }

  const message = fields["message"];
  const address = fields["address"];
  const reason =
    typeof message === "string" && message.trim() !== ""
      ? message.trim()
      : `сервер ответил кодом ${status} и причины не назвал`;

  return {
    ok: false,
    reason,
    ...(typeof address === "string" && address.trim() !== "" ? { address: address.trim() } : {}),
  };
}

/** Состояние кнопки: ожидание видно, отказ не пропадает. */
export type ImportState =
  | { kind: "idle" }
  | { kind: "sending" }
  | { kind: "done"; imported?: number }
  | { kind: "failed"; reason: string; address?: string };

export type ImportMessage = { tone: "hint" | "alert"; text: string };

/** Жать кнопку есть смысл, только когда есть что заливать и не идёт запрос. */
export function canSend(state: ImportState, entryCount: number): boolean {
  return entryCount > 0 && state.kind !== "sending";
}

/**
 * Что написано под кнопкой. Заблокированная кнопка всегда объяснена:
 * кнопка, не отвечающая на нажатие и молчащая о причине, читается поломкой.
 */
export function importMessage(state: ImportState, entryCount: number): ImportMessage | undefined {
  switch (state.kind) {
    case "idle":
      return entryCount === 0
        ? { tone: "hint", text: "Список пуст — заливать нечего." }
        : undefined;

    case "sending":
      return { tone: "hint", text: "Заливаю Список на сервер…" };

    case "done":
      return {
        tone: "hint",
        text:
          state.imported === undefined
            ? "Список переехал целиком. Хозяин Списка теперь сервер, а не этот браузер."
            : `Список переехал целиком. Переехало Адресов: ${state.imported}. ` +
              "Хозяин Списка теперь сервер, а не этот браузер.",
      };

    case "failed":
      return {
        tone: "alert",
        text:
          `Сервер не принял Список, на сервере ничего не изменилось. ${state.reason}` +
          (state.address === undefined ? "" : ` — виновная запись: ${state.address}`),
      };
  }
}

/**
 * Отметка о состоявшемся переезде. Лежит в браузере рядом со Списком, потому
 * что говорит о нём же — кто ему хозяин, — и переживает перезагрузку: без неё
 * страница после каждой перезагрузки снова объявляла бы хозяином браузер.
 */
export type ServerImport = { at: string; count: number };

export function encodeServerImport(mark: ServerImport): string {
  return JSON.stringify(mark);
}

/**
 * Испорченная отметка читается как «переезда не было»: это безопасная сторона.
 * Сказать «хозяин браузер», когда хозяин сервер, — значит предложить залить
 * ещё раз и получить внятный отказ; обратная ошибка молча увела бы правки
 * в никуда.
 */
export function decodeServerImport(raw: string | null): ServerImport | undefined {
  if (raw === null) {
    return undefined;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return undefined;
  }

  const fields = parsed as Record<string, unknown>;
  const at = fields["at"];
  const count = fields["count"];
  if (typeof at !== "string" || Number.isNaN(Date.parse(at))) {
    return undefined;
  }
  if (typeof count !== "number" || !Number.isInteger(count) || count < 0) {
    return undefined;
  }
  return { at, count };
}

/**
 * Кто сейчас хозяин Списка. Прямой ответ, а не намёк: до переезда — браузер,
 * после — сервер, и правки на этой странице к серверу больше не относятся.
 */
export function ownerLine(mark: { count: number; moment: string } | undefined): string {
  if (mark === undefined) {
    return (
      "Хозяин Списка — этот браузер: на сервере Списка ещё нет. " +
      "Заливка разовая — весь Список уходит одним запросом, целиком либо никак."
    );
  }
  return (
    `Хозяин Списка — сервер: переезд состоялся ${mark.moment}, переехало Адресов: ${mark.count}. ` +
    "Правки на этой странице остаются в браузере и на сервер сами не уезжают: " +
    "чтобы они туда доехали, Список надо залить заново. Повторная заливка " +
    "безопасна — она заменяет серверный Список этим, целиком."
  );
}

/**
 * Единственное место фронта, которое ходит в наш API. Портфель на этом этапе
 * по-прежнему собирается в браузере, поэтому второго такого места нет.
 */
export async function sendImport(access: ApiAccess, list: Watchlist): Promise<ImportOutcome> {
  let response: Response;
  try {
    response = await fetch(`${access.url}/watchlist/import`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${access.token}`,
      },
      body: JSON.stringify(importBody(list)),
    });
  } catch (cause) {
    // Недоступный сервер — это тоже отказ с причиной: молчащая кнопка
    // выглядела бы удавшимся переездом.
    return {
      ok: false,
      reason: `Сервер по адресу ${access.url} не отвечает: ${
        cause instanceof Error ? cause.message : String(cause)
      }`,
    };
  }

  let body: unknown;
  try {
    body = await response.json();
  } catch {
    body = undefined;
  }

  return readImportAnswer(response.status, body);
}
