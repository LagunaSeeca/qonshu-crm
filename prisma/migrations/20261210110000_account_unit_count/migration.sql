-- Penetration rate on the Buildings list: "Account" gains "unitCount" (how many apartments the
-- partner system lists for the building) and "unitCountSyncedAt" (when that was last read).
--
-- ONLY THE INTEGER IS STORED. It is counted from a partner payload that also holds residents' names,
-- phone numbers and debts; none of that is ever written anywhere. NULL means "never counted".
--
-- PURELY ADDITIVE. Two nullable columns. Nothing is dropped, renamed or retyped: NO DATA LOSS and NO
-- BACKFILL (the columns fill on the first run of /api/cron/unit-counts or the owner's button).
--
-- SAFE TO APPLY BEFORE THE NEW CODE DEPLOYS: the running build names its columns and never reads or
-- writes these. LOCKING: ADD COLUMN with no default is catalog-only.
-- APPLY TO NEON'S UNPOOLED HOST (not the pgbouncer pooled host): Prisma's DDL advisory lock
-- breaks through pgbouncer.
-- ROLLBACK: ALTER TABLE "Account" DROP COLUMN "unitCount", DROP COLUMN "unitCountSyncedAt";
--
-- EXPLICIT BEGIN/COMMIT: Prisma Migrate does not wrap migration files in a transaction.

BEGIN;

-- AlterTable
ALTER TABLE "Account" ADD COLUMN     "unitCount" INTEGER,
ADD COLUMN     "unitCountSyncedAt" TIMESTAMP(3);

COMMIT;
