import { sha256 } from "viem";
import { decodeBase58, encodeBase58 } from "./base58";

/**
 * Вывод адреса ассоциированного токен-аккаунта (ATA) в Solana.
 *
 * Перечисление токен-аккаунтов владельца не используется: публичный узел
 * блокирует весь класс индексирующих запросов (getTokenAccountsByOwner,
 * getTokenAccountBalance, getTokenSupply, getProgramAccounts — все отвечают
 * HTTP 403). При фиксированном списке Активов (ADR-0002) перечисление и не
 * нужно: адрес токен-аккаунта выводится из Адреса владельца и mint по правилу,
 * а остаток читается открытым getMultipleAccounts.
 *
 * Считать это чистой арифметикой безопасно: ответ узла по выведенному адресу
 * несёт в себе owner и mint, и читалка сверяет их с тем, что спрашивала.
 * Ошибка вывода не может тихо влить в Портфель чужой остаток.
 *
 * Реализовано здесь, а не взято библиотекой, сознательно: @solana/addresses
 * стоит ~13 КБ gzip и требует WebCrypto (то есть secure context), @solana/kit
 * и @solana/web3.js — на порядок больше. Нужны ровно sha256 (уже есть в viem)
 * и проверка «точка не лежит на кривой ed25519».
 */

/** Программа ассоциированных токен-аккаунтов. Одна и та же для обоих стандартов. */
const ASSOCIATED_TOKEN_PROGRAM_ID = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL";

/**
 * Программа токена. Именно она — второй seed при выводе ATA, поэтому Актив
 * Token-2022, выведенный с классической программой, даёт валидный, но чужой
 * адрес: узел ответит успехом и value:null, и средства молча исчезнут из суммы.
 */
export const TOKEN_PROGRAM_IDS = {
  "spl-token": "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
  "spl-token-2022": "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb",
} as const;

/** Стандарт токена Solana. Совпадает с полем program в ответе узла. */
export type SolanaTokenStandard = keyof typeof TOKEN_PROGRAM_IDS;

/** Хвост, которым завершается прообраз хеша адреса, производного от программы. */
const PDA_MARKER = new TextEncoder().encode("ProgramDerivedAddress");

const P = (1n << 255n) - 19n;

/** d кривой ed25519: -121665/121666 по модулю p. */
const D = 37095705934669439343138083508754565189542113879843219016388785533085940283555n;

function powMod(base: bigint, exponent: bigint, modulus: bigint): bigint {
  let result = 1n;
  let value = base % modulus;
  let left = exponent;
  while (left > 0n) {
    if ((left & 1n) === 1n) {
      result = (result * value) % modulus;
    }
    value = (value * value) % modulus;
    left >>= 1n;
  }
  return result;
}

/** Квадратный корень из -1: им поправляется корень, взятый не той ветвью. */
const SQRT_MINUS_ONE = powMod(2n, (P - 1n) / 4n, P);

/**
 * Лежит ли сжатая точка на кривой ed25519. Адрес, производный от программы,
 * обязан НЕ лежать на ней: иначе у него нашёлся бы приватный ключ.
 *
 * Тридцать два байта — это y в little-endian, старший бит последнего байта —
 * знак x. Точка существует, если у уравнения x² = (y²−1)/(d·y²+1) есть решение.
 */
function isOnCurve(point: Uint8Array): boolean {
  let value = 0n;
  for (let index = 31; index >= 0; index -= 1) {
    value = (value << 8n) | BigInt(point[index]!);
  }
  const sign = (value >> 255n) & 1n;
  const y = value & ((1n << 255n) - 1n);
  // y вне поля — не запись точки вовсе.
  if (y >= P) {
    return false;
  }

  const ySquared = (y * y) % P;
  const u = (ySquared - 1n + P) % P;
  const v = (D * ySquared + 1n) % P;

  // x = u·v³·(u·v⁷)^((p−5)/8) — кандидат в корни для p ≡ 5 (mod 8).
  const v3 = (((v * v) % P) * v) % P;
  const v7 = (((v3 * v3) % P) * v) % P;
  let x = (((u * v3) % P) * powMod((u * v7) % P, (P - 5n) / 8n, P)) % P;

  const check = (((v * x) % P) * x) % P;
  if (check !== u) {
    if (check !== (P - u) % P) {
      return false;
    }
    x = (x * SQRT_MINUS_ONE) % P;
  }

  // Нулевой x с поднятым знаком — недопустимая запись, а не точка.
  return !(x === 0n && sign === 1n);
}

function concatBytes(parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const result = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    result.set(part, offset);
    offset += part.length;
  }
  return result;
}

/**
 * Адрес владельца или mint в виде тридцати двух сырых байт.
 *
 * Опечатка отсекается здесь, до запроса: узел отвечает на неразбираемый адрес
 * статусом 200 с ошибкой в теле, а не отказом транспорта, и наивная читалка
 * превратила бы нечитаемый Адрес в ноль Холдингов при формально полном Снимке.
 */
export function decodeSolanaAddress(address: string, what: string): Uint8Array {
  const bytes = decodeBase58(address.trim());
  if (bytes.length !== 32) {
    throw new Error(`${what} должен занимать 32 байта в записи base58: ${address}`);
  }
  return bytes;
}

/**
 * Адрес, производный от программы: первый по убыванию bump хеш от seed-ов,
 * не лежащий на кривой. Все составляющие — сырые байты, а не записи base58.
 */
function findProgramAddress(seeds: Uint8Array[], programId: Uint8Array): Uint8Array {
  for (let bump = 255; bump >= 0; bump -= 1) {
    const candidate = sha256(
      concatBytes([...seeds, Uint8Array.of(bump), programId, PDA_MARKER]),
      "bytes",
    );
    if (!isOnCurve(candidate)) {
      return candidate;
    }
  }
  // Практически недостижимо; молча вернуть что-нибудь нельзя.
  throw new Error("Адрес токен-аккаунта не выводится: все значения bump заняты");
}

/**
 * Адрес ассоциированного токен-аккаунта владельца для данного mint.
 *
 * Стандарт токена берётся из конфигурации Актива, а не угадывается: USDC
 * и USDT на Solana сегодня классические, но PYUSD и всё новое живёт
 * в Token-2022, и подмена программы даёт существующий чужой адрес.
 */
export function associatedTokenAddress(
  owner: string,
  mint: string,
  standard: SolanaTokenStandard,
): string {
  const tokenProgram = decodeSolanaAddress(
    TOKEN_PROGRAM_IDS[standard],
    "Адрес программы токена Solana",
  );
  return encodeBase58(
    findProgramAddress(
      [
        decodeSolanaAddress(owner, "Адрес в Solana"),
        tokenProgram,
        decodeSolanaAddress(mint, "Адрес mint в Solana"),
      ],
      decodeSolanaAddress(ASSOCIATED_TOKEN_PROGRAM_ID, "Адрес программы токен-аккаунтов"),
    ),
  );
}
