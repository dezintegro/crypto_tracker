import { bybitSignString, bybitSignature } from "./signature";

/**
 * Контрольный пример из документации Bybit:
 * https://bybit-exchange.github.io/docs/v5/guide — timestamp 1658384314791,
 * apiKey XXXXXXXXXX, recvWindow 5000, queryString
 * category=option&symbol=BTC-29JUL22-25000-C. Документация приводит итоговую
 * подпись (410e0f38…72f30b), но САМ СЕКРЕТ в ней замаскирован ("XXXXXXXXXX"
 * и в тексте, и в примерах репозитория api-usage-examples). Проверено
 * перебором: ни один секрет из повторяющегося символа длины 1..128 не даёт
 * документированную подпись, то есть биржа считала её настоящим, не
 * раскрытым ключом. Воспроизвести число нельзя, поэтому по контрольному
 * примеру фиксируется ФОРМА подписываемой строки (её и проверяет биржа),
 * а сама подпись закрепляется на нашем известном секрете.
 */
describe("подпись Bybit V5", () => {
  const control = {
    timestamp: "1658384314791",
    apiKey: "XXXXXXXXXX",
    recvWindow: "5000",
    payload: "category=option&symbol=BTC-29JUL22-25000-C",
  };

  it("складывает подписываемую строку как timestamp+apiKey+recvWindow+payload без разделителей", () => {
    expect(bybitSignString(control)).toBe(
      "1658384314791XXXXXXXXXX5000category=option&symbol=BTC-29JUL22-25000-C",
    );
  });

  it("на известном секрете даёт закреплённую подпись, hex в нижнем регистре", () => {
    const signature = bybitSignature("crypto-tracker-test-secret", control);
    expect(signature).toBe(
      "9c1143d5844a802438a621327685e3553fd114624d3d95383c6b67082711fe71",
    );
    expect(signature).toBe(signature.toLowerCase());
  });

  it("для POST подписывает тело JSON той же формой", () => {
    const body = '{"category":"option"}';
    expect(bybitSignString({ ...control, payload: body })).toBe(
      `1658384314791XXXXXXXXXX5000${body}`,
    );
  });
});
