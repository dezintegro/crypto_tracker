-- CreateTable
CREATE TABLE "attempts" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "started_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finished_at" TIMESTAMP(3),
    "outcome" TEXT,
    "reason" TEXT,

    CONSTRAINT "attempts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "attempt_failures" (
    "id" TEXT NOT NULL,
    "attempt_id" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "subject" TEXT NOT NULL,
    "reason" TEXT NOT NULL,

    CONSTRAINT "attempt_failures_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "snapshots" (
    "id" TEXT NOT NULL,
    "attempt_id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "taken_at" TIMESTAMP(3) NOT NULL,
    "total_usd" DECIMAL NOT NULL,

    CONSTRAINT "snapshots_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "holdings" (
    "id" TEXT NOT NULL,
    "snapshot_id" TEXT NOT NULL,
    "source_id" TEXT NOT NULL,
    "source_kind" TEXT NOT NULL,
    "address" TEXT,
    "account" TEXT,
    "placement" TEXT,
    "asset_key" TEXT NOT NULL,
    "symbol" TEXT NOT NULL,
    "amount" DECIMAL NOT NULL,

    CONSTRAINT "holdings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "snapshot_prices" (
    "id" TEXT NOT NULL,
    "snapshot_id" TEXT NOT NULL,
    "asset_key" TEXT NOT NULL,
    "price_usd" DECIMAL NOT NULL,
    "origin" TEXT NOT NULL,

    CONSTRAINT "snapshot_prices_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "attempts_user_id_started_at_idx" ON "attempts"("user_id", "started_at");

-- CreateIndex
CREATE INDEX "attempt_failures_attempt_id_idx" ON "attempt_failures"("attempt_id");

-- CreateIndex
CREATE UNIQUE INDEX "snapshots_attempt_id_key" ON "snapshots"("attempt_id");

-- CreateIndex
CREATE INDEX "snapshots_user_id_taken_at_idx" ON "snapshots"("user_id", "taken_at");

-- CreateIndex
CREATE INDEX "holdings_snapshot_id_idx" ON "holdings"("snapshot_id");

-- CreateIndex
CREATE INDEX "holdings_asset_key_idx" ON "holdings"("asset_key");

-- CreateIndex
CREATE UNIQUE INDEX "snapshot_prices_snapshot_id_asset_key_key" ON "snapshot_prices"("snapshot_id", "asset_key");

-- AddForeignKey
ALTER TABLE "attempts" ADD CONSTRAINT "attempts_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attempt_failures" ADD CONSTRAINT "attempt_failures_attempt_id_fkey" FOREIGN KEY ("attempt_id") REFERENCES "attempts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "snapshots" ADD CONSTRAINT "snapshots_attempt_id_fkey" FOREIGN KEY ("attempt_id") REFERENCES "attempts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "snapshots" ADD CONSTRAINT "snapshots_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "holdings" ADD CONSTRAINT "holdings_snapshot_id_fkey" FOREIGN KEY ("snapshot_id") REFERENCES "snapshots"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "snapshot_prices" ADD CONSTRAINT "snapshot_prices_snapshot_id_fkey" FOREIGN KEY ("snapshot_id") REFERENCES "snapshots"("id") ON DELETE CASCADE ON UPDATE CASCADE;
