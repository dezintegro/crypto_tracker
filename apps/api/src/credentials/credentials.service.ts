import { BadRequestException, Injectable } from "@nestjs/common";
import { PrismaService } from "../prisma/prisma.service";
import { BybitClient, type BybitApiKeyInfo } from "../bybit/bybit.client";
import { markSourcesChanged } from "../watchlist/watchlist.service";
import { CredentialsCrypto } from "./credentials.crypto";

/** Пока единственная площадка. */
const EXCHANGE = "bybit";

/** Что кладут на сохранение: открытый ключ и секрет. */
export type BybitKeyInput = { key: string; secret: string };

/** Расшифрованные данные для внутреннего пользования (понадобятся тикету 05). */
export type BybitSecrets = { key: string; secret: string };

/**
 * Что можно отдавать наружу. Секрет сюда НЕ попадает никогда — ни ключ,
 * ни секрет. Права `readOnly`/без вывода гарантированы самим фактом
 * сохранения: ключ с другими правами до базы не доходит.
 */
export type CredentialsDescription =
  | { present: false }
  | {
      present: true;
      exchange: string;
      /** Инвариант хранилища: на запись и с правом вывода ключи не сохраняются. */
      permissions: { readOnly: true; canWithdraw: false };
      createdAt: Date;
      updatedAt: Date;
    };

@Injectable()
export class CredentialsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly crypto: CredentialsCrypto,
    private readonly bybit: BybitClient,
  ) {}

  /**
   * Сохраняет ключ Bybit. СНАЧАЛА проверяет права у самой биржи и только
   * потом шифрует и кладёт в базу: непроверенный ключ в базе — это ключ,
   * про который неизвестно, может ли он выводить средства.
   */
  async save(userId: string, input: BybitKeyInput): Promise<void> {
    const info = await this.bybit.queryApi({ apiKey: input.key, apiSecret: input.secret });
    rejectUnlessReadOnly(info);

    const keyCipher = this.crypto.encrypt(input.key);
    const secretCipher = this.crypto.encrypt(input.secret);
    await this.prisma.$transaction(async (tx) => {
      await tx.apiCredential.upsert({
        where: { userId_exchange: { userId, exchange: EXCHANGE } },
        create: { userId, exchange: EXCHANGE, keyCipher, secretCipher },
        update: { keyCipher, secretCipher },
      });
      // Подключённый ключ ДОБАВЛЯЕТ Источник: без него биржи нет в обходе
      // вовсе (`PortfolioConfigService.forUser`). Не отметить правку значило
      // бы показывать владельцу целый порог свежести Портфель без биржи,
      // которую он только что подключил. Отметка идёт в одной транзакции
      // с самой записью — порознь неудачная вторая оставила бы Снимок
      // «свежим» при уже изменившемся составе.
      //
      // Замена ключа на другой состав формально не меняет, но отличить это
      // стоило бы лишнего чтения: цена ошибки в эту сторону — один лишний
      // Снимок, в другую — Портфель без Источника.
      await markSourcesChanged(tx, userId);
    });
  }

  /**
   * Расшифровывает ключ и секрет для внутреннего пользования. Наружу это
   * не отдаётся: метод существует ради сборки Снимка, а не ради ответа
   * браузеру.
   */
  async read(userId: string): Promise<BybitSecrets | null> {
    const row = await this.prisma.apiCredential.findUnique({
      where: { userId_exchange: { userId, exchange: EXCHANGE } },
    });
    if (row === null) return null;
    return {
      key: this.crypto.decrypt(row.keyCipher),
      secret: this.crypto.decrypt(row.secretCipher),
    };
  }

  /** Факт наличия ключа и его права. Без секрета. */
  async describe(userId: string): Promise<CredentialsDescription> {
    const row = await this.prisma.apiCredential.findUnique({
      where: { userId_exchange: { userId, exchange: EXCHANGE } },
      select: { createdAt: true, updatedAt: true },
    });
    if (row === null) return { present: false };
    return {
      present: true,
      exchange: EXCHANGE,
      permissions: { readOnly: true, canWithdraw: false },
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }
}

/**
 * Ключ на запись (`readOnly !== 1`) или с правом вывода ("Withdraw"
 * в `permissions.Wallet`) отвергается с названной причиной. Право вывода —
 * это возможность увести средства владельца, а трекеру для чтения баланса
 * запись не нужна вовсе.
 */
function rejectUnlessReadOnly(info: BybitApiKeyInfo): void {
  if (info.readOnly !== 1) {
    throw new BadRequestException(
      "Ключ Bybit разрешает запись (readOnly !== 1). Нужен ключ только на чтение.",
    );
  }
  const wallet = info.permissions["Wallet"] ?? [];
  if (wallet.includes("Withdraw")) {
    throw new BadRequestException(
      "Ключ Bybit имеет право вывода средств (Withdraw в permissions.Wallet). Такой ключ не принимается.",
    );
  }
}
