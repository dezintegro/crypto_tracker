import { decodeBase58Check } from "./base58";

/**
 * Адрес Tron в виде двадцати одного байта: префикс 41 и двадцать байт Адреса.
 * API принимает и base58, и такой hex и отвечает на них одинаково.
 *
 * Форма 0x... отвергается здесь и явно. TronGrid её принимает и отдаёт
 * HTTP 200 с пустым состоянием — то есть молчаливый ноль вместо ошибки.
 * Подставить её проще всего: в конфигурации уже лежит evmAddress ровно в этом
 * виде, да и сам TronGrid отдаёт получателей переводов именно так.
 */
export function tronAddressHex(address: string): string {
  const text = address.trim();

  if (/^0x[0-9a-fA-F]{40}$/.test(text)) {
    throw new Error(
      `Адрес Tron записан в форме 0x: ${text}. TronGrid принимает её и отвечает пустым ` +
        `состоянием, из-за чего средства выглядят как отсутствующие. Впишите Адрес ` +
        `в base58 (T...) либо в hex с префиксом 41`,
    );
  }

  // Регистр hex незначащий, в отличие от base58: здесь приведение безопасно.
  if (/^41[0-9a-fA-F]{40}$/.test(text)) {
    return text.toLowerCase();
  }

  const payload = decodeBase58Check(text);
  if (payload.length !== 21 || payload[0] !== 0x41) {
    throw new Error(`Адрес Tron должен начинаться с байта 41 и занимать 21 байт: ${text}`);
  }
  return Array.from(payload, (byte) => byte.toString(16).padStart(2, "0")).join("");
}
