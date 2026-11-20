import { getAddress } from "viem";
import { decodeBase58Check } from "./base58";
import { BECH32, BECH32M, decodeBech32, fromWords } from "./bech32";
import { decodeSolanaAddress } from "./solanaAddress";
import { tonRawAddress } from "./tonAddress";
import { tronAddressHex } from "./tronAddress";
import { PERP_DEX_IDS } from "./types";
import type { Config, PerpDexId, Snapshot, WatchedAddress } from "./types";

/**
 * Список отслеживания — набор Адресов, которые владелец объявил своими
 * (CONTEXT.md). Здесь он живёт как обычное значение: чистые функции над ним
 * не знают ни про localStorage, ни про React, ни про сеть.
 *
 * Хранится он в браузере, а файл конфигурации служит ему зерном (ADR-0005).
 */

/**
 * Семейства сетей. Внутри семейства форма Адреса своя, и подставить Адрес
 * одного семейства в другое нельзя: TronGrid, например, принимает EVM-Адрес
 * и отвечает на него пустым состоянием — молчаливым нулём вместо ошибки.
 */
export const FAMILIES = ["evm", "bitcoin", "tron", "solana", "ton"] as const;

export type Family = (typeof FAMILIES)[number];

export const FAMILY_TITLES: Record<Family, string> = {
  evm: "EVM",
  bitcoin: "Bitcoin",
  tron: "Tron",
  solana: "Solana",
  ton: "TON",
};

export type Check = { ok: true; address: string } | { ok: false; reason: string };

const ok = (address: string): Check => ({ ok: true, address });
const no = (reason: string): Check => ({ ok: false, reason });

/**
 * Годится ли запись как Адрес этого семейства.
 *
 * Проверка настоящая, а не по форме строки: контрольная сумма — единственное,
 * что отличает Адрес от опечатки в нём. Опечатка, прошедшая сюда, даёт либо
 * недоступный Источник, либо — что хуже — молчаливый ноль вместо средств.
 *
 * Успех несёт запись такой, какой её дал владелец (без пробелов по краям):
 * приводить её к канону незачем, это делает читалка, а владельцу важно
 * узнавать свой Адрес в том виде, в каком он его скопировал.
 */
export function checkAddress(family: Family, address: string): Check {
  const text = address.trim();
  if (text === "") {
    return no("Адрес не вписан");
  }

  switch (family) {
    case "evm":
      return checkEvm(text);
    case "bitcoin":
      return checkBitcoin(text);
    case "tron":
      return checkTron(text);
    case "solana":
      return checkSolana(text);
    case "ton":
      return checkTon(text);
  }
}

function checkEvm(text: string): Check {
  if (!/^0x[0-9a-fA-F]{40}$/.test(text)) {
    return no("EVM-Адрес — это 0x и сорок шестнадцатеричных цифр");
  }
  const body = text.slice(2);
  // Запись в одном регистре контрольной суммы не несёт вовсе и проходит.
  // Смешанный регистр — это и есть контрольная сумма EIP-55: несходящаяся
  // сумма означает, что Адрес скопирован не целиком или собран из двух кусков.
  if (body !== body.toLowerCase() && body !== body.toUpperCase()) {
    if (getAddress(text.toLowerCase()) !== text) {
      return no("Контрольная сумма EIP-55 не сходится: проверьте, что Адрес скопирован целиком");
    }
  }
  return ok(text);
}

/** Версии свидетеля, разрешённые в Адресе Bitcoin, и длины их программ. */
function checkWitness(version: number, program: Uint8Array, encoding: number): Check | undefined {
  if (version > 16) {
    return no("Неизвестная версия свидетеля в Адресе");
  }
  // Нулевая версия записывается bech32, первая и старше — bech32m.
  // Записанный не той хвостовой константой Адрес — это ДРУГОЙ Адрес.
  const expected = version === 0 ? BECH32 : BECH32M;
  if (encoding !== expected) {
    return no("Версия свидетеля не соответствует записи (bech32 против bech32m)");
  }
  if (version === 0 && program.length !== 20 && program.length !== 32) {
    return no("У нулевой версии свидетеля программа занимает 20 или 32 байта");
  }
  if (program.length < 2 || program.length > 40) {
    return no("Программа свидетеля вне допустимой длины");
  }
  return undefined;
}

