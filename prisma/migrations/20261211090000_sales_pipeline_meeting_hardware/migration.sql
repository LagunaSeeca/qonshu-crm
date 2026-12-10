-- New sales pipeline: Contacted -> Meeting Done -> Negotiations -> Won / Lost, plus the meeting,
-- building-size and hardware-interest columns on "Lead". Additive columns + a data migration of
-- "Stage" rows and "Lead"."stageId". Explicit BEGIN/COMMIT (Prisma does not wrap migrations).

BEGIN;

ALTER TABLE "Stage" ADD COLUMN "requiresMeeting" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "Lead"
  ADD COLUMN "meetingAt" TIMESTAMP(3),
  ADD COLUMN "meetingNote" TEXT,
  ADD COLUMN "apartmentCount" INTEGER,
  ADD COLUMN "totalArea" DECIMAL(10,2),
  ADD COLUMN "wantsHardware" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "hwElevatorQty" INTEGER,
  ADD COLUMN "hwDoorQty" INTEGER,
  ADD COLUMN "hwParkingQty" INTEGER,
  ADD COLUMN "hardwareNote" TEXT;

-- DATA MIGRATION, per (companyId, teamId) pipeline; teamId NULL = the org template.
-- Old OPEN stages are bucketed by name (new/contacted -> 1, qualified/proposal -> 2,
-- negotiation(s) -> 3) and, for a renamed/custom stage, by position among the pipeline's OPEN
-- stages (first two -> 1, next two -> 2, rest -> 3). Leads are re-pointed to the bucket's target
-- stage BEFORE the obsolete stage rows are deleted, so "Lead"."stageId" never dangles.
-- Idempotent: a pipeline that already has an OPEN stage named 'Meeting Done' is skipped.
DO $$
DECLARE
  g RECORD;
  c_id TEXT; m_id TEXT; n_id TEXT;
BEGIN
  FOR g IN SELECT DISTINCT "companyId", "teamId" FROM "Stage" LOOP
    IF EXISTS (
      SELECT 1 FROM "Stage" s WHERE s."companyId" = g."companyId"
        AND s."teamId" IS NOT DISTINCT FROM g."teamId" AND s."type" = 'OPEN'
        AND lower(btrim(s."name")) = 'meeting done'
    ) THEN
      CONTINUE;
    END IF;

    CREATE TEMP TABLE _map ON COMMIT DROP AS
    SELECT s."id",
      CASE
        WHEN lower(btrim(s."name")) IN ('new', 'contacted') THEN 1
        WHEN lower(btrim(s."name")) IN ('qualified', 'proposal') THEN 2
        WHEN lower(btrim(s."name")) IN ('negotiation', 'negotiations') THEN 3
        WHEN row_number() OVER (ORDER BY s."order", s."createdAt", s."id") <= 2 THEN 1
        WHEN row_number() OVER (ORDER BY s."order", s."createdAt", s."id") <= 4 THEN 2
        ELSE 3
      END AS bucket,
      s."order" AS old_order, s."createdAt" AS created
    FROM "Stage" s
    WHERE s."companyId" = g."companyId" AND s."teamId" IS NOT DISTINCT FROM g."teamId"
      AND s."type" = 'OPEN';

    -- Contacted: keep the lowest-order bucket-1 stage (rename it); create one if none.
    SELECT "id" INTO c_id FROM _map WHERE bucket = 1 ORDER BY old_order, created, "id" LIMIT 1;
    IF c_id IS NULL THEN
      c_id := 'c' || substr(md5(random()::text || clock_timestamp()::text || g."companyId"), 1, 24);
      INSERT INTO "Stage" ("id","companyId","teamId","name","order","type","probability","requiresContact","requiresMeeting")
      VALUES (c_id, g."companyId", g."teamId", 'Contacted', 0, 'OPEN', 25, true, false);
    END IF;
    m_id := 'c' || substr(md5(random()::text || clock_timestamp()::text || c_id || 'm'), 1, 24);
    n_id := 'c' || substr(md5(random()::text || clock_timestamp()::text || c_id || 'n'), 1, 24);
    INSERT INTO "Stage" ("id","companyId","teamId","name","order","type","probability","requiresContact","requiresMeeting")
    VALUES (m_id, g."companyId", g."teamId", 'Meeting Done', 1, 'OPEN', 50, true, true),
           (n_id, g."companyId", g."teamId", 'Negotiations', 2, 'OPEN', 80, true, false);

    -- Re-point leads, then delete the obsolete OPEN stages (every old OPEN row except c_id).
    UPDATE "Lead" l SET "stageId" = CASE mp.bucket WHEN 1 THEN c_id WHEN 2 THEN m_id ELSE n_id END
    FROM _map mp WHERE l."stageId" = mp."id" AND mp."id" <> c_id;
    DELETE FROM "Stage" s USING _map mp WHERE s."id" = mp."id" AND mp."id" <> c_id;

    UPDATE "Stage" SET "name" = 'Contacted', "probability" = 25, "requiresContact" = true,
      "requiresMeeting" = false, "order" = 0 WHERE "id" = c_id;

    -- WON requires contact; LOST untouched. Terminal stages follow the three open ones.
    UPDATE "Stage" SET "requiresContact" = true
      WHERE "companyId" = g."companyId" AND "teamId" IS NOT DISTINCT FROM g."teamId" AND "type" = 'WON';
    UPDATE "Stage" t SET "order" = r.rn + 2
    FROM (
      SELECT s."id", row_number() OVER (ORDER BY CASE s."type" WHEN 'WON' THEN 0 ELSE 1 END, s."order", s."id") AS rn
      FROM "Stage" s
      WHERE s."companyId" = g."companyId" AND s."teamId" IS NOT DISTINCT FROM g."teamId"
        AND s."type" <> 'OPEN'
    ) r WHERE t."id" = r."id";

    DROP TABLE _map;
  END LOOP;
END $$;

COMMIT;
