import { Controller, Get } from "@nestjs/common";
import { Public } from "../auth/public.decorator";

/**
 * Единственная точка, которая обязана отвечать всегда и ничего не знать
 * о предметной области: по ней компоуз понимает, что контейнер поднялся,
 * а не молча ждёт соединения с базой. Открыта намеренно — токена у docker
 * нет, а знание «процесс жив» ничего о деньгах владельца не сообщает.
 */
@Controller("health")
export class HealthController {
  @Public()
  @Get()
  check(): { status: "ok" } {
    return { status: "ok" };
  }
}
