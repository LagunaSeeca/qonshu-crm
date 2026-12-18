-- Which key results are the quarter's deliverables on the dashboard. Purely additive; none is chosen to start with.
ALTER TABLE "OkrKeyResult" ADD COLUMN "featured" BOOLEAN NOT NULL DEFAULT false;
