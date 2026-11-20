import { Injectable } from "@nestjs/common";
import { withReference } from "@crypto-tracker/domain/assets";
import type { Config, NetworkConfig } from "@crypto-tracker/domain/types";
import { applyWatchlist, EMPTY_WATCHLIST } from "@crypto-tracker/domain/watchlist";
import { CredentialsService } from "../credentials/credentials.service";
import { WatchlistService } from "../watchlist/watchlist.service";

/**
 * Конфигурация сборки Снимка: справочные данные приложения плюс данные
 * владельца из базы.
 *
 * Собирается тем же кодом, что и на фронте: Список отслеживания превращается
 * в Config функцией домена, а не вторым правилом раскладки Адресов
 * по семействам. Второе правило означало бы, что сервер и браузер считают
 * Портфель по-разному.
 */
@Injectable()
export class PortfolioConfigService {
  constructor(
    private readonly watchlist: WatchlistService,
    private readonly credentials: CredentialsService,
  ) {}

  async forUser(userId: string): Promise<Config> {
    const config = await this.withoutCredentials(userId);

    // Ключ Bybit живёт только на сервере: подпись в браузере означала бы
    // секрет в браузере (ADR-0001). Нет ключа — Источника нет в списке вовсе,
    // и Полнота от этого не страдает.
    const bybit = await this.credentials.read(userId);
    return bybit === null
      ? config
      : { ...config, bybit: { apiKey: bybit.key, apiSecret: bybit.secret } };
  }

  /**
   * То же самое без ключей площадок. Нужна там, где секрет не при чём:
   * названия Источников при чтении истории, раскладка Адресов по семействам.
   * Расшифровывать секрет ради подписи значило бы доставать его на каждое
   * открытие истории — и ронять её всю, стоит ключу шифрования смениться.
   */
  async withoutCredentials(userId: string): Promise<Config> {
    const view = await this.watchlist.list(userId);

    // Справочные таблицы принадлежат приложению (ADR-0006): личных
    // переопределений на сервере нет вовсе, узел подменяется окружением.
    const base = withReference({}).config;
    const config = applyWatchlist(
      { ...base, networks: withNodeOverrides(base.networks) },
      {
        ...EMPTY_WATCHLIST,
        entries: view.entries.map((entry) => ({
          family: entry.family,
          address: entry.address,
          ...(entry.wallet === undefined ? {} : { wallet: entry.wallet }),
          ...(entry.perp ? { perp: true } : {}),
        })),
        // Флаги перп-дексов из Списка больше не читаются: площадки
        // включены справочником, как Сети (см. withReference).
      },
    );

    return config;
  }
}

/**
 * Свой узел вместо публичного: `RPC_URL_<ID СЕТИ>` в верхнем регистре.
 * Подмена остаётся возможной, но перестаёт быть молчаливой — она названа
 * именем Сети, а не спрятана в общей строке.
 */
function withNodeOverrides(networks: NetworkConfig[]): NetworkConfig[] {
  return networks.map((network) => {
    const override = process.env[`RPC_URL_${network.id.toUpperCase()}`];
    return override === undefined || override.trim() === ""
      ? network
      : { ...network, rpcUrl: override.trim() };
  });
}
