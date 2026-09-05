import { Module } from "@nestjs/common";
import { CredentialsModule } from "../credentials/credentials.module";
import { WatchlistModule } from "../watchlist/watchlist.module";
import { AttemptsController } from "./attempts.controller";
import { HistoryService } from "./history.service";
import { PortfolioConfigService } from "./portfolio-config.service";
import { SnapshotService } from "./snapshot.service";
import { SnapshotStoreService } from "./snapshot-store.service";
import { SnapshotsController } from "./snapshots.controller";

@Module({
  imports: [WatchlistModule, CredentialsModule],
  controllers: [SnapshotsController, AttemptsController],
  providers: [PortfolioConfigService, SnapshotService, SnapshotStoreService, HistoryService],
  exports: [SnapshotService, SnapshotStoreService, HistoryService, PortfolioConfigService],
})
export class PortfolioModule {}
