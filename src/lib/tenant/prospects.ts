import { Prisma } from "@prisma/client";
import type {
  PrismaClient, Prospect, ProspectAttempt, ProspectBuildingType, ProspectChannel, ProspectOutcome,
} from "@prisma/client";
import { ForbiddenError, NotFoundError, isAdmin, type SessionUser } from "@/lib/auth/guards";
import { planEntryScopeWhere, resolveAssignableOwner } from "./scope";
import { normalizeBuildingName } from "./building-claim";
import { bakuToInstant } from "@/lib/baku-time";
import { ContactRequiredError, createLeadInTx, type ContactField, type NextActivityInput } from "./leads";

// THE BUILDING PLANNING REGISTER — what a salesperson works through BEFORE anything is a lead.
//
// A Prospect is a building somebody intends to approach: an area ("Bayil"), a building name, and a
// log of outreach attempts. It is NOT a lead and it claims NOTHING: two colleagues may both plan
// the same tower, because duplicate effort is a fact of this business and hiding it is worse than
// surfacing it. The moment one of them actually gets somewhere, `promoteProspect` turns the row
// into a Lead — and THAT is where the one-building-one-team claim bites, through the existing
// building-claim machinery inside createLeadInTx.
//
// THREE RULES THIS MODULE EXISTS TO HOLD:
//
//  1. SCOPE IS COMPOSED, NEVER SPREAD. Every query is `{ AND: [planEntryScopeWhere(user), ...filters] }`.
//     See the composition rule at scope.ts:127-146: a top-level `OR` (or a clobbered `AND`) beside
//     a scope object does not narrow the query, it FAILS OPEN and returns the whole team. Because
//     the scope comes from `planEntryScopeWhere`, PARTNER_VIEWER and ONBOARDING are refused for free —
//     that function throws for both, and the planning register is as much "the CRM" as the board.
//
//  2. STATUS IS COMPUTED, NEVER STORED. There is deliberately no status column (schema.prisma:851).
//     No attempts -> Planned; otherwise the latest attempt's outcome; promoted -> Promoted. A
//     stored copy would be a second source of truth that drifts the first time an attempt is
//     deleted.
//
//  3. SINGLE-ROW ACCESS IS ONE SCOPED QUERY. `findFirst({ where: { AND: [scope, { id }] } })`, never
//     findUnique-then-check: see the id-oracle note at account-tasks.ts:74-86. A real out-of-scope
//     id and an invented one must produce the IDENTICAL refusal, or the difference between them is
//     a probe over every colleague's planning register.

// A transaction client: what $transaction's callback hands us. Deliberately NOT PrismaClient —
// createLeadInTx's claim guard throws if it is given a full client, because the advisory lock
// would commit (and release) before the write it is meant to serialise.
type Tx = Omit<PrismaClient, "$connect" | "$disconnect" | "$on" | "$transaction" | "$use" | "$extends">;

// What the register shows in the status column. The two string literals cannot collide with a
// ProspectOutcome member because the enum is SCREAMING_SNAKE.
export type ProspectStatus = "Planned" | "Promoted" | ProspectOutcome;

const OUTCOME_LABEL: Record<ProspectOutcome, string> = {
  NO_ANSWER: "No answer",
  REACHED: "Reached",
  CALL_BACK: "Call back",
  MEETING_ARRANGED: "Meeting arranged",
  NOT_INTERESTED: "Not interested",
  WRONG_CONTACT: "Wrong contact",
};

export function prospectStatusLabel(status: ProspectStatus): string {
  if (status === "Planned" || status === "Promoted") return status;
  return OUTCOME_LABEL[status];
}

// WHAT A DUPLICATE WARNING IS ALLOWED TO SAY. The three variants differ for the same reason
// claimMessage in building-claim.ts differs: exactly one of the two read scopes was opened.
//
//   colleague  another user's UNPROMOTED prospect on the same building. Their NAME ONLY. A
//              prospect is private planning work — the register itself is owner-scoped — so the
//              warning says "somebody else is on this" and nothing whatsoever about their row.
//   lead       a Lead holds the key. Owner name, team name AND the lead id, because CRM lead reads
//              are company-wide now (leadReadScopeWhere) and /crm/<id> is already openable by
//              everyone this warning reaches. Withholding a link to a page the person can open
//              protects nothing.
//   account    an Account holds the key. Name and team, NO id and NO link. accountScopeWhere was
//              NOT opened: accounts carry residents' data, payments and settlements, so a
//              non-holder learns WHOM TO TALK TO and not one field from inside the record.
//
// NEVER ADD A FIELD HERE without re-reading claimMessage. "It would be handy in the UI" is how an
// account id ends up on the wire.
export type DuplicateWarning =
  | { kind: "colleague"; holderName: string }
  | { kind: "lead"; holderName: string; teamName: string; leadId: string }
  | { kind: "account"; holderName: string; teamName: string };

