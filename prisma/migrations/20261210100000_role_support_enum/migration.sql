-- Enum value for the SUPPORT role: company-wide staff who see and edit every building but never
-- see payments. This file is deliberately ONLY this statement, with no BEGIN/COMMIT and nothing
-- that USES the new value.
--
-- WHY: before PostgreSQL 12 `ALTER TYPE ... ADD VALUE` cannot run in a transaction block at all,
-- and on 12+ the new value cannot be USED until the transaction that added it commits ("unsafe use
-- of new value"). Same shape as 20261124090000_role_onboarding_account_demo_enums.
-- IF NOT EXISTS makes a re-run after a partial failure harmless.
--
-- PURELY ADDITIVE AND SAFE TO APPLY BEFORE THE NEW CODE DEPLOYS: no row holds the value until the
-- new code creates one. Do not create a SUPPORT user before the new code is live: the running build
-- does not know the role and refuses it everywhere.
-- ROLLBACK: Postgres cannot drop an enum value. An unused value is harmless; leave it.

-- AlterEnum
ALTER TYPE "Role" ADD VALUE IF NOT EXISTS 'SUPPORT' AFTER 'ONBOARDING';