function checkBitcoin(text: string): Check {
  const lower = text.toLowerCase();
  if (lower.startsWith("bc1") || lower.startsWith("tb1") || lower.startsWith("bcrt1")) {
    const decoded = decodeBech32(text);
    if (decoded === undefined) {
      return no(
        "Запись не проходит проверку bech32: контрольная сумма не сходится либо смешан регистр",
      );
    }
    if (decoded.hrp !== "bc") {
      return no(`Это Адрес сети «${decoded.hrp}», а читается основная сеть Bitcoin`);
    }
    const [version, ...words] = decoded.data;
    const program = version === undefined ? undefined : fromWords(words);
    if (version === undefined || program === undefined) {
      return no("Запись bech32 повреждена");
    }
    return checkWitness(version, program, decoded.encoding) ?? ok(text);
  }

  let payload: Uint8Array;
  try {
    payload = decodeBase58Check(text);
  } catch {
    return no("Запись не похожа ни на bech32 (bc1…), ни на base58check (1… или 3…)");
  }
  if (payload.length !== 21) {
    return no("Адрес base58check должен занимать 21 байт");
  }
  // 0x00 — P2PKH основной сети, 0x05 — P2SH. Всё прочее — другая сеть.
  if (payload[0] !== 0x00 && payload[0] !== 0x05) {
    return no("Это Адрес не основной сети Bitcoin");
  }
  return ok(text);
}

function checkTron(text: string): Check {
  try {
    tronAddressHex(text);
    return ok(text);
  } catch (cause) {
    return no(cause instanceof Error ? cause.message : String(cause));
  }
}

function checkSolana(text: string): Check {
  try {
    decodeSolanaAddress(text, "Адрес Solana");
    return ok(text);
  } catch (cause) {
    return no(cause instanceof Error ? cause.message : String(cause));
  }
}

function checkTon(text: string): Check {
  try {
    tonRawAddress(text, "Адрес TON");
    return ok(text);
  } catch (cause) {
    return no(cause instanceof Error ? cause.message : String(cause));
  }
}

/**
 * Каким семействам годится запись. Нужно, чтобы не спрашивать владельца
 * о том, что видно из самой записи, — но выбор остаётся за ним: угадать
 * семейство и промолчать было бы хуже, чем предложить.
 *
 * Пустой список означает, что запись не годится ни одному семейству.
 */
export function detectFamilies(address: string): Family[] {
  return FAMILIES.filter((family) => checkAddress(family, address).ok);
}

/**
 * На какое семейство ПОХОЖА запись, даже если она не проходит проверку.
 *
 * Нужно ровно для одного: назвать внятную причину отказа. Опечатка в Адресе
 * Tron не проходит ни одно семейство, и без догадки о форме владельцу
 * сообщили бы, что «EVM-Адрес — это 0x и сорок цифр», хотя он вводил не EVM.
 * Решения эта догадка не принимает: заводится Адрес только по checkAddress.
 */
export function guessFamily(address: string): Family | undefined {
  const text = address.trim();
  if (text === "") {
    return undefined;
  }
  if (text.startsWith("0x") || text.startsWith("0X")) {
    return "evm";
  }
  if (/^41[0-9a-fA-F]{40}$/.test(text) || /^T[1-9A-HJ-NP-Za-km-z]{20,40}$/.test(text)) {
    return "tron";
  }
  if (/^(bc|tb|bcrt)1/i.test(text)) {
    return "bitcoin";
  }
  if (/^(EQ|UQ|kQ|0f)/.test(text) || /^-?\d+:[0-9a-fA-F]{64}$/.test(text)) {
    return "ton";
  }
  // Записи base58, начинающиеся с 1 или 3, у Bitcoin короче: длина и разводит
  // их с ключами Solana, которые тоже бывают на них похожи.
  if (/^[13][1-9A-HJ-NP-Za-km-z]{25,34}$/.test(text)) {
    return "bitcoin";
  }
  if (/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(text)) {
    return "solana";
  }
  return undefined;
}

/**
 * Тождественность Адреса внутри семейства: по ней Список отличает новый
 * Адрес от уже заведённого. Своя в каждом семействе, потому что один и тот же
 * Адрес пишется по-разному — регистр у EVM, EQ/UQ/сырая форма у TON,
 * base58 и hex у Tron.
 *
 * Нечитаемая запись остаётся сама собой: у неё нет канона, и подменять его
 * догадкой значило бы склеить два разных Адреса в один.
 */