export type ProspectRow = {
  id: string;
  area: string;
  areaKey: string;
  buildingName: string;
  buildingKey: string;
  address: string | null;
  contactName: string | null;
  phone: string | null;
  email: string | null;
  notes: string | null;
  buildingType: ProspectBuildingType | null;
  street: string | null;
  floors: number | null;
  units: number | null;
  sourceUrl: string | null;
  // The contact/visit-by date, stored as the END of the chosen Baku day.
  dueDate: Date | null;
  // OVERDUE IS COMPUTED here at read time (not promoted and dueDate < now), never stored.
  overdue: boolean;
  planId: string | null;
  planName: string | null;
  ownerId: string;
  ownerName: string;
  teamId: string;
  status: ProspectStatus;
  statusLabel: string;
  attemptCount: number;
  lastAttemptAt: Date | null;
  promotedLeadId: string | null;
  promotedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  warnings: DuplicateWarning[];
};

// The register is read AREA BY AREA, because that is how the work is planned: a morning is spent
// in Bayil, not on seven buildings scattered across the city. `areaKey` is the grouping identity,
// so "Bayil", "bayil" and "Bayıl" land in ONE group.
export type ProspectGroup = { areaKey: string; area: string; prospects: ProspectRow[] };

// BLANK MEANS EMPTY AFTER TRIM, matching leads.ts: "   " passes a zod `.min(1)` and is
// indistinguishable from no contact at all.
function isBlank(v: string | null | undefined): boolean {
  return v === null || v === undefined || v.trim() === "";
}

function blankToNull(v: string | null | undefined): string | null {
  return isBlank(v) ? null : (v as string).trim();
}

// THE ONE COMPOSITION. See rule 1 at the top of this file; do not inline a spread at a call site.
function scopedWhere(
  user: SessionUser, filters: Prisma.ProspectWhereInput[],
): Prisma.ProspectWhereInput {
  // PlanEntryScope is { companyId, teamId?, ownerId? } and Prospect carries all three columns with
  // the same meaning, which is why the PERSONAL-ROW scope is the right one here: a prospect belongs
  // to exactly the person planning it and there is no such thing as a prospect assignment. It is
  // NOT the lead scope, which also admits the people assigned to a lead.
  const scope: Prisma.ProspectWhereInput = planEntryScopeWhere(user);
  return { AND: [scope, ...filters.filter((f) => Object.keys(f).length > 0)] };
}

// The company the ACTOR is scoped to. Read off the scope rather than off the session so the
// fail-closed checks in planEntryScopeWhere (no company, no team, refused role) all run first.
function scopeCompanyId(user: SessionUser): string {
  return planEntryScopeWhere(user).companyId;
}

type AttemptSummary = Pick<ProspectAttempt, "channel" | "outcome" | "note" | "occurredAt" | "authorId">;

const ATTEMPT_ORDER: Prisma.ProspectAttemptOrderByWithRelationInput[] = [
  { occurredAt: "desc" },
  // Tie-break, and it is load-bearing: two attempts logged with the same `occurredAt` (the common
  // case when a day's calls are all back-filled to the same morning) would otherwise make the
  // computed status depend on row order, i.e. on nothing.
  { createdAt: "desc" },
];

// Rule 2: the status is derived here and nowhere else.
function computeStatus(
  row: { promotedLeadId: string | null }, latest: { outcome: ProspectOutcome } | undefined,
): ProspectStatus {
  // PROMOTED WINS. A promoted building's last attempt may well have been NO_ANSWER; what matters
  // is that the row has graduated and is now history.
  if (row.promotedLeadId) return "Promoted";
  if (!latest) return "Planned";
  return latest.outcome;
}

const ROW_SELECT = {
  id: true, area: true, areaKey: true, buildingName: true, buildingKey: true,
  address: true, contactName: true, phone: true, email: true, notes: true,
  buildingType: true, street: true, floors: true, units: true, sourceUrl: true, dueDate: true,
  planId: true, plan: { select: { name: true } },
  ownerId: true, teamId: true, companyId: true,
  promotedLeadId: true, promotedAt: true, createdAt: true, updatedAt: true,
  owner: { select: { name: true } },
  attempts: {
    orderBy: ATTEMPT_ORDER, take: 1,
    select: { channel: true, outcome: true, note: true, occurredAt: true, authorId: true },
  },
  _count: { select: { attempts: true } },
} satisfies Prisma.ProspectSelect;

type SelectedRow = Prisma.ProspectGetPayload<{ select: typeof ROW_SELECT }>;

