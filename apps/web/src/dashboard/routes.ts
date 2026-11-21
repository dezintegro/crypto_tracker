/**
 * Что открыто в боковой панели — записано в хэше страницы. Панель
 * переживает перезагрузку и работает кнопкой «назад» браузера, а роутер
 * ради двух страниц и одной панели был бы дороже самой задачи.
 *
 *   #/asset/<identity>   — Актив
 *   #/assets/others      — хвост разреза по Активу
 *   #/source/<sourceId>  — Источник
 *   #/sources/others     — хвост разреза по Источнику
 *   #/address/<key>      — Адрес
 *   #/addresses/others   — хвост разреза по Адресу
 */
export type DrawerTarget =
  | { kind: "asset"; identity: string }
  | { kind: "asset-others" }
  | { kind: "source"; sourceId: string }
  | { kind: "source-others" }
  | { kind: "address"; key: string }
  | { kind: "address-others" };

export const HOME_ROUTE = "#/";

export function drawerRoute(target: DrawerTarget): string {
  switch (target.kind) {
    case "asset":
      return `#/asset/${encodeURIComponent(target.identity)}`;
    case "asset-others":
      return "#/assets/others";
    case "source":
      return `#/source/${encodeURIComponent(target.sourceId)}`;
    case "source-others":
      return "#/sources/others";
    case "address":
      return `#/address/${encodeURIComponent(target.key)}`;
    case "address-others":
      return "#/addresses/others";
  }
}

/** Разбор хэша. Незнакомый хэш — это закрытая панель, а не ошибка. */
export function parseDrawer(hash: string): DrawerTarget | undefined {
  if (hash === "#/assets/others") {
    return { kind: "asset-others" };
  }
  if (hash === "#/sources/others") {
    return { kind: "source-others" };
  }
  if (hash === "#/addresses/others") {
    return { kind: "address-others" };
  }
  const match = /^#\/(asset|source|address)\/(.+)$/.exec(hash);
  if (match === null || match[2] === undefined) {
    return undefined;
  }
  const value = decodeURIComponent(match[2]);
  switch (match[1]) {
    case "asset":
      return { kind: "asset", identity: value };
    case "source":
      return { kind: "source", sourceId: value };
    default:
      return { kind: "address", key: value };
  }
}

/**
 * Модалка Адресов открыта поверх главной, и это тоже записано в хэше:
 *
 *   #/addresses                 — модалка
 *   #/addresses/label           — с фокусом в первом пустом поле ярлыка
 *   #/addresses/label/<Адрес>   — с фокусом в поле ярлыка этого Адреса
 *
 * `#/addresses/others` — хвост разреза по Адресу, это панель, а не модалка.
 */
export const ADDRESSES_ROUTE = "#/addresses";

export type AddressesFocus = "first" | string;

export function addressesRoute(focus?: AddressesFocus): string {
  if (focus === undefined) {
    return ADDRESSES_ROUTE;
  }
  return focus === "first" ? `${ADDRESSES_ROUTE}/label` : `${ADDRESSES_ROUTE}/label/${encodeURIComponent(focus)}`;
}

export function parseAddresses(hash: string): { focus?: AddressesFocus } | undefined {
  if (hash === ADDRESSES_ROUTE) {
    return {};
  }
  if (hash === `${ADDRESSES_ROUTE}/label`) {
    return { focus: "first" };
  }
  const match = /^#\/addresses\/label\/(.+)$/.exec(hash);
  return match === null || match[1] === undefined ? undefined : { focus: decodeURIComponent(match[1]) };
}
