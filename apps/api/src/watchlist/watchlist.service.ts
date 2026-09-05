import { Injectable } from "@nestjs/common";
import type { Prisma, WatchedAddress } from "@prisma/client";
import {
  addressIdentity,
  checkAddress,
  FAMILIES,
  type Family,
} from "@crypto-tracker/domain/watchlist";
import { PrismaService } from "../prisma/prisma.service";
import { WatchlistRejected } from "./watchlist.errors";
import { PERP_DEXES, type AddInput, type ImportInput, type PerpDex, type PerpDexFlags } from "./watchlist.input";

/** Запись Списка так, как её видит владелец: домен плюс идентификатор строки. */
export type WatchlistItem = {
  id: string;
  family: Family;
  address: string;
  wallet?: string;
  perp: boolean;
};

export type WatchlistView = {
  entries: WatchlistItem[];
  perpDexes: PerpDexFlags;
};

/** Готовая к записи строка: Адрес уже проверен доменом. */
type Prepared = { family: Family; address: string; wallet: string | null; perp: boolean };

/**
 * Список отслеживания — данные владельца, и хозяин им база (ADR-0009).
 *
 * Сервис ничего не знает про HTTP: тем же вызовом Список читает сборка
 * Снимка, которой контроллеров не видно.
 */
@Injectable()
export class WatchlistService {
  constructor(private readonly prisma: PrismaService) {}

  async list(userId: string): Promise<WatchlistView> {
    const [rows, dexes] = await Promise.all([
      this.prisma.watchedAddress.findMany({
        // Удалённые не показываются, но и не исчезают: Снимки прошлых месяцев
        // ссылаются на них за подписью Кошелька.
        where: { userId, deletedAt: null },
        // Второй ключ обязателен: импорт заводит все строки одной транзакцией,
        // и отметка времени у них общая — без него порядок Списка менялся бы
        // от чтения к чтению, и владелец не находил бы Адрес там, где оставил.
        orderBy: [{ createdAt: "asc" }, { address: "asc" }],
      }),
      this.prisma.enabledPerpDex.findMany({ where: { userId } }),
    ]);

    const enabled = new Set(dexes.map((row) => row.dex));
    return {
      entries: rows.map(item),
      perpDexes: Object.fromEntries(
        PERP_DEXES.map((dex) => [dex, enabled.has(dex)]),
      ) as PerpDexFlags,
    };
  }

  /**
   * Заводит Адрес. Удалённый прежде — воскрешает той же строкой, а не заводит
   * второй: иначе один Кошелёк выглядел бы на графике двумя (ADR-0009).
   */
  async add(userId: string, input: AddInput): Promise<WatchlistItem> {
    const prepared = prepare(input);
    const known = await byIdentity(this.prisma, userId, prepared.family, prepared.address);

    if (known !== undefined && known.deletedAt === null) {
      throw new WatchlistRejected(
        "conflict",
        known.address === prepared.address
          ? "Этот Адрес уже в Списке"
          : `Этот Адрес уже в Списке — записан как ${known.address}`,
        prepared.address,
      );
    }

    const data = written(prepared);
    if (known !== undefined) {
      return item(await this.prisma.watchedAddress.update({ where: { id: known.id }, data }));
    }
    return item(
      await this.prisma.watchedAddress.create({ data: { userId, family: prepared.family, ...data } }),
    );
  }

  /**
   * Переименование Кошелька. Ярлык хранится один на Адрес, поэтому новое имя
   * применяется сразу ко всей истории — Снимки его не дублируют.
   */
  async rename(userId: string, id: string, wallet: string | undefined): Promise<WatchlistItem> {
    const changed = await this.prisma.watchedAddress.updateMany({
      // Владелец стоит в условии, а не проверяется потом: правка чужой строки
      // не должна зависеть от того, не забыли ли сверить её после чтения.
      where: { id, userId, deletedAt: null },
      data: { wallet: label(wallet) },
    });
    if (changed.count === 0) throw missing();
    return item(await this.read(userId, id));
  }

  /** Удаление мягкое: строка остаётся, из Списка и из опроса выпадает. */
  async remove(userId: string, id: string): Promise<void> {
    const changed = await this.prisma.watchedAddress.updateMany({
      where: { id, userId, deletedAt: null },
      data: { deletedAt: new Date() },
    });
    if (changed.count === 0) throw missing();
  }

  async setPerpDex(userId: string, dex: PerpDex, enabled: boolean): Promise<void> {
    if (!enabled) {
      await this.prisma.enabledPerpDex.deleteMany({ where: { userId, dex } });
      return;
    }
    // Включённый перп-декс — это наличие строки, а не значение в ней:
    // выключенный и никогда не включавшийся — одно и то же состояние.
    await this.prisma.enabledPerpDex.upsert({
      where: { userId_dex: { userId, dex } },
      create: { userId, dex },
      update: {},
    });
  }