function toRow(row: SelectedRow, warnings: DuplicateWarning[]): ProspectRow {
  const latest = row.attempts[0];
  const status = computeStatus(row, latest);
  return {
    id: row.id, area: row.area, areaKey: row.areaKey,
    buildingName: row.buildingName, buildingKey: row.buildingKey,
    address: row.address, contactName: row.contactName, phone: row.phone,
    email: row.email, notes: row.notes,
    buildingType: row.buildingType, street: row.street, floors: row.floors, units: row.units,
    sourceUrl: row.sourceUrl, dueDate: row.dueDate,
    overdue: !row.promotedLeadId && row.dueDate !== null && row.dueDate.getTime() < Date.now(),
    planId: row.planId, planName: row.plan?.name ?? null,
    ownerId: row.ownerId, ownerName: row.owner.name, teamId: row.teamId,
    status, statusLabel: prospectStatusLabel(status),
    attemptCount: row._count.attempts,
    lastAttemptAt: latest?.occurredAt ?? null,
    promotedLeadId: row.promotedLeadId, promotedAt: row.promotedAt,
    createdAt: row.createdAt, updatedAt: row.updatedAt,
    warnings,
  };
}

// One row of the UNION below: a CRM record that holds one of the caller's building keys.
type HolderRow = {
  kind: "lead" | "account"; key: string; recordId: string; holderName: string; teamName: string;
};

type WarningMaps = {
  colleagues: Map<string, { ownerId: string; name: string }[]>;
  holders: Map<string, HolderRow[]>;
};

// DUPLICATE WARNINGS: AT MOST TWO QUERIES FOR THE WHOLE PAGE, and never one per row.
//
// This is the central feature of the register — duplicate effort is ALLOWED by design, so the
// warning is the only thing that makes it visible, and an unreliable warning is worse than none.
// The naive shape is three lookups per prospect (colleague, lead, account); on a 60-building area
// that is 180 round trips and the feature gets quietly disabled by whoever notices. So:
//
//   QUERY 1  every unpromoted prospect in the company holding one of these keys.
//   QUERY 2  ONE raw UNION ALL over Lead and Account. Prisma has no cross-model OR, and the
//            alternative is a query each — which would make three in total and blow the budget.
//
// THE `IN` LIST IS BOUNDED BY THE CALLER'S OWN KEYS. It is built from the rows the scoped read has
// already returned, so its size is the page size and its contents are facts the caller already
// knows. It is never built from a client-supplied list, which would turn this into an oracle:
// "does anyone hold <building I am curious about>" answered for free.
//
// Returns the raw material keyed by buildingKey; the per-row filtering of "another user's" happens
// in warningsFor, because "another" means another user than the ROW's owner, not than the actor (a
// team admin reads two teammates' rows and each must warn about the other).
async function loadDuplicateWarnings(
  db: PrismaClient, companyId: string, keys: string[],
): Promise<WarningMaps> {
  const colleagues = new Map<string, { ownerId: string; name: string }[]>();
  const holders = new Map<string, HolderRow[]>();
  // Zero keys, zero queries. An empty `in: []` matches nothing in Postgres, so this is an
  // optimisation and not a correctness fix — but an empty register is the common case on day one.
  if (keys.length === 0) return { colleagues, holders };

  const others = await db.prospect.findMany({
    // Company-wide ON PURPOSE, and it is the one deliberately unscoped read in this file: the whole
    // point is to reveal that a colleague OUTSIDE the caller's scope is on the same building. What
    // it is allowed to SAY is the control — a name, nothing else (see DuplicateWarning) — not what
    // it is allowed to see.
    where: { companyId, buildingKey: { in: keys }, promotedLeadId: null },
    select: { buildingKey: true, ownerId: true, owner: { select: { name: true } } },
  });
  for (const o of others) {
    const list = colleagues.get(o.buildingKey) ?? [];
    list.push({ ownerId: o.ownerId, name: o.owner.name });
    colleagues.set(o.buildingKey, list);
  }

  // `Prisma.join` parameterises every key, so the list travels as bound values and never as
  // interpolated SQL.
  const inList = Prisma.join(keys.map((k) => Prisma.sql`${k}`));
  const rows = await db.$queryRaw<HolderRow[]>(Prisma.sql`
    SELECT 'lead' AS "kind", l."buildingKey" AS "key", l."id" AS "recordId",
           u."name" AS "holderName", t."name" AS "teamName"
      FROM "Lead" l
      JOIN "User" u ON u."id" = l."ownerId"
      JOIN "Team" t ON t."id" = l."teamId"
     WHERE l."companyId" = ${companyId} AND l."buildingKey" IN (${inList})
    UNION ALL
    SELECT 'account' AS "kind", a."buildingKey" AS "key", a."id" AS "recordId",
           u."name" AS "holderName", t."name" AS "teamName"
      FROM "Account" a
      JOIN "User" u ON u."id" = a."accountManagerId"
      JOIN "Team" t ON t."id" = a."teamId"
     WHERE a."companyId" = ${companyId} AND a."buildingKey" IN (${inList})
  `);
  for (const r of rows) {
    const list = holders.get(r.key) ?? [];
    list.push(r);
    holders.set(r.key, list);
  }
  return { colleagues, holders };
}

