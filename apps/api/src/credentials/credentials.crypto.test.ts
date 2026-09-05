import { CredentialsCrypto } from "./credentials.crypto";

/** Свой ключ, чтобы тест не зависел от окружения. 32 байта для AES-256. */
const KEY = Buffer.alloc(32, 7);

describe("шифрование учётных данных", () => {
  const crypto = new CredentialsCrypto(KEY);

  it("расшифровывает то же, что зашифровало", () => {
    const secret = "секретный-ключ-Bybit-42";
    expect(crypto.decrypt(crypto.encrypt(secret))).toBe(secret);
  });

  it("одинаковый открытый текст даёт разные шифротексты", () => {
    const plaintext = "один и тот же секрет";
    expect(crypto.encrypt(plaintext)).not.toBe(crypto.encrypt(plaintext));
  });

  it("порча шифротекста ломает расшифровку ошибкой, а не молча", () => {
    const encrypted = crypto.encrypt("секрет");
    const [iv, tag, cipher] = encrypted.split(":") as [string, string, string];
    // Меняем последний символ шифротекста — тег GCM это обязан заметить.
    const flipped = cipher.slice(0, -1) + (cipher.endsWith("A") ? "B" : "A");
    expect(() => crypto.decrypt([iv, tag, flipped].join(":"))).toThrow();
  });

  it("шифротекст неверной формы роняет расшифровку, а не возвращает мусор", () => {
    expect(() => crypto.decrypt("не-шифротекст")).toThrow(/форм/i);
  });

  it("чужой ключ расшифровать не может", () => {
    const encrypted = crypto.encrypt("секрет");
    const stranger = new CredentialsCrypto(Buffer.alloc(32, 9));
    expect(() => stranger.decrypt(encrypted)).toThrow();
  });
});
