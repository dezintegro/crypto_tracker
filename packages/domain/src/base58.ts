import { sha256 } from "viem";

/**
 * Алфавит base58: из него намеренно выкинуты 0, O, I и l, поэтому регистр
 * в записи Адреса значащий и «нормализация» через toLowerCase его портит.
 */
const ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

export function decodeBase58(text: string): Uint8Array {
  let value = 0n;
  for (const char of text) {
    const digit = ALPHABET.indexOf(char);
    if (digit < 0) {
      throw new Error(`Символ «${char}» не входит в алфавит base58`);
    }
    value = value * 58n + BigInt(digit);
  }

  const bytes: number[] = [];
  while (value > 0n) {
    bytes.unshift(Number(value & 0xffn));
    value >>= 8n;
  }
  // Ведущий нулевой байт не имеет разрядов и записывается ведущей единицей.
  for (const char of text) {
    if (char !== "1") {
      break;
    }
    bytes.unshift(0);
  }
  return Uint8Array.from(bytes);
}

/**
 * Обратная запись: байты в base58. Нужна там, где адрес не разбирается,
 * а выводится — например, адрес ассоциированного токен-аккаунта в Solana.
 */
export function encodeBase58(bytes: Uint8Array): string {
  let value = 0n;
  for (const byte of bytes) {
    value = (value << 8n) | BigInt(byte);
  }

  let text = "";
  while (value > 0n) {
    text = ALPHABET[Number(value % 58n)] + text;
    value /= 58n;
  }
  // Ведущий нулевой байт разрядов не даёт и записывается ведущей единицей.
  for (const byte of bytes) {
    if (byte !== 0) {
      break;
    }
    text = `1${text}`;
  }
  return text;
}

/**
 * Разбирает запись base58check и возвращает полезную нагрузку без контрольной
 * суммы. Контрольная сумма — первые четыре байта двойного sha256 от нагрузки;
 * именно она превращает опечатку в Адресе в явную ошибку вместо чужого Адреса.
 */
export function decodeBase58Check(text: string): Uint8Array {
  const raw = decodeBase58(text);
  if (raw.length <= 4) {
    throw new Error(`Запись base58check слишком коротка: ${text}`);
  }

  const payload = raw.subarray(0, raw.length - 4);
  const checksum = raw.subarray(raw.length - 4);
  const expected = sha256(sha256(payload, "bytes"), "bytes").subarray(0, 4);

  for (let index = 0; index < 4; index += 1) {
    if (checksum[index] !== expected[index]) {
      throw new Error(`Контрольная сумма записи base58check не сходится: ${text}`);
    }
  }
  return payload;
}
