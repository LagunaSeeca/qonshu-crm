import type { OkrKeyResult, OkrUnit, PrismaClient } from "@prisma/client";
import { assertCan, ForbiddenError, NotFoundError, type SessionUser } from "@/lib/auth/guards";
import type { FiscalQuarter } from "@/lib/fiscal-quarter";
import { getMetric } from "@/lib/okr/metrics";
import {
  createKeyResult, createObjective, isManualMetric, listObjectives, updateKeyResult,
  type PartnerTotalsFetcher,
} from "./okrs";

// QUARTERLY DELIVERABLES ARE THE OKR KEY RESULTS SOMEBODY CHOSE (`featured`), EDITED AS ONE FLAT ROW. The dashboard form takes the
// objective as plain text; this file finds or creates the objective behind it and tidies up one that
// has been left empty. Permissions, company scoping and the closed-quarter rule all live in okrs.ts.

export type DeliverableInput = {
  objective: string;
  name: string;
  metric: string;
  /** Hand-entered rows only; an automatic metric brings its own. */
  unit?: OkrUnit;
  target: number;
  baseline?: number | null;
  /** Hand-entered rows only. */
  manualActual?: number | null;
};

const norm = (s: string) => s.trim().replace(/\s+/g, " ").toLocaleLowerCase("az");

async function objectiveIdFor(db: PrismaClient, user: SessionUser, fq: FiscalQuarter, name: string): Promise<string> {
  const existing = (await listObjectives(db, user, fq)).find((o) => norm(o.name) === norm(name));
  if (existing) return existing.id;
  return (await createObjective(db, user, { fiscalYear: fq.fy, quarter: fq.q, name })).id;
}

// Count and delete in one statement, so a key result added meanwhile is never cascaded away.
async function dropIfEmpty(db: PrismaClient, companyId: string, objectiveId: string): Promise<void> {
  await db.okrObjective.deleteMany({ where: { id: objectiveId, companyId, keyResults: { none: {} } } });
}

function assertKnownMetric(metric: string) {
  // Checked before an objective is created for the row, so a bad metric leaves nothing behind.
  if (!isManualMetric(metric) && !getMetric(metric)) throw new RangeError(`unknown metric: ${metric}`);
}

export async function createDeliverable(
  db: PrismaClient, user: SessionUser, fq: FiscalQuarter, input: DeliverableInput,
  opts: { partnerTotals?: PartnerTotalsFetcher } = {},
): Promise<OkrKeyResult> {
  assertCan(user, "manage_okrs");
  assertKnownMetric(input.metric);
  const manual = isManualMetric(input.metric);
  const objectiveId = await objectiveIdFor(db, user, fq, input.objective);
  const row = await createKeyResult(db, user, {
    objectiveId, name: input.name, metric: input.metric, target: input.target, baseline: input.baseline ?? null,
    featured: true, // added from the dashboard, so it belongs on the dashboard
    // LEVEL: "from 14 to 27" — start and target are both running totals.
    ...(manual ? { unit: input.unit ?? "COUNT", aggregation: "LEVEL" as const } : {}),
  }, opts);
  if (manual && input.manualActual != null) {
    return updateKeyResult(db, user, row.id, { manualActual: input.manualActual });
  }
  return row;
}

export async function updateDeliverable(
  db: PrismaClient, user: SessionUser, id: string, input: DeliverableInput,
): Promise<OkrKeyResult> {
  assertCan(user, "manage_okrs");
  if (!user.companyId) throw new ForbiddenError("no company context");
  const companyId = user.companyId;
  assertKnownMetric(input.metric);
  const row = await db.okrKeyResult.findFirst({ where: { id, companyId }, include: { objective: true } });
  if (!row) throw new NotFoundError("key result not found");

  const manual = isManualMetric(input.metric);
  const metricChanged = input.metric !== row.metric;
  // First, because it is the call that refuses a closed quarter.
  await updateKeyResult(db, user, id, {
    name: input.name, metric: input.metric, target: input.target,
    ...(input.baseline !== undefined ? { baseline: input.baseline } : {}),
    ...(manual ? { unit: input.unit ?? "COUNT" } : {}),
    ...(manual && metricChanged ? { aggregation: "LEVEL" as const } : {}),
    // A hand-entered figure outranks the live one, so it must go when the row becomes automatic.
    ...(manual ? { manualActual: input.manualActual } : metricChanged ? { manualActual: null } : {}),
  });

  if (norm(input.objective) !== norm(row.objective.name)) {
    const fq = { fy: row.objective.fiscalYear, q: row.objective.quarter as 1 | 2 | 3 | 4 };
    const objectiveId = await objectiveIdFor(db, user, fq, input.objective);
    const sortOrder = await db.okrKeyResult.count({ where: { objectiveId } });
    await db.okrKeyResult.updateMany({ where: { id, companyId }, data: { objectiveId, sortOrder } });
    await dropIfEmpty(db, companyId, row.objectiveId);
  }
  return db.okrKeyResult.findFirstOrThrow({ where: { id, companyId } });
}

/**
 * Choose which of a quarter's key results are its deliverables: exactly `ids`, nothing else.
 *
 * Allowed on a closed quarter too. It decides what the dashboard shows and changes no figure.
 */
export async function chooseDeliverables(
  db: PrismaClient, user: SessionUser, fq: FiscalQuarter, ids: string[],
): Promise<void> {
  assertCan(user, "manage_okrs");
  if (!user.companyId) throw new ForbiddenError("no company context");
  const inQuarter = { companyId: user.companyId, objective: { fiscalYear: fq.fy, quarter: fq.q } };
  const wanted = [...new Set(ids)];
  await db.$transaction(async (tx) => {
    const { count } = await tx.okrKeyResult.updateMany({ where: { ...inQuarter, id: { in: wanted } }, data: { featured: true } });
    if (count !== wanted.length) throw new NotFoundError("key result not found"); // rolls back
    await tx.okrKeyResult.updateMany({ where: { ...inQuarter, id: { notIn: wanted }, featured: true }, data: { featured: false } });
  });
}
