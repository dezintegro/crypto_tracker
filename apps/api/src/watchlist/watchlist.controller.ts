import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  UseFilters,
} from "@nestjs/common";
import { CurrentUserId } from "../auth/current-user.decorator";
import { WatchlistRejectionFilter } from "./watchlist.errors";
import { parseAdd, parseImport, parseRename } from "./watchlist.input";
import { WatchlistService, type WatchlistItem, type WatchlistView } from "./watchlist.service";

/**
 * Список отслеживания правится по одному Адресу: полная замена ради
 * переименования Кошелька пересылала бы всю карту средств владельца.
 * Целиком он приезжает только разовым импортом из браузера.
 */
@Controller("watchlist")
@UseFilters(new WatchlistRejectionFilter())
export class WatchlistController {
  constructor(private readonly watchlist: WatchlistService) {}

  @Get()
  list(@CurrentUserId() userId: string): Promise<WatchlistView> {
    return this.watchlist.list(userId);
  }

  @Post()
  add(@CurrentUserId() userId: string, @Body() body: unknown): Promise<WatchlistItem> {
    return this.watchlist.add(userId, parseAdd(body));
  }

  /** Разовый импорт: весь Список одной транзакцией, либо весь, либо никак. */
  @Post("import")
  import(@CurrentUserId() userId: string, @Body() body: unknown): Promise<WatchlistView> {
    return this.watchlist.importAll(userId, parseImport(body));
  }

  @Patch(":id")
  rename(
    @CurrentUserId() userId: string,
    @Param("id") id: string,
    @Body() body: unknown,
  ): Promise<WatchlistItem> {
    return this.watchlist.rename(userId, id, parseRename(body));
  }

  @Delete(":id")
  @HttpCode(204)
  remove(@CurrentUserId() userId: string, @Param("id") id: string): Promise<void> {
    return this.watchlist.remove(userId, id);
  }
}
