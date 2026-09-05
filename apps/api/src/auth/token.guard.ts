import { timingSafeEqual } from "node:crypto";
import {
  CanActivate,
  type ExecutionContext,
  Injectable,
  UnauthorizedException,
} from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { IS_PUBLIC } from "./public.decorator";
import { UsersService } from "../users/users.service";

/**
 * Настоящей аутентификации на этом этапе нет — есть один статический токен.
 * Изображать логин ради одного владельца значило бы написать регистрацию,
 * сброс пароля и сессии, которых никто не проверит. Но токен нужен сразу:
 * без него «доступ только с localhost» превращается в открытый порт
 * в тот день, когда сервер переедет на постоянный хост.
 */
@Injectable()
export class TokenGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly users: UsersService,
    private readonly expectedToken: string,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic === true) return true;

    const request = context.switchToHttp().getRequest<{
      headers: Record<string, string | string[] | undefined>;
      userId?: string;
    }>();

    const header = request.headers["authorization"];
    const presented = typeof header === "string" ? header.replace(/^Bearer\s+/i, "") : "";
    if (!sameSecret(presented, this.expectedToken)) {
      // Причина не называется: отличать «токена нет» от «токен не тот»
      // полезно только тому, кто его подбирает.
      throw new UnauthorizedException("Нужен токен доступа");
    }

    request.userId = await this.users.ownerId();
    return true;
  }
}

/**
 * Сравнение постоянного времени. Обычное сравнение строк заканчивается
 * на первом несовпавшем знаке, и по времени ответа токен подбирается
 * посимвольно.
 */
function sameSecret(presented: string, expected: string): boolean {
  const a = Buffer.from(presented);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}
