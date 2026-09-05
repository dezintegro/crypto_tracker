import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { Injectable } from "@nestjs/common";
import { readCredentialsKey } from "../config/env";

/**
 * Прикладное шифрование учётных данных площадки. AES-256-GCM ключом
 * из окружения: дамп базы без этого ключа секрета не выдаёт.
 *
 * GCM выбран, а не CBC, ради встроенной аутентичности — порча шифротекста
 * тогда ломает расшифровку явной ошибкой, а не выдаёт правдоподобный мусор,
 * который уедет в подпись и вернётся с биржи как «подпись не сошлась».
 */

/** 12 байт — рекомендованная длина IV для GCM. */
const IV_LENGTH = 12;
/** Тег аутентичности GCM — всегда 16 байт. */
const TAG_LENGTH = 16;

@Injectable()
export class CredentialsCrypto {
  private readonly key: Buffer;

  constructor(key: Buffer = readCredentialsKey()) {
    this.key = key;
  }

  /**
   * Шифрует открытый текст. IV случайный на каждое шифрование, поэтому один
   * и тот же секрет даёт каждый раз разный шифротекст — по базе нельзя
   * увидеть, что два ключа совпадают. Формат `iv:tag:ciphertext`, все три
   * части в base64: тег хранится рядом, иначе расшифровать нечем.
   */
  encrypt(plaintext: string): string {
    const iv = randomBytes(IV_LENGTH);
    const cipher = createCipheriv("aes-256-gcm", this.key, iv);
    const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
    const tag = cipher.getAuthTag();
    return [iv.toString("base64"), tag.toString("base64"), ciphertext.toString("base64")].join(":");
  }

  /**
   * Расшифровывает. Испорченный или подменённый шифротекст роняет метод
   * ошибкой (проверкой тега либо разбором формата), а не возвращает тихо
   * неверный секрет.
   */
  decrypt(payload: string): string {
    const parts = payload.split(":");
    if (parts.length !== 3) {
      throw new Error("Шифротекст учётных данных имеет неверную форму");
    }
    const [ivB64, tagB64, cipherB64] = parts as [string, string, string];
    const iv = Buffer.from(ivB64, "base64");
    const tag = Buffer.from(tagB64, "base64");
    const ciphertext = Buffer.from(cipherB64, "base64");
    if (iv.length !== IV_LENGTH || tag.length !== TAG_LENGTH) {
      throw new Error("Шифротекст учётных данных повреждён: неверная длина IV или тега");
    }
    const decipher = createDecipheriv("aes-256-gcm", this.key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
  }
}
