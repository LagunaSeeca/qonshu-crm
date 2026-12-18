import { Prisma } from "@prisma/client";
import type { PrismaClient, ProspectPlan } from "@prisma/client";
import { z } from "zod";
import { ForbiddenError, NotFoundError, type SessionUser } from "@/lib/auth/guards";
import { planEntryScopeWhere, resolveAssignableOwner } from "./scope";
import { normalizeBuildingName } from "./building-claim";

// A PROSPECT PLAN — a salesperson's trip: "Bayil, 5-12 Dec", a name, an area, a date range, and the
// buildings they mean to visit (Prospect.planId). Sibling of prospects.ts and it holds the same
// three rules; read the header there for the reasoning.
//
//  1. SCOPE IS COMPOSED, NEVER SPREAD: `{ AND: [planEntryScopeWhere(user), ...filters] }`. A top-level
//     `OR` beside the scope FAILS OPEN (scope.ts:127-146). planEntryScopeWhere throws for PARTNER_VIEWER
//     and ONBOARDING, so those are refused for free. A plan is visible to exactly whoever sees its
//     buildings: a MEMBER their own, a COMPANY_ADMIN the team's, a SUPER_ADMIN the company's.
//  2. SINGLE-ROW ACCESS IS ONE SCOPED QUERY (`findFirst` with id inside the AND), never
//     findUnique-then-check (id-oracle note, account-tasks.ts:74-86). A real out-of-scope id and an
//     invented one throw the IDENTICAL NotFoundError.
//  3. DELETING A PLAN NEVER DELETES BUILDINGS. Prospect.planId is ON DELETE SET NULL, so they fall
//     back to the ungrouped register.

// REQUIRED HERE, NOT IN THE DATABASE. `name`, `startDate` and `endDate` are nullable columns on
// purpose (so the migration stayed additive and a dateless plan later needs no migration), which
// means the DB guarantees NOTHING about them. This schema is the only thing that does — do not
// assume a plan row has dates without it.
const optionalText = (max: number) => z.string().trim().max(max).nullish();

export const PlanBuildingSchema = z.object({
  buildingName: z.string().trim().min(1).max(120),
  // Falls back to the plan's areaName when omitted.
  area: z.string().trim().max(60).nullish(),
  address: optionalText(200),
  street: optionalText(200),
  contactName: optionalText(200),
  phone: optionalText(40),
  email: optionalText(200),
  notes: optionalText(2000),
  buildingType: z.enum(["BUSINESS", "RESIDENTIAL"]).nullish(),
  floors: z.number().int().min(0).max(500).nullish(),
  units: z.number().int().min(0).max(100000).nullish(),
  sourceUrl: optionalText(500),
  dueDate: z.coerce.date().nullish(),
});
export type PlanBuildingInput = z.input<typeof PlanBuildingSchema>;

const RANGE_MESSAGE = "endDate must not be before startDate";

export const CreatePlanSchema = z.object({
  name: z.string().trim().min(1).max(120),
  areaName: optionalText(60),
  startDate: z.coerce.date(),
  endDate: z.coerce.date(),
  notes: optionalText(2000),
  ownerId: z.string().min(1).optional(),
  buildings: z.array(PlanBuildingSchema).max(200).optional(),
}).refine((v) => v.endDate.getTime() >= v.startDate.getTime(), {
  message: RANGE_MESSAGE, path: ["endDate"],
});
export type CreatePlanInput = z.input<typeof CreatePlanSchema>;

export const UpdatePlanSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  areaName: optionalText(60),
  startDate: z.coerce.date().optional(),
  endDate: z.coerce.date().optional(),
  notes: optionalText(2000),
});
export type UpdatePlanInput = z.input<typeof UpdatePlanSchema>;

function blankToNull(v: string | null | undefined): string | null {
  return v === null || v === undefined || v.trim() === "" ? null : v.trim();
}

// THE ONE COMPOSITION. See rule 1; do not inline a spread at a call site.
function scopedWhere(
  user: SessionUser, filters: Prisma.ProspectPlanWhereInput[],
): Prisma.ProspectPlanWhereInput {
  const scope: Prisma.ProspectPlanWhereInput = planEntryScopeWhere(user);
  return { AND: [scope, ...filters.filter((f) => Object.keys(f).length > 0)] };
}

// A building the owner already holds (Prospect @@unique companyId+ownerId+buildingKey), or one named
// twice in the same request. Carries the NAMES so the plan form can point at them; mapped to a 409 in
// http.ts. Nothing has been written when it is thrown.
export class PlanBuildingsClashError extends Error {
  constructor(public readonly buildings: string[]) {
    super(`already in your register: ${buildings.join(", ")}`);
  }
}

export type ProspectPlanRow = ProspectPlan & { buildingCount: number; ownerName: string };

export async function listPlans(db: PrismaClient, user: SessionUser): Promise<ProspectPlanRow[]> {
  const rows = await db.prospectPlan.findMany({
    where: scopedWhere(user, []),
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    include: { _count: { select: { prospects: true } }, owner: { select: { name: true } } },
  });
  return rows.map(({ _count, owner, ...plan }) => ({
    ...plan, buildingCount: _count.prospects, ownerName: owner.name,
  }));
}

