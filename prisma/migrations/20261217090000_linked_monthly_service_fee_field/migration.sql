-- "Contract value" custom field IS Account.monthlyServiceFee from now on (single source of truth).
-- 1) Backfill Account.monthlyServiceFee from the field value where it is NULL and the value is a
--    positive decimal string (regex guard first so bad strings never reach the cast).
-- 2) Delete those AccountFieldValue rows (the app reads/writes the account column for the linked field).
-- 3) Rename the defs "Contract value" -> "Monthly service fee" (template + teams), skipping any set that
--    already has a def with the new label (unique [teamId,label] / template app rule).
-- Idempotent. Data-changing: AccountFieldValue rows for the linked def are removed AFTER backfill.
-- ROLLBACK: rename labels back; values are not restored (re-create from Account.monthlyServiceFee).
-- APPLY TO NEON'S UNPOOLED HOST.

BEGIN;

UPDATE "Account" a
SET "monthlyServiceFee" = CAST(btrim(v."value") AS DECIMAL(65,30))
FROM "AccountFieldValue" v
JOIN "AccountFieldDef" d ON d."id" = v."fieldDefId"
WHERE v."accountId" = a."id"
  AND a."monthlyServiceFee" IS NULL
  AND lower(btrim(d."label")) IN ('contract value', 'monthly service fee')
  AND btrim(v."value") ~ '^[0-9]{1,12}(\.[0-9]{1,2})?$'
  AND btrim(v."value") ~ '[1-9]';

DELETE FROM "AccountFieldValue" v
USING "AccountFieldDef" d
WHERE d."id" = v."fieldDefId"
  AND lower(btrim(d."label")) IN ('contract value', 'monthly service fee');

UPDATE "AccountFieldDef" d
SET "label" = 'Monthly service fee'
WHERE lower(btrim(d."label")) = 'contract value'
  AND NOT EXISTS (
    SELECT 1 FROM "AccountFieldDef" o
    WHERE o."companyId" = d."companyId" AND o."teamId" IS NOT DISTINCT FROM d."teamId"
      AND o."id" <> d."id" AND o."label" = 'Monthly service fee'
  );

COMMIT;
