/**
 * Канонизация Адреса в TON.
 *
 * Один и тот же Адрес в TON записывается тремя способами: сырым
 * `0:<64 hex>` и двумя дружелюбными — EQ... (bounceable) и UQ...
 * (non-bounceable). Это ОДИН Адрес: различается только флаг в первом байте,
 * а хеш внутри тот же, и toncenter отвечает на все три записи одинаково.
 *
 * Поэтому запись приводится к сырой форме до всякого запроса. Иначе Холдинг
 * легко задвоится без единой ошибки: владелец вписал Адрес в EQ-форме, а API
 * вернул его же в UQ-форме (address_book у toncenter так и делает — кошелькам
 * отдаёт UQ, контрактам EQ), и по строке это два разных ключа агрегации.
 */

/** Алфавит base64. Дружелюбная запись Адреса приходит в url-варианте (-_). */
const BASE64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

function decodeBase64(text: string, what: string): Uint8Array {
  const bytes: number[] = [];
  let buffer = 0;
  let bits = 0;

  for (const char of text) {
    if (char === "=") {
      break;
    }
    // Обе записи принимаются: url-вариант (-_) и классический (+/).
    const normalized = char === "-" ? "+" : char === "_" ? "/" : char;
    const digit = BASE64.indexOf(normalized);
    if (digit < 0) {
      throw new Error(`${what}: символ «${char}» не входит в алфавит base64`);
    }
    buffer = (buffer << 6) | digit;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((buffer >> bits) & 0xff);
    }
  }

  return Uint8Array.from(bytes);
}

/**
 * CRC16-XModem: полином 0x1021, начальное значение 0. Именно он замыкает
 * дружелюбную запись Адреса и превращает опечатку в явную ошибку вместо
 * чужого Адреса.
 */
function crc16(bytes: Uint8Array): number {
  let crc = 0;
  for (const byte of bytes) {
    crc ^= byte << 8;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc & 0x8000) === 0 ? (crc << 1) & 0xffff : ((crc << 1) ^ 0x1021) & 0xffff;
    }
  }
  return crc;
}

/** Флаг дружелюбной записи: адрес отвечает возвратом при неудачной доставке. */
const BOUNCEABLE = 0x11;
/** Тот же Адрес, записанный без возврата. Разница — только в этом флаге. */
const NON_BOUNCEABLE = 0x51;
/** Бит тестовой сети. Такой Адрес живёт не в mainnet и средств владельца не несёт. */
const TEST_ONLY = 0x80;

/**
 * Адрес в TON в канонической сырой форме `<workchain>:<64 hex в нижнем регистре>`.
 *
 * Принимаются сырая запись и обе дружелюбные. Форма 0x... отвергается явно:
 * в конфигурации рядом лежит evmAddress ровно в этом виде, и подставить его
 * по невнимательности проще всего.
 */
export function tonRawAddress(address: string, what: string): string {
  const text = address.trim();

  if (/^0x[0-9a-fA-F]{40}$/.test(text)) {
    throw new Error(
      `${what} записан в форме 0x: ${text}. Это EVM-Адрес, а TON не EVM-Сеть — ` +
        `впишите Адрес в TON сырой формой 0:<64 hex> либо дружелюбной (EQ... или UQ...)`,
    );
  }

  // Регистр hex незначащий, в отличие от дружелюбной записи.
  const raw = /^(-?\d{1,10}):([0-9a-fA-F]{64})$/.exec(text);
  if (raw !== null) {
    return `${raw[1]}:${raw[2]!.toLowerCase()}`;
  }

  const bytes = decodeBase64(text, what);
  if (bytes.length !== 36) {
    throw new Error(
      `${what} должен занимать 36 байт в дружелюбной записи, а занимает ${bytes.length}: ${text}`,
    );
  }

  const expected = crc16(bytes.subarray(0, 34));
  const actual = (bytes[34]! << 8) | bytes[35]!;
  if (expected !== actual) {
    throw new Error(`Контрольная сумма записи Адреса в TON не сходится: ${text}`);
  }

  const tag = bytes[0]!;
  if ((tag & TEST_ONLY) !== 0) {
    throw new Error(`${what} записан как адрес тестовой сети: ${text}`);
  }
  if (tag !== BOUNCEABLE && tag !== NON_BOUNCEABLE) {
    throw new Error(`${what} записан с неизвестным флагом 0x${tag.toString(16)}: ${text}`);
  }

  // Номер воркчейна — знаковый байт: у мастерчейна он -1, а не 255.
  const byte = bytes[1]!;
  const workchain = byte > 0x7f ? byte - 0x100 : byte;
  const hash = Array.from(bytes.subarray(2, 34), (value) => value.toString(16).padStart(2, "0"));

  return `${workchain}:${hash.join("")}`;
}
