-- Partner Buildings list: "Account" gains "manualApartmentCount", the apartment count a sales manager
-- enters by hand (or that is carried over from the lead's Meeting Done figure) for buildings the
-- partner API gives no apartment count for.
--
-- PURELY ADDITIVE: one nullable column, no default, no backfill, NO DATA LOSS. Safe to apply before
-- the new code deploys (the running build never names it). ADD COLUMN with no default is catalog-only.
-- APPLY TO NEON'S UNPOOLED HOST (not the pgbouncer pooled host).
-- ROLLBACK: ALTER TABLE "Account" DROP COLUMN "manualApartmentCount";

BEGIN;

-- AlterTable
ALTER TABLE "Account" ADD COLUMN     "manualApartmentCount" INTEGER;

COMMIT;
