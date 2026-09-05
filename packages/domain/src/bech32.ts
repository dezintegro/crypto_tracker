/**
 * Разбор bech32 и bech32m — записи, в которой сегодня живёт большинство
 * Адресов Bitcoin. Нужен ровно для одного: отличить настоящий Адрес
 * от опечатки на входе, до того как её увидит узел.
 *
 * Своя реализация, а не зависимость: алгоритм — тридцать строк и пять
 * констант из BIP-173, а лишняя библиотека в сборке фронта стоит дороже.
 */

const CHARSET = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";

/** Порождающий многочлен BIP-173. От этих пяти чисел зависит вся проверка. */
const GENERATOR = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];

/**
 * Хвостовая константа отличает две записи: bech32 у нулевой версии свидетеля,
 * bech32m у первой и старше. Перепутать их нельзя — Адрес taproot в записи
 * bech32 это другой Адрес, а не тот же самый.
 */
export const BECH32 = 1;
export const BECH32M = 0x2bc830a3;

export type Bech32 = { hrp: string; data: number[]; encoding: number };

function polymod(values: number[]): number {
  let checksum = 1;
  for (const value of values) {
    const top = checksum >>> 25;
    checksum = ((checksum & 0x1ffffff) << 5) ^ value;
    for (let bit = 0; bit < 5; bit += 1) {
      if (((top >>> bit) & 1) !== 0) {
        checksum ^= GENERATOR[bit]!;
      }
    }
  }
  return checksum >>> 0;
}

function expandHrp(hrp: string): number[] {
  const high: number[] = [];
  const low: number[] = [];
  for (const character of hrp) {
    const code = character.charCodeAt(0);
    high.push(code >>> 5);
    low.push(code & 31);
  }
  return [...high, 0, ...low];
}

/**
 * Разбирает запись и проверяет её контрольную сумму. Возвращает undefined
 * на всём, что не является bech32: у вызывающего своё слово для причины.
 *
 * Смешанный регистр отвергается — так требует BIP-173. Регистр здесь
 * не косметика: он означает, что строка склеена из двух источников.
 */
export function decodeBech32(text: string): Bech32 | undefined {
  if (text !== text.toLowerCase() && text !== text.toUpperCase()) {
    return undefined;
  }
  const lower = text.toLowerCase();
  // Длина ограничена самим BIP-173: за этой границей контрольная сумма
  // перестаёт ловить ошибки, ради которых она и введена.
  if (lower.length < 8 || lower.length > 90) {
    return undefined;
  }

  const split = lower.lastIndexOf("1");
  if (split < 1 || split + 7 > lower.length) {
    return undefined;
  }

  const hrp = lower.slice(0, split);
  const data: number[] = [];
  for (const character of lower.slice(split + 1)) {
    const value = CHARSET.indexOf(character);
    if (value === -1) {
      return undefined;
    }
    data.push(value);
  }

  const encoding = polymod([...expandHrp(hrp), ...data]);
  if (encoding !== BECH32 && encoding !== BECH32M) {
    return undefined;
  }
  // Шесть последних символов — сама контрольная сумма, полезных данных в них нет.
  return { hrp, data: data.slice(0, -6), encoding };
}

/**
 * Переупаковка пятибитных групп в восьмибитные байты. Остаток должен быть
 * нулевым и короче байта: иначе в записи спрятаны биты, которых там быть
 * не должно.
 */
export function fromWords(words: number[]): Uint8Array | undefined {
  let accumulator = 0;
  let bits = 0;
  const bytes: number[] = [];
  for (const word of words) {
    if (word < 0 || word > 31) {
      return undefined;
    }
    accumulator = (accumulator << 5) | word;
    bits += 5;
    while (bits >= 8) {
      bits -= 8;
      bytes.push((accumulator >>> bits) & 0xff);
    }
  }
  if (bits >= 5 || ((accumulator << (8 - bits)) & 0xff) !== 0) {
    return undefined;
  }
  return Uint8Array.from(bytes);
}
