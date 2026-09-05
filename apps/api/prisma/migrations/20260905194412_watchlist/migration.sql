-- CreateTable
CREATE TABLE "watched_addresses" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "family" TEXT NOT NULL,
    "address" TEXT NOT NULL,
    "wallet" TEXT,
    "perp" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "deleted_at" TIMESTAMP(3),

    CONSTRAINT "watched_addresses_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "enabled_perp_dexes" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "dex" TEXT NOT NULL,

    CONSTRAINT "enabled_perp_dexes_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "watched_addresses_user_id_family_address_key" ON "watched_addresses"("user_id", "family", "address");

-- CreateIndex
CREATE UNIQUE INDEX "enabled_perp_dexes_user_id_dex_key" ON "enabled_perp_dexes"("user_id", "dex");

-- AddForeignKey
ALTER TABLE "watched_addresses" ADD CONSTRAINT "watched_addresses_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "enabled_perp_dexes" ADD CONSTRAINT "enabled_perp_dexes_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