// Build one row's warnings from the two prefetched maps. THE SHAPE OF EACH VARIANT IS THE RULE —
// `recordId` is read for a lead and dropped on the floor for an account.
function warningsFor(row: { buildingKey: string; ownerId: string }, maps: WarningMaps): DuplicateWarning[] {
  const out: DuplicateWarning[] = [];
  const seenNames = new Set<string>();
  for (const c of maps.colleagues.get(row.buildingKey) ?? []) {
    // "ANOTHER user's" — relative to the ROW's owner. A caller's own second prospect on the same
    // building cannot exist anyway (@@unique([companyId, ownerId, buildingKey])), but a team admin
    // reading the whole team must not be told that Aysel duplicates Aysel.
    if (c.ownerId === row.ownerId) continue;
    if (seenNames.has(c.name)) continue;
    seenNames.add(c.name);
    out.push({ kind: "colleague", holderName: c.name });
  }
  for (const h of maps.holders.get(row.buildingKey) ?? []) {
    if (h.kind === "lead") {
      out.push({ kind: "lead", holderName: h.holderName, teamName: h.teamName, leadId: h.recordId });
    } else {
      // NO `recordId`, NO link. See DuplicateWarning.
      out.push({ kind: "account", holderName: h.holderName, teamName: h.teamName });
    }
  }
  return out;
}

export type ListProspectsOptions = {
  // Free text OR an already-normalized key — either works, because it is normalized again here.
  area?: string;
  // Promoted rows are EXCLUDED BY DEFAULT. They are no longer planning work; they are leads, and
  // leaving them in the register means a salesperson re-dials a building that is already in the
  // pipeline. They stay reachable (for a history view) behind this flag.
  includePromoted?: boolean;
};

export async function listProspects(
  db: PrismaClient, user: SessionUser, opts?: ListProspectsOptions,
): Promise<ProspectGroup[]> {
  const areaKey = opts?.area ? normalizeBuildingName(opts.area) : undefined;
  const where = scopedWhere(user, [
    areaKey ? { areaKey } : {},
    opts?.includePromoted ? {} : { promotedLeadId: null },
  ]);
  const rows = await db.prospect.findMany({
    where,
    select: ROW_SELECT,
    orderBy: [{ areaKey: "asc" }, { buildingName: "asc" }],
  });

  const keys = [...new Set(rows.map((r) => r.buildingKey))];
  const maps = await loadDuplicateWarnings(db, scopeCompanyId(user), keys);

  const groups = new Map<string, ProspectGroup>();
  for (const row of rows) {
    const group = groups.get(row.areaKey) ?? { areaKey: row.areaKey, area: row.area, prospects: [] };
    group.prospects.push(toRow(row, warningsFor(row, maps)));
    groups.set(row.areaKey, group);
  }
  return [...groups.values()];
}

// Rule 3: ONE scoped query. Returns null rather than throwing so a caller can choose its own
// message, exactly like getLead.
export async function getProspect(
  db: PrismaClient, user: SessionUser, id: string,
): Promise<Prospect | null> {
  return db.prospect.findFirst({ where: scopedWhere(user, [{ id }]) });
}

// The same read with the computed status and the duplicate warnings, for a detail view.
export async function getProspectRow(
  db: PrismaClient, user: SessionUser, id: string,
): Promise<ProspectRow | null> {
  const row = await db.prospect.findFirst({ where: scopedWhere(user, [{ id }]), select: ROW_SELECT });
  if (!row) return null;
  const maps = await loadDuplicateWarnings(db, scopeCompanyId(user), [row.buildingKey]);
  return toRow(row, warningsFor(row, maps));
}

export async function listAttempts(
  db: PrismaClient, user: SessionUser, prospectId: string,
): Promise<ProspectAttempt[]> {
  // The PARENT is the authorization — ProspectAttempt has no visibility columns of its own.
  const prospect = await db.prospect.findFirst({
    where: scopedWhere(user, [{ id: prospectId }]), select: { id: true, companyId: true },
  });
  if (!prospect) throw new NotFoundError("prospect not in scope");
  return db.prospectAttempt.findMany({
    where: { companyId: prospect.companyId, prospectId: prospect.id }, orderBy: ATTEMPT_ORDER,
  });
}

