import { createParamDecorator, type ExecutionContext } from "@nestjs/common";

/** Идентификатор владельца, положенный охраной после проверки токена. */
export const CurrentUserId = createParamDecorator((_data: unknown, context: ExecutionContext) => {
  const request = context.switchToHttp().getRequest<{ userId?: string }>();
  if (request.userId === undefined) {
    throw new Error("Обработчик закрыт охраной, но идентификатор владельца не проставлен");
  }
  return request.userId;
});
