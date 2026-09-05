import { Controller, Get } from "@nestjs/common";

/**
 * Единственная точка, которая обязана отвечать всегда и ничего не знать
 * о предметной области: по ней компоуз понимает, что контейнер поднялся,
 * а не молча ждёт соединения с базой.
 */
@Controller("health")
export class HealthController {
  @Get()
  check(): { status: "ok" } {
    return { status: "ok" };
  }
}
