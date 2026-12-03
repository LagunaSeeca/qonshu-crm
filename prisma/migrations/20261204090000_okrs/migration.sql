-- OKRs: quarterly objectives with weighted key results (company-wide in v1).
--
-- PURELY ADDITIVE. Two enums and two tables are new. NO existing table or column is touched, so
-- NO DATA LOSS and NO BACKFILL. The only references to existing tables are the new tables' own
-- foreign keys to "Company" (ON DELETE CASCADE, like every tenant table).
--
-- SAFE TO APPLY BEFORE THE NEW CODE DEPLOYS: the running build never queries these objects.
-- APPLY TO NEON'S UNPOOLED HOST (not the pgbouncer pooled host): Prisma's DDL advisory lock
-- breaks through pgbouncer.
-- ROLLBACK: DROP TABLE "OkrKeyResult"; DROP TABLE "OkrObjective"; DROP TYPE "OkrUnit";
-- DROP TYPE "OkrAggregation"; (discards only OKR data).
--
-- CHECK constraints are hand-appended (Prisma cannot express them) and documented in schema.prisma
-- on the fields they guard; a future `migrate dev` diff will not see them, so never regenerate
-- this file from a diff.
--
-- EXPLICIT BEGIN/COMMIT: Prisma Migrate does not wrap migration files in a transaction.

BEGIN;

-- CreateEnum
CREATE TYPE "OkrAggregation" AS ENUM ('SUM', 'MONTHLY_RATE', 'LEVEL');

-- CreateEnum
CREATE TYPE "OkrUnit" AS ENUM ('COUNT', 'PERCENT', 'MONEY');

-- CreateTable
CREATE TABLE "OkrObjective" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "fiscalYear" INTEGER NOT NULL,
    "quarter" INTEGER NOT NULL,
    "name" TEXT NOT NULL,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "OkrObjective_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OkrKeyResult" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "objectiveId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "metric" TEXT NOT NULL,
    "aggregation" "OkrAggregation" NOT NULL,
    "unit" "OkrUnit" NOT NULL,
    "money" BOOLEAN NOT NULL DEFAULT false,
    "target" DECIMAL(65,30) NOT NULL,
    "baseline" DECIMAL(65,30),
    "weight" INTEGER NOT NULL DEFAULT 0,
    "manualActual" DECIMAL(65,30),
    "manualActualAt" TIMESTAMP(3),
    "frozenActual" DECIMAL(65,30),
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "OkrKeyResult_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "OkrObjective_companyId_fiscalYear_quarter_idx" ON "OkrObjective"("companyId", "fiscalYear", "quarter");

-- CreateIndex
CREATE INDEX "OkrKeyResult_companyId_objectiveId_idx" ON "OkrKeyResult"("companyId", "objectiveId");

-- AddForeignKey
ALTER TABLE "OkrObjective" ADD CONSTRAINT "OkrObjective_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OkrKeyResult" ADD CONSTRAINT "OkrKeyResult_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OkrKeyResult" ADD CONSTRAINT "OkrKeyResult_objectiveId_fkey" FOREIGN KEY ("objectiveId") REFERENCES "OkrObjective"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- CHECK constraints (not modelled by Prisma; see schema.prisma comments)
ALTER TABLE "OkrObjective" ADD CONSTRAINT "OkrObjective_quarter_check" CHECK ("quarter" BETWEEN 1 AND 4);
ALTER TABLE "OkrKeyResult" ADD CONSTRAINT "OkrKeyResult_weight_check" CHECK ("weight" BETWEEN 0 AND 100);
ALTER TABLE "OkrKeyResult" ADD CONSTRAINT "OkrKeyResult_target_check" CHECK ("target" >= 0);

COMMIT;
