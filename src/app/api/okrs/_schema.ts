import { z } from "zod";
import { MANUAL_METRIC } from "@/lib/okr/metrics";
import { quarterOf, type FiscalQuarter } from "@/lib/fiscal-quarter";

export const Unit = z.enum(["COUNT", "PERCENT", "MONEY"]);
export const Aggregation = z.enum(["SUM", "MONTHLY_RATE", "LEVEL"]);

export const Fy = z.coerce.number().int().min(2000).max(2100);
export const Q = z.coerce.number().int().min(1).max(4).transform((n) => n as 1 | 2 | 3 | 4);

/** `?fy=&q=`, defaulting to the quarter we are in now when either is absent. */
export function quarterFromParams(sp: URLSearchParams, now = new Date()): FiscalQuarter {
  const fy = sp.get("fy");
  const q = sp.get("q");
  if (fy === null || q === null) return quarterOf(now);
  return { fy: Fy.parse(fy), q: Q.parse(q) };
}

// THE MANUAL SENTINEL IS MATCHED CASE-INSENSITIVELY. Clients send `"manual"`; the canonical stored
// value is `"MANUAL"` (the service normalises it). This predicate is only used to decide which
// BRANCH of the body schema applies, so it must agree with the service's own case-folding or an
// auto metric would be asked for a unit it takes from the catalogue.
export const isManualSentinel = (metric: string) => metric.trim().toUpperCase() === MANUAL_METRIC;

// `unit` / `aggregation` are REQUIRED FOR MANUAL AND MUST BE ABSENT-ABLE FOR AUTO, rather than
// required always. For an auto metric the service takes the triple from the catalogue and discards
// whatever was sent, so demanding them here would force a client to invent values that are then
// thrown away — and a client that invented the WRONG ones would have no way to tell. For a manual
// key result there is no catalogue entry to fall back on, so they are the only statement of what
// the number means and `superRefine` requires them.
const shape = {
  unit: Unit.optional(),
  aggregation: Aggregation.optional(),
  money: z.boolean().optional(),
};

function requireShapeForManual(
  v: { metric?: string; unit?: unknown; aggregation?: unknown },
  ctx: z.RefinementCtx,
) {
  if (v.metric === undefined || !isManualSentinel(v.metric)) return;
  for (const key of ["unit", "aggregation"] as const) {
    if (v[key] === undefined) {
      ctx.addIssue({ code: "custom", path: [key], message: `${key} is required for a MANUAL key result` });
    }
  }
}

export const CreateObjectiveBody = z.object({
  fiscalYear: Fy,
  quarter: Q,
  name: z.string().trim().min(1).max(200),
  sortOrder: z.number().int().optional(),
});

export const UpdateObjectiveBody = z.object({
  name: z.string().trim().min(1).max(200).optional(),
  sortOrder: z.number().int().optional(),
  /** A DESTINATION INDEX from the up/down buttons, not a sortOrder. The service renumbers. */
  position: z.number().int().min(0).optional(),
});

export const CreateKeyResultBody = z.object({
  objectiveId: z.string().min(1),
  name: z.string().trim().min(1).max(200),
  metric: z.string().trim().min(1).max(100),
  // The DB CHECK is target >= 0; rejecting it here keeps it a 400 rather than a P2000-shaped 500.
  target: z.number().finite().min(0),
  weight: z.number().int().min(0).max(100).optional(),
  baseline: z.number().finite().nullable().optional(),
  sortOrder: z.number().int().optional(),
  ...shape,
}).superRefine(requireShapeForManual);

export const UpdateKeyResultBody = z.object({
  name: z.string().trim().min(1).max(200).optional(),
  metric: z.string().trim().min(1).max(100).optional(),
  target: z.number().finite().min(0).optional(),
  baseline: z.number().finite().nullable().optional(),
  weight: z.number().int().min(0).max(100).optional(),
  featured: z.boolean().optional(),
  sortOrder: z.number().int().optional(),
  position: z.number().int().min(0).optional(),
  // NULLABLE, NOT MERELY OPTIONAL, and the two mean different things: `undefined` (key absent) is
  // "do not touch the manual actual", `null` is "CLEAR it back to no-data". Collapsing them would
  // make clearing unexpressible — which is exactly why the UI could not implement it.
  manualActual: z.number().finite().nullable().optional(),
  ...shape,
}).superRefine(requireShapeForManual);

export const CloseBody = z.object({ fy: Fy, q: Q });

/** One dashboard row: objective as text, and the aggregation is the service's to decide. */
export const DeliverableBody = z.object({
  objective: z.string().trim().min(1).max(200),
  name: z.string().trim().min(1).max(200),
  metric: z.string().trim().min(1).max(100),
  unit: Unit.optional(),
  target: z.number().finite().min(0),
  baseline: z.number().finite().nullable().optional(),
  manualActual: z.number().finite().nullable().optional(),
});
export const ChooseDeliverablesBody = z.object({ fiscalYear: Fy, quarter: Q, ids: z.array(z.string().min(1)).max(500) });
export const CreateDeliverableBody = DeliverableBody.extend({ fiscalYear: Fy, quarter: Q });
