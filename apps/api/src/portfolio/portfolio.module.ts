import { Module } from "@nestjs/common";
import { CredentialsModule } from "../credentials/credentials.module";
import { WatchlistModule } from "../watchlist/watchlist.module";
import { PortfolioConfigService } from "./portfolio-config.service";
import { SnapshotService } from "./snapshot.service";
import { SnapshotStoreService } from "./snapshot-store.service";

@Module({
  imports: [WatchlistModule, CredentialsModule],
  providers: [PortfolioConfigService, SnapshotService, SnapshotStoreService],
  exports: [SnapshotService, SnapshotStoreService, PortfolioConfigService],
})
export class PortfolioModule {}