export function addressIdentity(family: Family, address: string): string {
  const text = address.trim();
  try {
    switch (family) {
      case "evm":
        return text.toLowerCase();
      case "tron":
        return tronAddressHex(text);
      case "ton":
        return tonRawAddress(text, "Адрес TON");
      case "solana":
        return hex(decodeSolanaAddress(text, "Адрес Solana"));
      case "bitcoin":
        // Регистр значим в base58 и незначим в bech32, поэтому приводится
        // только вторая запись.
        return /^(bc|tb|bcrt)1/i.test(text) ? text.toLowerCase() : text;
    }
  } catch {
    return text;
  }
}

function hex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

// ─────────── сам Список ───────────

/**
 * Запись Списка: Адрес, его семейство и ярлык Кошелька. Ярлык необязателен
 * и ни на один подсчёт не влияет — он подписывает Адрес в разрезах
 * (CONTEXT.md, «Кошелёк»).
 */
export type WatchedEntry = {
  family: Family;
  address: string;
  wallet?: string;
  /**
   * Спрашивать ли по этому Адресу перп-дексы. Имеет смысл только у EVM:
   * читаются они по EVM-Адресам. Пока не отмечен ни один Адрес, спрашиваются
   * все — это безопасное умолчание, при котором переезд средств не требует
   * правки Списка (см. Config.perpDexes.addresses).
   */
  perp?: boolean;
};

export type Watchlist = {
  entries: WatchedEntry[];
  perpDexes: Record<PerpDexId, boolean>;
};

/**
 * Флаги перп-дексов из чего угодно: всё, кроме явного true, — выключено.
 * Старый Список, сохранённый до появления очередного декса, флага не несёт,
 * и это значит «не включали», а не «нечитаемая запись».
 */
function perpDexFlags(source: Partial<Record<PerpDexId, unknown>> | undefined): Record<PerpDexId, boolean> {
  return Object.fromEntries(PERP_DEX_IDS.map((dex) => [dex, source?.[dex] === true])) as Record<
    PerpDexId,
    boolean
  >;
}

export const EMPTY_WATCHLIST: Watchlist = {
  entries: [],
  perpDexes: perpDexFlags(undefined),
};

export type Added = { ok: true; list: Watchlist } | { ok: false; reason: string };

/**
 * Заводит Адрес. Отказ — это не только нечитаемая запись, но и повторная:
 * до появления списков повтор был невозможен по типу, а списки его создали,
 * и один Адрес, заведённый дважды, удваивал бы деньги в сумме Портфеля.
 */
export function addAddress(list: Watchlist, entry: WatchedEntry): Added {
  const check = checkAddress(entry.family, entry.address);
  if (!check.ok) {
    return { ok: false, reason: check.reason };
  }

  const identity = addressIdentity(entry.family, check.address);
  const known = list.entries.find(
    (existing) =>
      existing.family === entry.family && addressIdentity(existing.family, existing.address) === identity,
  );
  if (known !== undefined) {
    return {
      ok: false,
      reason:
        known.address === check.address
          ? "Этот Адрес уже в Списке"
          : `Этот Адрес уже в Списке — записан как ${known.address}`,
    };
  }

  const wallet = entry.wallet?.trim();
  return {
    ok: true,
    list: {
      ...list,
      entries: [
        ...list.entries,
        {
          family: entry.family,
          address: check.address,
          ...(wallet === undefined || wallet === "" ? {} : { wallet }),
          ...(entry.perp === true ? { perp: true } : {}),
        },
      ],
    },
  };
}

/** Ищет запись по тождественности, а не по строке: Адрес мог быть записан иначе. */
function without(entries: WatchedEntry[], family: Family, address: string): WatchedEntry[] {
  const identity = addressIdentity(family, address);
  return entries.filter(
    (entry) => entry.family !== family || addressIdentity(entry.family, entry.address) !== identity,
  );
}

export function removeAddress(list: Watchlist, family: Family, address: string): Watchlist {
  return { ...list, entries: without(list.entries, family, address) };
}

function change(
  list: Watchlist,
  family: Family,
  address: string,
  patch: (entry: WatchedEntry) => WatchedEntry,
): Watchlist {
  const identity = addressIdentity(family, address);
  return {
    ...list,
    entries: list.entries.map((entry) =>
      entry.family === family && addressIdentity(entry.family, entry.address) === identity
        ? patch(entry)
        : entry,
    ),
  };
}

