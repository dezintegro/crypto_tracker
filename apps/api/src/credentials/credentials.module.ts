import { Module } from "@nestjs/common";
import type { Transport } from "@crypto-tracker/domain/types";
import { BybitClient } from "../bybit/bybit.client";
import { NETWORK_TRANSPORT, networkTransport } from "../http/network.transport";
import { CredentialsCrypto } from "./credentials.crypto";
import { CredentialsService } from "./credentials.service";
import { CredentialsController } from "./credentials.controller";

/**
 * Хранение и проверка ключа площадки. Экспортирует CredentialsService,
 * чтобы сборка Снимка (тикет 05) читала ключ одним внедрением.
 */
@Module({
  controllers: [CredentialsController],
  providers: [
    // Явные фабрики: у обоих конструктор берёт значение параметром,
    // и Nest иначе пытался бы разрешить Buffer и Transport как провайдеры.
    { provide: NETWORK_TRANSPORT, useValue: networkTransport },
    { provide: CredentialsCrypto, useFactory: (): CredentialsCrypto => new CredentialsCrypto() },
    {
      provide: BybitClient,
      inject: [NETWORK_TRANSPORT],
      useFactory: (transport: Transport): BybitClient => new BybitClient(transport),
    },
    CredentialsService,
  ],
  exports: [CredentialsService, NETWORK_TRANSPORT],
})
export class CredentialsModule {}
