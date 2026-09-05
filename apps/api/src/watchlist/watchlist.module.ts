import { Module } from "@nestjs/common";
import { WatchlistController } from "./watchlist.controller";
import { WatchlistService } from "./watchlist.service";

/**
 * Сервис вывозится наружу: Списком пользуется не только его контроллер —
 * сборка Снимка спрашивает у него, чьи Адреса обходить.
 */
@Module({
  controllers: [WatchlistController],
  providers: [WatchlistService],
  exports: [WatchlistService],
})
export class WatchlistModule {}
