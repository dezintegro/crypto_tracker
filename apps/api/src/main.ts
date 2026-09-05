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

  // Заголовок Authorization всегда вызывает предварительный запрос OPTIONS,
  // и без разрешения браузер зарежет обращение фронта ещё до сервера.
  // Разрешаются только поимённо названные источники: «всем можно» на сервере
  // с картой денег владельца удобным быть не должно.
  if (env.allowedOrigins.length > 0) {
    app.enableCors({
      origin: env.allowedOrigins,
      allowedHeaders: ["Authorization", "Content-Type"],
      methods: ["GET", "POST", "PATCH", "DELETE"],
    });
  }
  // Владелец заводится на старте, а не миграцией: миграция не знает, был ли
  // он уже заведён другим экземпляром, и завела бы второго.
  await app.get(UsersService).ensureOwner();
  await app.listen(env.port, "0.0.0.0");
}

void bootstrap();