export async function createPlan(
  db: PrismaClient, user: SessionUser, input: CreatePlanInput,
): Promise<ProspectPlan & { buildingCount: number }> {
  const b = CreatePlanSchema.parse(input);
  // Owner decides team, team decides company — never the actor's own companyId (as createProspect).
  const { ownerId, teamId } = await resolveAssignableOwner(db, user, b.ownerId);
  const team = await db.team.findUnique({ where: { id: teamId }, select: { companyId: true } });
  if (!team) throw new NotFoundError("team not found");
  const companyId = team.companyId;
  if (user.companyId && user.role !== "SUPER_ADMIN" && companyId !== user.companyId) {
    throw new ForbiddenError("team is not in your company");
  }
  const areaName = blankToNull(b.areaName);

  // CLASHES FIRST, BY NAME. The unique index would reject the whole create anyway (P2002 -> bare 409);
  // checking up front lets the form say WHICH buildings. The index stays the race-proof backstop.
  const wanted = (b.buildings ?? []).map((x) => ({ name: x.buildingName.trim(), key: normalizeBuildingName(x.buildingName) }));
  if (wanted.length > 0) {
    const held = new Set((await db.prospect.findMany({
      where: { companyId, ownerId, buildingKey: { in: wanted.map((w) => w.key) } },
      select: { buildingKey: true },
    })).map((p) => p.buildingKey));
    const seen = new Set<string>();
    const clashing: string[] = [];
    for (const w of wanted) {
      if (held.has(w.key) || seen.has(w.key)) clashing.push(w.name);
      seen.add(w.key);
    }
    if (clashing.length > 0) throw new PlanBuildingsClashError([...new Set(clashing)]);
  }

  // ONE TRANSACTION: a half-made plan (plan, no buildings; or buildings, no plan) is impossible.
  // A building the owner already plans (@@unique companyId+ownerId+buildingKey) or a repeat inside
  // this request raises P2002, which rolls the plan back too and surfaces as a 409.
  //
  // FOLLOW-UP: these rows are inserted directly, mirroring createProspect's key derivation, because
  // createProspect takes no transaction client and rejects an empty area. Consolidate once it does.
  return db.$transaction(async (tx) => {
    const plan = await tx.prospectPlan.create({
      data: {
        companyId, teamId, ownerId, name: b.name, areaName,
        startDate: b.startDate, endDate: b.endDate, notes: blankToNull(b.notes),
      },
    });
    const buildings = b.buildings ?? [];
    for (const x of buildings) {
      const buildingKey = normalizeBuildingName(x.buildingName);
      if (!buildingKey) throw new ForbiddenError("building name is required");
      const area = blankToNull(x.area) ?? areaName ?? "";
      await tx.prospect.create({
        data: {
          companyId, teamId, ownerId, planId: plan.id,
          area, areaKey: normalizeBuildingName(area),
          buildingName: x.buildingName.trim(), buildingKey,
          address: blankToNull(x.address), street: blankToNull(x.street),
          contactName: blankToNull(x.contactName), phone: blankToNull(x.phone),
          email: blankToNull(x.email), notes: blankToNull(x.notes),
          buildingType: x.buildingType ?? null,
          floors: x.floors ?? null, units: x.units ?? null,
          sourceUrl: blankToNull(x.sourceUrl), dueDate: x.dueDate ?? null,
        },
      });
    }
    return { ...plan, buildingCount: buildings.length };
  });
}

export async function updatePlan(
  db: PrismaClient, user: SessionUser, id: string, input: UpdatePlanInput,
): Promise<ProspectPlan> {
  const b = UpdatePlanSchema.parse(input);
  const plan = await db.prospectPlan.findFirst({ where: scopedWhere(user, [{ id }]) });
  if (!plan) throw new NotFoundError("plan not in scope");
  // The range is checked against the MERGED values, so moving only one end cannot invert it.
  const start = b.startDate ?? plan.startDate;
  const end = b.endDate ?? plan.endDate;
  if (start && end && end.getTime() < start.getTime()) {
    throw new z.ZodError([{ code: "custom", message: RANGE_MESSAGE, path: ["endDate"] }]);
  }
  return db.prospectPlan.update({
    where: { id: plan.id },
    data: {
      ...(b.name !== undefined ? { name: b.name } : {}),
      ...(b.areaName !== undefined ? { areaName: blankToNull(b.areaName) } : {}),
      ...(b.startDate !== undefined ? { startDate: b.startDate } : {}),
      ...(b.endDate !== undefined ? { endDate: b.endDate } : {}),
      ...(b.notes !== undefined ? { notes: blankToNull(b.notes) } : {}),
    },
  });
}

export async function deletePlan(db: PrismaClient, user: SessionUser, id: string): Promise<void> {
  const plan = await db.prospectPlan.findFirst({ where: scopedWhere(user, [{ id }]), select: { id: true } });
  if (!plan) throw new NotFoundError("plan not in scope");
  // Buildings survive: the FK is SET NULL (rule 3).
  await db.prospectPlan.delete({ where: { id: plan.id } });
}