// Only the building name is required: buildings are added from whatever the internet offers.
export type CreateProspectInput = {
  area?: string | null;
  buildingName: string;
  address?: string | null;
  contactName?: string | null;
  phone?: string | null;
  email?: string | null;
  notes?: string | null;
  buildingType?: ProspectBuildingType | null;
  street?: string | null;
  floors?: number | null;
  units?: number | null;
  sourceUrl?: string | null;
  // A Baku calendar date "YYYY-MM-DD" (or null).
  dueDate?: string | null;
  planId?: string | null;
  ownerId?: string;
};

// dueDate is the contact-by DAY, stored as the END of that Baku day (23:59) so a date-only input
// is not already overdue the moment it is saved. baku-time.ts is client-safe (no Node/Prisma
// imports), so it is safe to use here and keeps the +4 offset in one place.
function dueInstant(v: string | null | undefined): Date | null {
  if (v === null || v === undefined || v === "") return null;
  try {
    return new Date(bakuToInstant(v, "23:59"));
  } catch {
    throw new ForbiddenError("dueDate must be a valid date (YYYY-MM-DD)");
  }
}

// NEVER TRUST A CLIENT PLAN ID. A scoped findFirst, so a plan in another tenant (or another
// owner's, for a member) is indistinguishable from an invented id.
async function assertPlanInScope(db: PrismaClient, user: SessionUser, planId: string): Promise<void> {
  const plan = await db.prospectPlan.findFirst({
    where: { AND: [planEntryScopeWhere(user), { id: planId }] }, select: { id: true },
  });
  if (!plan) throw new NotFoundError("plan not in scope");
}

// AREA AND BUILDING KEYS ARE RECOMPUTED ON EVERY WRITE, never trusted from the client and never
// left stale. `areaKey` is what makes "Bayil" / "bayil" / "Bayıl" ONE area rather than three
// one-building groups, and `buildingKey` is what every duplicate warning and the eventual claim
// are matched on.
function keysFor(area: string | null | undefined, buildingName: string): { areaKey: string; buildingKey: string } {
  // AN EMPTY AREA IS VALID: areaKey "" is the "No area" group.
  const areaKey = isBlank(area) ? "" : normalizeBuildingName(area as string);
  const buildingKey = normalizeBuildingName(buildingName);
  // Defensive; the routes reject blanks with a 400 first. A name that normalizes to "" would group
  // every unnamed building in the company together and, at promotion, claim the empty key.
  if (!buildingKey) throw new ForbiddenError("building name is required");
  return { areaKey, buildingKey };
}

export async function createProspect(
  db: PrismaClient, user: SessionUser, input: CreateProspectInput,
): Promise<Prospect> {
  // The OWNER decides the team, the TEAM decides the company — never the actor's own companyId.
  // resolveAssignableOwner validates the id against the database (a MEMBER always owns its own
  // rows, a COMPANY_ADMIN only its team's, a SUPER_ADMIN must name one) and throws for
  // PARTNER_VIEWER and ONBOARDING before any write.
  const { ownerId, teamId } = await resolveAssignableOwner(db, user, input.ownerId);
  const team = await db.team.findUnique({ where: { id: teamId }, select: { companyId: true } });
  if (!team) throw new NotFoundError("team not found");
  const companyId = team.companyId;
  // Cross-company fail-safe for a corrupt session, copied from createLeadInTx: deriving companyId
  // from the team would otherwise write the row into another tenant. A SUPER_ADMIN has no
  // companyId of its own, so it is exempt.
  if (user.companyId && user.role !== "SUPER_ADMIN" && companyId !== user.companyId) {
    throw new ForbiddenError("team is not in your company");
  }
  const { areaKey, buildingKey } = keysFor(input.area, input.buildingName);
  if (input.planId) await assertPlanInScope(db, user, input.planId);
  // NO CLAIM GUARD HERE, and that is the design: two colleagues may plan the same building. The
  // only uniqueness is @@unique([companyId, ownerId, buildingKey]) — you cannot duplicate
  // YOURSELF — and its P2002 surfaces as a 409 through errorResponse.
  return db.prospect.create({
    data: {
      companyId, teamId, ownerId,
      area: (input.area ?? "").trim(), areaKey,
      buildingName: input.buildingName.trim(), buildingKey,
      address: blankToNull(input.address),
      contactName: blankToNull(input.contactName),
      phone: blankToNull(input.phone),
      email: blankToNull(input.email),
      notes: blankToNull(input.notes),
      buildingType: input.buildingType ?? null,
      street: blankToNull(input.street),
      floors: input.floors ?? null,
      units: input.units ?? null,
      sourceUrl: blankToNull(input.sourceUrl),
      dueDate: dueInstant(input.dueDate),
      planId: input.planId || null,
    },
  });
}