  /**
   * Разовый импорт всего Списка: либо весь, либо ничего (ADR-0009).
   *
   * Адреса, которых во входящем Списке нет, мягко удаляются — импорт заменяет
   * Список, а не доклеивается к нему: при слиянии удалённый Адрес возвращался бы
   * при каждом нажатии, и интерфейс врал бы о том, что отслеживается.
   */
  async importAll(userId: string, input: ImportInput): Promise<WatchlistView> {
    // Проверка идёт до открытия транзакции: откатывать ещё нечего, а отказ
    // приезжает раньше, чем база вообще узнала о запросе.
    const prepared = input.entries.map(prepare);

    const seen = new Set<string>();
    for (const entry of prepared) {
      const identity = key(entry.family, entry.address);
      if (seen.has(identity)) {
        throw new WatchlistRejected(
          "invalid",
          `Адрес ${entry.address} назван во входящем Списке дважды`,
          entry.address,
        );
      }
      seen.add(identity);
    }

    await this.prisma.$transaction(async (tx) => {
      const rows = await tx.watchedAddress.findMany({ where: { userId } });
      const known = new Map(rows.map((row) => [key(family(row.family), row.address), row]));

      // Новые записи заводятся одной поездкой, а обновляются только те,
      // что и правда изменились. Транзакция здесь интерактивная, а её срок
      // ограничен: поездка на каждую из сотни Адресов упиралась бы в него
      // на неспешной базе, и владелец увидел бы отказ вместо импорта.
      // Повторный импорт того же Списка при этом не делает ни одной записи.
      const added: Array<{ userId: string; family: string } & Written> = [];
      for (const entry of prepared) {
        const row = known.get(key(entry.family, entry.address));
        const data = written(entry);
        if (row === undefined) {
          added.push({ userId, family: entry.family, ...data });
        } else if (differs(row, data)) {
          await tx.watchedAddress.update({ where: { id: row.id }, data });
        }
      }
      if (added.length > 0) await tx.watchedAddress.createMany({ data: added });

      const gone = rows.filter(
        (row) => row.deletedAt === null && !seen.has(key(family(row.family), row.address)),
      );
      if (gone.length > 0) {
        await tx.watchedAddress.updateMany({
          where: { id: { in: gone.map((row) => row.id) } },
          data: { deletedAt: new Date() },
        });
      }

      // Перп-дексы переписываются целиком по той же причине, что и Адреса:
      // импорт — это состояние Списка, а не поправка к нему.
      await tx.enabledPerpDex.deleteMany({ where: { userId } });
      const enabled = PERP_DEXES.filter((dex) => input.perpDexes[dex]);
      if (enabled.length > 0) {
        await tx.enabledPerpDex.createMany({ data: enabled.map((dex) => ({ userId, dex })) });
      }
    });

    return this.list(userId);
  }

  private async read(userId: string, id: string): Promise<WatchedAddress> {
    const row = await this.prisma.watchedAddress.findFirst({ where: { id, userId } });
    if (row === null) throw missing();
    return row;
  }
}

/**
 * Отказ «нет такого Адреса» одинаков и для несуществующего, и для чужого:
 * разные ответы рассказали бы предъявителю токена, что у соседа заведено.
 */
const missing = (): WatchlistRejected =>
  new WatchlistRejected("missing", "Такого Адреса в Списке нет");

function prepare(input: AddInput): Prepared {
  const check = checkAddress(input.family, input.address);
  if (!check.ok) {
    throw new WatchlistRejected("invalid", check.reason, input.address);
  }
  return {
    family: input.family,
    address: check.address,
    wallet: label(input.wallet),
    perp: input.perp === true,
  };
}

/**
 * Что ложится в строку при заведении и при воскрешении. Воскрешение принимает
 * запись такой, какой владелец вписал её сейчас: тождественность у неё та же,
 * а глазами он ищет ту форму, которую скопировал.
 */
/** Поля записи, которые задаёт Список: всё остальное принадлежит базе. */
type Written = { address: string; wallet: string | null; perp: boolean; deletedAt: null };

function written(entry: Prepared): Written {
  return { address: entry.address, wallet: entry.wallet, perp: entry.perp, deletedAt: null };
}

/**
 * Отличается ли сохранённая запись от той, что пришла в импорте. Адрес
 * сравнивается тоже: тождественность Адреса не зависит от регистра, а вот
 * записать его владелец мог иначе, и переписать написание надо.
 */
function differs(row: WatchedAddress, data: Written): boolean {
  return (
    row.address !== data.address ||
    row.wallet !== data.wallet ||
    row.perp !== data.perp ||
    row.deletedAt !== null
  );
}

/**
 * Ищет Адрес по тождественности, а не по строке.
 *
 * Уникальность базы ловит только совпадение записей, а один и тот же Адрес
 * пишется по-разному — регистр у EVM, base58 и hex у Tron, EQ/UQ у TON.
 * Без этого поиска повторно вписанный в другой форме Адрес завёл бы вторую
 * строку, и деньги на нём посчитались бы дважды.
 */
async function byIdentity(
  tx: Prisma.TransactionClient,
  userId: string,
  wanted: Family,
  address: string,
): Promise<WatchedAddress | undefined> {
  const identity = addressIdentity(wanted, address);
  const rows = await tx.watchedAddress.findMany({ where: { userId, family: wanted } });
  return rows.find((row) => addressIdentity(wanted, row.address) === identity);
}

const key = (wanted: Family, address: string): string =>
  `${wanted}:${addressIdentity(wanted, address)}`;

/** Пустой ярлык — это отсутствие подписи: пустая строка подписью не является. */
function label(wallet: string | undefined): string | null {
  const trimmed = wallet?.trim() ?? "";
  return trimmed === "" ? null : trimmed;
}

function family(stored: string): Family {
  const known = FAMILIES.find((candidate) => candidate === stored);
  if (known === undefined) {
    throw new Error(`В базе Адрес неизвестного семейства «${stored}»`);
  }
  return known;
}

function item(row: WatchedAddress): WatchlistItem {
  return {
    id: row.id,
    family: family(row.family),
    address: row.address,
    ...(row.wallet === null ? {} : { wallet: row.wallet }),
    perp: row.perp,
  };
}
