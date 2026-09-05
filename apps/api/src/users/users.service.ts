import { Injectable } from "@nestjs/common";
import { PrismaService } from "../prisma/prisma.service";

/**
 * Пользователь в системе один. Сущность заведена заранее, но выдавать её
 * наружу как выбор нельзя: пока владелец один, «его» пользователь — это
 * первая строка таблицы, а не значение из конфигурации.
 */
@Injectable()
export class UsersService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Заводит владельца, если его ещё нет. Идемпотентно: повторный запуск
   * сида не должен создавать второго пользователя, иначе «первая строка»
   * перестанет быть определённой.
   */
  async ensureOwner(): Promise<{ id: string }> {
    const existing = await this.prisma.user.findFirst({ orderBy: { createdAt: "asc" } });
    if (existing !== null) return { id: existing.id };
    return this.prisma.user.create({ data: {}, select: { id: true } });
  }

  async ownerId(): Promise<string> {
    const owner = await this.prisma.user.findFirst({
      orderBy: { createdAt: "asc" },
      select: { id: true },
    });
    if (owner === null) {
      throw new Error("Владелец не заведён: выполните сид базы");
    }
    return owner.id;
  }
}