export type UpdateProspectInput = Partial<{
  area: string | null;
  buildingName: string;
  address: string | null;
  contactName: string | null;
  phone: string | null;
  email: string | null;
  notes: string | null;
  buildingType: ProspectBuildingType | null;
  street: string | null;
  floors: number | null;
  units: number | null;
  sourceUrl: string | null;
  dueDate: string | null;
  planId: string | null;
}>;

export async function updateProspect(
  db: PrismaClient, user: SessionUser, id: string, input: UpdateProspectInput,
): Promise<Prospect> {
  const prospect = await db.prospect.findFirst({ where: scopedWhere(user, [{ id }]) });
  if (!prospect) throw new NotFoundError("prospect not in scope");

  const area = input.area !== undefined ? input.area : prospect.area;
  const buildingName = input.buildingName ?? prospect.buildingName;
  const { areaKey, buildingKey } = keysFor(area, buildingName);

  // A PROMOTED ROW'S BUILDING IS FROZEN. The Lead created from it holds the claim on
  // `buildingKey`; letting the prospect be renamed afterwards would leave the register pointing at
  // one building and the pipeline at another, with no way to tell which is the real history.
  // Everything else (notes, contact details) stays editable, because the register is still where
  // the pre-contract notes live.
  if (prospect.promotedLeadId && buildingKey !== prospect.buildingKey) {
    throw new ForbiddenError("a promoted prospect's building cannot be renamed");
  }

  if (input.planId) await assertPlanInScope(db, user, input.planId);

  return db.prospect.update({
    where: { id: prospect.id },
    data: {
      area: (area ?? "").trim(), areaKey, buildingName: buildingName.trim(), buildingKey,
      ...(input.address !== undefined ? { address: blankToNull(input.address) } : {}),
      ...(input.contactName !== undefined ? { contactName: blankToNull(input.contactName) } : {}),
      ...(input.phone !== undefined ? { phone: blankToNull(input.phone) } : {}),
      ...(input.email !== undefined ? { email: blankToNull(input.email) } : {}),
      ...(input.notes !== undefined ? { notes: blankToNull(input.notes) } : {}),
      ...(input.buildingType !== undefined ? { buildingType: input.buildingType } : {}),
      ...(input.street !== undefined ? { street: blankToNull(input.street) } : {}),
      ...(input.floors !== undefined ? { floors: input.floors } : {}),
      ...(input.units !== undefined ? { units: input.units } : {}),
      ...(input.sourceUrl !== undefined ? { sourceUrl: blankToNull(input.sourceUrl) } : {}),
      ...(input.dueDate !== undefined ? { dueDate: dueInstant(input.dueDate) } : {}),
      ...(input.planId !== undefined ? { planId: input.planId || null } : {}),
    },
  });
}

export async function deleteProspect(db: PrismaClient, user: SessionUser, id: string): Promise<void> {
  const prospect = await db.prospect.findFirst({
    where: scopedWhere(user, [{ id }]), select: { id: true, promotedLeadId: true },
  });
  if (!prospect) throw new NotFoundError("prospect not in scope");
  // ONCE PROMOTED, IT IS HISTORY. The row records that this building was planned, attempted N
  // times and then entered the pipeline; deleting it would erase the only trace of the outreach
  // that produced the lead. Tidying the register is what `includePromoted: false` is for.
  if (prospect.promotedLeadId) {
    throw new ForbiddenError("a promoted prospect is history and cannot be deleted");
  }
  await db.prospect.delete({ where: { id: prospect.id } });
}

export type AddAttemptInput = {
  channel: ProspectChannel;
  outcome: ProspectOutcome;
  note?: string | null;
  occurredAt?: Date | null;
};

export async function addAttempt(
  db: PrismaClient, user: SessionUser, prospectId: string, input: AddAttemptInput,
): Promise<ProspectAttempt> {
  const prospect = await db.prospect.findFirst({
    where: scopedWhere(user, [{ id: prospectId }]),
    select: { id: true, companyId: true, promotedLeadId: true },
  });
  if (!prospect) throw new NotFoundError("prospect not in scope");
  // A promoted building's outreach belongs on the LEAD now (its Activity log, which the promotion
  // seeded from these very attempts). Appending here would write history nobody reads.
  if (prospect.promotedLeadId) {
    throw new ForbiddenError("this building is in the CRM now — log the activity on the lead");
  }
  const occurredAt = input.occurredAt ?? new Date();
  // AN ATTEMPT RECORDS SOMETHING THAT HAPPENED. A future date is not a mistyped past date, it is a
  // plan — and a planned call belongs in the planner, not in the outreach log, where it would sit
  // at the top of ATTEMPT_ORDER and become the row's status until the date passed.
  if (occurredAt.getTime() > Date.now()) throw new ForbiddenError("an attempt cannot be in the future");
  return db.prospectAttempt.create({
    data: {
      companyId: prospect.companyId, prospectId: prospect.id,
      // The ACTOR, never a client-supplied id: this value is what deleteAttempt's author check
      // turns on.
      authorId: user.id,
      channel: input.channel, outcome: input.outcome, note: blankToNull(input.note), occurredAt,
    },
  });
}

