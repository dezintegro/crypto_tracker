import { Module } from "@nestjs/common";
import { AuthModule } from "./auth/auth.module";
import { CredentialsModule } from "./credentials/credentials.module";
import { HealthController } from "./health/health.controller";
import { MeController } from "./me/me.controller";
import { PortfolioModule } from "./portfolio/portfolio.module";
import { PrismaModule } from "./prisma/prisma.module";
import { UsersModule } from "./users/users.module";
import { WatchlistModule } from "./watchlist/watchlist.module";

@Module({
  imports: [
    PrismaModule,
    UsersModule,
    AuthModule,
    WatchlistModule,
    CredentialsModule,
    PortfolioModule,
  ],
  controllers: [HealthController, MeController],
})
export class AppModule {}
