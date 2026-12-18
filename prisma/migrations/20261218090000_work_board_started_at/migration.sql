-- Work board status. Purely additive: nullable columns, no row is touched.
-- Status is derived (done/completedAt, then startedAt), so no status column is added.
ALTER TABLE "Task" ADD COLUMN "startedAt" TIMESTAMP(3);
ALTER TABLE "AccountTask" ADD COLUMN "startedAt" TIMESTAMP(3);
ALTER TABLE "PlanEntry" ADD COLUMN "startedAt" TIMESTAMP(3);
ALTER TABLE "ProspectPlan" ADD COLUMN "startedAt" TIMESTAMP(3);
ALTER TABLE "ProspectPlan" ADD COLUMN "completedAt" TIMESTAMP(3);