export async function deleteAttempt(
  db: PrismaClient, user: SessionUser, prospectId: string, attemptId: string,
): Promise<void> {
  // PARENT FIRST, child id trusted only after — and the parent read is the scoped one, so an
  // attempt on a colleague's prospect is unreachable rather than merely hidden.
  const prospect = await db.prospect.findFirst({
    where: scopedWhere(user, [{ id: prospectId }]), select: { id: true, companyId: true },
  });
  if (!prospect) throw new NotFoundError("prospect not in scope");
  const attempt = await db.prospectAttempt.findFirst({
    where: { id: attemptId, prospectId: prospect.id, companyId: prospect.companyId },
    select: { id: true, authorId: true },
  });
  // ONE NotFoundError for "no such attempt" and "not on this prospect" alike.
  if (!attempt) throw new NotFoundError("attempt not in scope");
  // AUTHOR OR ADMIN. A team admin may tidy the team's log; a member may only retract what they
  // themselves wrote, because an attempt is a record of what somebody did and rewriting a
  // colleague's is not editing, it is falsifying. (A member only ever reaches its OWN prospects,
  // but a prospect's attempts can carry a teammate's authorId after an owner change.)
  if (attempt.authorId !== user.id && !isAdmin(user)) {
    throw new ForbiddenError("only the author or a team admin can delete an attempt");
  }
  await db.prospectAttempt.delete({ where: { id: attempt.id } });
}

// Thrown when the owner's team has no OPEN stage flagged `requiresContact`, so there is nowhere
// for a promoted building to land.
//
// ITS OWN CLASS because this is a CONFIGURATION problem the caller can fix (an admin ticks the flag
// on one column), not a server fault — the promote route answers 400 with this message rather than
// letting an unknown class become a 500. Mapped in the route and not in src/lib/http.ts because
// http.ts is owned by another agent on this branch; see the handoff note in the task report.
export class NoQualifyingStageError extends Error {
  constructor(
    message = "this team has no open stage that requires contact details — ask your team admin to tick “requires contact” on the qualifying column",
  ) {
    super(message);
    this.name = "NoQualifyingStageError";
  }
}

// CHANNEL -> ACTIVITY KIND. ActivityKind has no SMS and no VISIT member (schema.prisma:144), and
// adding them is a migration this feature does not need: both become a NOTE carrying a prefix, so
// the lead's timeline still reads "[Visit] Reached" rather than losing the channel entirely.
function activityFromAttempt(a: AttemptSummary): { kind: "CALL" | "EMAIL" | "NOTE"; body: string } {
  const label = OUTCOME_LABEL[a.outcome];
  const note = a.note ? ` — ${a.note}` : "";
  if (a.channel === "CALL") return { kind: "CALL", body: `${label}${note}` };
  if (a.channel === "EMAIL") return { kind: "EMAIL", body: `${label}${note}` };
  const prefix = a.channel === "VISIT" ? "[Visit] " : "[SMS] ";
  return { kind: "NOTE", body: `${prefix}${label}${note}` };
}

