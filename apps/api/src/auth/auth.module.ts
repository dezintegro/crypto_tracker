import { Module } from "@nestjs/common";
import { APP_GUARD, Reflector } from "@nestjs/core";
import { TokenGuard } from "./token.guard";
import { UsersModule } from "../users/users.module";
import { UsersService } from "../users/users.service";

export const API_TOKEN = "API_TOKEN";

/**
 * Охрана включается глобально, а не навешивается на контроллеры: забыть
 * навесить легко, а цена забывчивости — открытый список Холдингов владельца.
 */
@Module({
  imports: [UsersModule],
  providers: [
    {
      provide: API_TOKEN,
      useFactory: (): string => {
        const token = process.env.API_TOKEN;
        if (token === undefined || token === "") {
          throw new Error("Не задана переменная окружения API_TOKEN");
        }
        return token;
      },
    },
    {
      provide: APP_GUARD,
      inject: [Reflector, UsersService, API_TOKEN],
      useFactory: (reflector: Reflector, users: UsersService, token: string): TokenGuard =>
        new TokenGuard(reflector, users, token),
    },
  ],
})
export class AuthModule {}
