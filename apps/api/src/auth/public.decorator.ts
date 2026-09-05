import { SetMetadata } from "@nestjs/common";

export const IS_PUBLIC = "isPublic";

/**
 * Открытая точка. Отмечать приходится явно, потому что охрана включена
 * глобально: забытая охрана отдаёт карту денег владельца, забытая пометка
 * лишь мешает проверке здоровья контейнера.
 */
export const Public = (): MethodDecorator & ClassDecorator => SetMetadata(IS_PUBLIC, true);