/** Пустой ярлык снимает подпись вовсе: пустая строка подписью не является. */
export function setWallet(
  list: Watchlist,
  family: Family,
  address: string,
  wallet: string,
): Watchlist {
  const trimmed = wallet.trim();
  return change(list, family, address, ({ wallet: _previous, ...entry }) =>
    trimmed === "" ? entry : { ...entry, wallet: trimmed },
  );
}

export function setPerp(
  list: Watchlist,
  family: Family,
  address: string,
  perp: boolean,
): Watchlist {
  return change(list, family, address, ({ perp: _previous, ...entry }) =>
    perp ? { ...entry, perp: true } : entry,
  );
}

export function setPerpDex(
  list: Watchlist,
  dex: PerpDexId,
  enabled: boolean,
): Watchlist {
  return { ...list, perpDexes: { ...list.perpDexes, [dex]: enabled } };
}

/**
 * Доклеивает к Списку записи из другого Списка — восстановление из копии.
 *
 * Именно доклеивает, а не заменяет: копия обычно старше того, что в браузере,
 * и замена стёрла бы Адреса, заведённые после её снятия. Повторы отсеиваются
 * той же тождественностью, что и при заведении руками, поэтому склейка копии
 * с текущим Списком не может удвоить деньги.
 *
 * Возвращает, сколько записей прибавилось и сколько уже было: молча
 * проглотить половину копии нельзя — владелец должен знать, что приехало.
 */
export function mergeWatchlists(
  into: Watchlist,
  from: Watchlist,
): { list: Watchlist; added: number; known: number } {
  let list = into;
  let added = 0;
  let known = 0;

  for (const entry of from.entries) {
    const result = addAddress(list, entry);
    if (result.ok) {
      list = result.list;
      added += 1;
    } else {
      known += 1;
    }
  }

  return { list, added, known };
}

// ─────────── Список и конфигурация ───────────

function watchedOf(list: Watchlist, family: Family): WatchedAddress[] {
  return list.entries
    .filter((entry) => entry.family === family)
    .map((entry) => (entry.wallet === undefined ? { address: entry.address } : { address: entry.address, wallet: entry.wallet }));
}

/**
 * Накладывает Список отслеживания на конфигурацию из файла. Адреса берутся
 * ЦЕЛИКОМ из Списка, а не подмешиваются к файловым: при слиянии удалённый
 * в интерфейсе Адрес возвращался бы при каждой перезагрузке (ADR-0005).
 *
 * Всё остальное — Сети, узлы, состав Активов, остаток на бирже — остаётся
 * из файла: это техническая настройка, которую владелец не вводит.
 */
export function applyWatchlist(base: Config, list: Watchlist): Config {
  const marked = list.entries.filter((entry) => entry.family === "evm" && entry.perp === true);

  return {
    ...base,
    evmAddresses: watchedOf(list, "evm"),
    bitcoinAddresses: watchedOf(list, "bitcoin"),
    tronAddresses: watchedOf(list, "tron"),
    solanaAddresses: watchedOf(list, "solana"),
    tonAddresses: watchedOf(list, "ton"),
    perpDexes: {
      ...list.perpDexes,
      // Ни одной отметки — перебор всех EVM-Адресов: безопасное умолчание,
      // при котором переезд средств не требует правки Списка.
      ...(marked.length === 0 ? {} : { addresses: marked.map((entry) => entry.address) }),
    },
  };
}

/**
 * Зерно Списка из файла конфигурации: с чего начинается свежий браузер.
 * Порядок семейств задан здесь, а не в файле, чтобы Список выглядел
 * одинаково независимо от того, как разложены поля конфигурации.
 */
