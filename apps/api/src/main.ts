import "reflect-metadata";
import { NestFactory } from "@nestjs/core";
import { AppModule } from "./app.module";
import { readEnv } from "./config/env";
import { UsersService } from "./users/users.service";

async function bootstrap(): Promise<void> {
  // Окружение читается до подъёма приложения: сервер, поднявшийся без ключа
  // шифрования или без токена, должен упасть сразу и с названной причиной.
  const env = readEnv();

  const app = await NestFactory.create(AppModule);
  // Владелец заводится на старте, а не миграцией: миграция не знает, был ли
  // он уже заведён другим экземпляром, и завела бы второго.
  await app.get(UsersService).ensureOwner();
  await app.listen(env.port, "0.0.0.0");
}

void bootstrap();