// PROMOTE: the register's one and only exit. ONE transaction, and everything below has to be in it.
//
// WHY ONE TRANSACTION. createLeadInTx takes a pg_advisory_xact_lock on (companyId, buildingKey) and
// holds it until the transaction ends — that lock is the ONLY thing standing between two
// salespeople who planned the same tower and two records for one building, because a lead and an
// account live in different tables with separate unique indexes. Splitting any step out would
// either release the lock early or leave a committed lead with no `promotedLeadId` pointing at it:
// a building in the pipeline that the register still shows as Planned.
//
// THE CLAIM LOGIC IS NOT REIMPLEMENTED HERE. createLeadInTx reads the holder and throws
// BuildingClaimedError, which errorResponse turns into a 409 carrying the per-caller message from
// building-claim.ts — so two users promoting the same building get one 201 and one 409, never a raw
// P2002. A hand-rolled check here would be a second wording that might leak an account id the
// caller is not allowed to have.
export async function promoteProspect(
  db: PrismaClient, user: SessionUser, prospectId: string, nextActivity: NextActivityInput,
  // Contact details supplied in the promote request; they win over the prospect's own values.
  contact?: { contactName?: string | null; phone?: string | null },
): Promise<{ leadId: string }> {
  return db.$transaction(async (tx) => {
    const prospect = await tx.prospect.findFirst({
      where: scopedWhere(user, [{ id: prospectId }]),
      include: { attempts: { orderBy: [{ occurredAt: "asc" }, { createdAt: "asc" }] } },
    });
    if (!prospect) throw new NotFoundError("prospect not in scope");
    if (prospect.promotedLeadId) throw new ForbiddenError("this prospect has already been promoted");

    // STEP 1 — CONTACT DETAILS, BEFORE ANY WRITE AND BEFORE THE LOCK.
    //
    // The register exists precisely to hold buildings nobody has reached yet, so most rows have no
    // contact at all. Promotion is the moment that stops being acceptable: the stage the lead lands
    // in demands a name and a phone, so demanding them here means the caller is told what to fix
    // instead of watching createLeadInTx refuse the same thing one layer down. Checked before the
    // claim guard so a request we are about to refuse does not serialise everyone else behind the
    // advisory lock.
    const contactName = isBlank(contact?.contactName) ? prospect.contactName : contact!.contactName!.trim();
    const phone = isBlank(contact?.phone) ? prospect.phone : contact!.phone!.trim();
    const missing: ContactField[] = [];
    if (isBlank(contactName)) missing.push("contactName");
    if (isBlank(phone)) missing.push("phone");
    // The SAME class leads.ts throws, imported rather than re-declared, so the client's per-field
    // form handling and the 400 mapping work identically for both paths.
    if (missing.length > 0) throw new ContactRequiredError(missing, "Promoting a building to the CRM");

    // STEP 2 — WHERE THE LEAD LANDS. The OWNER'S TEAM's lowest-`order` OPEN stage with
    // `requiresContact`: by the time a building has a name and a phone it is past the cold column,
    // and `requiresContact` is the flag the lead service already uses to mean "qualified" without
    // depending on a stage NAME (stages are per team and renameable).
    // New pipeline: the team's FIRST OPEN stage by order (Contacted), whatever it is named.
    const stage = await tx.stage.findFirst({
      where: { companyId: prospect.companyId, teamId: prospect.teamId, type: "OPEN" },
      orderBy: { order: "asc" },
    });
    if (!stage) throw new NoQualifyingStageError();

    // STEP 3 — THE LEAD, through the existing service. `companyName` IS the building name: it is
    // the claim identity, and passing the prospect's own `buildingName` is what makes the claim land
    // on the key the register has been grouping on all along.
    const lead = await createLeadInTx(tx as Tx, user, {
      title: prospect.buildingName,
      companyName: prospect.buildingName,
      contactName,
      phone,
      email: prospect.email ?? undefined,
      stageId: stage.id,
      // The lead inherits the PROSPECT'S owner and team, not the actor's: a team admin promoting a
      // member's planning row must not take the building out of that member's book.
      ownerId: prospect.ownerId,
      teamId: prospect.teamId,
      source: "Planning register",
    });

    // STEP 4a — THE NEXT ACTIVITY. `assigneeId` is left null exactly as moveLeadStage does: an
    // unassigned task on a lead surfaces for that lead's OWNER through work.ts, which is who owes
    // the next step.
    await tx.task.create({
      data: {
        companyId: lead.companyId, leadId: lead.id,
        kind: nextActivity.kind, title: nextActivity.title,
        dueDate: nextActivity.dueAt, startAt: nextActivity.startAt ?? null,
        assigneeId: null,
      },
    });

    // STEP 4b — THE OUTREACH HISTORY FOLLOWS THE BUILDING. Six no-answers over three weeks are the
    // most useful thing anyone can know about a fresh lead, and leaving them behind in the register
    // (which the promoted row is filtered out of by default) throws that away. `authorId` and
    // `occurredAt` are carried over from the attempt, so the timeline says who did it and when it
    // happened rather than who pressed Promote.
    if (prospect.attempts.length > 0) {
      await tx.activity.createMany({
        data: prospect.attempts.map((a) => {
          const { kind, body } = activityFromAttempt(a);
          return {
            companyId: lead.companyId, leadId: lead.id, authorId: a.authorId,
            kind, body, outcome: a.outcome, occurredAt: a.occurredAt,
          };
        }),
      });
    }

    // STEP 5 — THE LINK, WRITTEN CONDITIONALLY. `updateMany` with `promotedLeadId: null` in the
    // WHERE is a compare-and-set: two concurrent promotions of the SAME prospect (a double-click,
    // two tabs) both pass the read at the top, but only one can satisfy this predicate. The loser
    // gets count 0 and throws, which rolls the whole transaction back — INCLUDING the lead it just
    // created. Without this, a double-promote leaves two leads for one building and the second one
    // orphaned from the register.
    const linked = await tx.prospect.updateMany({
      where: { id: prospect.id, promotedLeadId: null },
      data: { promotedLeadId: lead.id, promotedAt: new Date() },
    });
    if (linked.count !== 1) throw new ForbiddenError("this prospect has already been promoted");

    return { leadId: lead.id };
  });
}