export function watchlistFromConfig(config: Config): Watchlist {
  const perp = config.perpDexes?.addresses;
  const isPerp = (address: string): boolean =>
    perp !== undefined && perp.some((marked) => marked.toLowerCase() === address.toLowerCase());

  const entries: WatchedEntry[] = [];
  // Тождественность — та же, что отбивает повтор при заведении вручную.
  // Зерно из файла — единственный путь, минующий ту проверку, и повтор в нём
  // доезжает до Источников: деньги считаются дважды при чистой Полноте.
  const seen = new Set<string>();
  const take = (family: Family, addresses: WatchedAddress[] | undefined): void => {
    for (const entry of addresses ?? []) {
      const identity = `${family}:${addressIdentity(family, entry.address)}`;
      if (seen.has(identity)) {
        continue;
      }
      seen.add(identity);
      entries.push({
        family,
        address: entry.address,
        ...(entry.wallet === undefined ? {} : { wallet: entry.wallet }),
        ...(family === "evm" && isPerp(entry.address) ? { perp: true } : {}),
      });
    }
  };

  take("evm", config.evmAddresses);
  take("bitcoin", config.bitcoinAddresses);
  take("tron", config.tronAddresses);
  take("solana", config.solanaAddresses);
  take("ton", config.tonAddresses);

  // Адрес перп-декса, не объявленный среди EVM-Адресов, всё равно читается:
  // счёт на перп-дексе бывает привязан к Адресу, на котором он-чейн пусто.
  // Потерять его при переезде в браузер значило бы потерять деньги.
  for (const address of perp ?? []) {
    if (!entries.some((entry) => entry.family === "evm" && addressIdentity("evm", entry.address) === addressIdentity("evm", address))) {
      entries.push({ family: "evm", address, perp: true });
    }
  }

  return {
    entries,
    perpDexes: perpDexFlags(config.perpDexes),
  };
}

// ─────────── хранение ───────────

export function encodeWatchlist(list: Watchlist): string {
  return JSON.stringify(list);
}

/**
 * Разбор того, что лежало в хранилище. Записи, которые прочитать не удалось,
 * не выбрасываются молча: Адрес — это карта денег владельца, и тихая потеря
 * строки означала бы, что часть средств просто перестала считаться. Поэтому
 * они возвращаются отдельным списком, и о них есть кому сказать.
 *
 * undefined означает, что Списка здесь нет вовсе, — это не то же самое, что
 * пустой Список: в первом случае берётся зерно из файла, во втором владелец
 * действительно ничего не отслеживает.
 */
export function decodeWatchlist(raw: string): { list: Watchlist; dropped: string[] } | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (typeof parsed !== "object" || parsed === null || !Array.isArray((parsed as { entries?: unknown }).entries)) {
    return undefined;
  }

  const source = parsed as { entries: unknown[]; perpDexes?: Partial<Record<PerpDexId, unknown>> };
  const entries: WatchedEntry[] = [];
  const dropped: string[] = [];

  for (const item of source.entries) {
    const entry = item as Partial<WatchedEntry> | null;
    const family = FAMILIES.find((known) => known === entry?.family);
    if (entry === null || family === undefined || typeof entry.address !== "string") {
      dropped.push(describeDropped(item));
      continue;
    }
    entries.push({
      family,
      address: entry.address,
      ...(typeof entry.wallet === "string" ? { wallet: entry.wallet } : {}),
      ...(entry.perp === true ? { perp: true } : {}),
    });
  }

  return {
    list: {
      entries,
      perpDexes: perpDexFlags(source.perpDexes),
    },
    dropped,
  };
}

/** Чем подписать непрочитанную запись, чтобы владелец узнал, чего лишился. */
function describeDropped(item: unknown): string {
  const address = (item as { address?: unknown } | null)?.address;
  return typeof address === "string" ? address : JSON.stringify(item);
}

/**
 * Проставляет Холдингам актуальные ярлыки Кошельков из Списка.
 *
 * Нужно потому, что ярлык — это подпись Адреса, а не свойство средств
 * (CONTEXT.md, «Кошелёк»): переименование Кошелька не меняет ни одного
 * остатка, и заставлять владельца ждать нового Снимка ради подписи — значит
 * лишний раз ходить в сеть за тем, что уже известно.
 *
 * Сумма, количества и Полнота при этом не трогаются вовсе.
 */
export function relabel(snapshot: Snapshot, list: Watchlist): Snapshot {
  const labels = new Map<string, string | undefined>();
  for (const entry of list.entries) {
    labels.set(`${entry.family}:${addressIdentity(entry.family, entry.address)}`, entry.wallet);
  }

  const walletOf = (address: string): string | undefined => {
    for (const family of FAMILIES) {
      const label = labels.get(`${family}:${addressIdentity(family, address)}`);
      if (label !== undefined) {
        return label;
      }
    }
    return undefined;
  };

  return {
    ...snapshot,
    holdings: snapshot.holdings.map((holding) => {
      if (holding.address === undefined) {
        return holding;
      }
      const wallet = walletOf(holding.address);
      if (wallet === holding.wallet) {
        return holding;
      }
      const { wallet: _previous, ...rest } = holding;
      return wallet === undefined ? rest : { ...rest, wallet };
    }),
  };
}
