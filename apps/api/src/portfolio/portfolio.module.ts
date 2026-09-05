import { Module } from "@nestjs/common";
import { CredentialsModule } from "../credentials/credentials.module";
import { WatchlistModule } from "../watchlist/watchlist.module";
import { PortfolioConfigService } from "./portfolio-config.service";
import { SnapshotService } from "./snapshot.service";

@Module({
  imports: [WatchlistModule, CredentialsModule],
  providers: [PortfolioConfigService, SnapshotService],
  exports: [SnapshotService, PortfolioConfigService],
})
export class PortfolioModule {}
