-- Several people per CRM lead: "LeadAssignment" rows grant userId the same working access to leadId
-- that its owner has (edit, move stage, log activities). Lead.ownerId stays the one person in
-- charge and is never duplicated here, exactly as Account.accountManagerId relates to
-- AccountAssignment.
--
-- PURELY ADDITIVE. One new, empty table. Nothing is dropped, renamed or retyped: NO DATA LOSS and
-- NO BACKFILL (an existing lead simply has an owner and nobody else).
--
-- SAFE TO APPLY BEFORE THE NEW CODE DEPLOYS: the running build has never heard of the table. While
-- only the old build runs, rows cannot appear.
-- LOCKING: the foreign keys take a brief SHARE ROW EXCLUSIVE lock on "Company", "Lead" and "User";
-- the new table is empty, so there is nothing to validate.
-- APPLY TO NEON'S UNPOOLED HOST (not the pgbouncer pooled host): Prisma's DDL advisory lock
-- breaks through pgbouncer.
-- ROLLBACK: DROP TABLE "LeadAssignment";
--
-- EXPLICIT BEGIN/COMMIT: Prisma Migrate does not wrap migration files in a transaction.

BEGIN;

-- CreateTable
-- AUTHORIZATION INPUT: a row grants access, so both leadId and userId cascade. Deleting the lead or
-- the user removes the grant with it.
CREATE TABLE "LeadAssignment" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "leadId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LeadAssignment_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "LeadAssignment_userId_leadId_idx" ON "LeadAssignment"("userId", "leadId");

-- CreateIndex
CREATE UNIQUE INDEX "LeadAssignment_leadId_userId_key" ON "LeadAssignment"("leadId", "userId");

-- AddForeignKey
ALTER TABLE "LeadAssignment" ADD CONSTRAINT "LeadAssignment_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LeadAssignment" ADD CONSTRAINT "LeadAssignment_leadId_fkey" FOREIGN KEY ("leadId") REFERENCES "Lead"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LeadAssignment" ADD CONSTRAINT "LeadAssignment_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

COMMIT;
