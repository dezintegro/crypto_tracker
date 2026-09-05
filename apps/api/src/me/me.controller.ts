import { Controller, Get } from "@nestjs/common";
import { CurrentUserId } from "../auth/current-user.decorator";

/** Кем сервер считает предъявителя токена. Нужна, чтобы проверить доступ. */
@Controller("me")
export class MeController {
  @Get()
  me(@CurrentUserId() userId: string): { userId: string } {
    return { userId };
  }
}
