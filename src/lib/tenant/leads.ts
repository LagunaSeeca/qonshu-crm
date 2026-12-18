import type { PrismaClient, Lead, Priority, Prisma, Stage, StageType, TaskKind } from "@prisma/client";
import { ForbiddenError, NotFoundError, isAdmin, type SessionUser } from "@/lib/auth/guards";
import { leadInWriteScope, leadMembership, leadReadScopeWhere, leadScopeWhere, resolveLeadOwner } from "./scope";
import { addLeadAssignees, canManageLeadAssignees, pruneLeadAssignments, type LeadPerson } from "./lead-assignments";
import { assertBuildingUnclaimed, BuildingClaimedError, normalizeBuildingName } from "./building-claim";
import { removeLeadDir } from "@/lib/files/storage";
import { convertLeadToAccount } from "./lead-conversion";
import { detailsUpdate, type LeadDetailsInput } from "./lead-details";

// Anything shaped like an interactive-transaction client: what $transaction's callback hands us.
// Deliberately NOT PrismaClient — assertBuildingUnclaimed throws if it is given a full client,
// because the advisory lock would then commit (and release) before the caller's write.
type Tx = Omit<PrismaClient, "$connect" | "$disconnect" | "$on" | "$transaction" | "$use" | "$extends">;

// CONTACT DETAILS: the two fields a stage may demand before it will hold a lead.
//
// Keyed off `Stage.requiresContact`, NEVER off a stage's name. Stages are per team and
// renameable, so a team that calls its qualifying column "Site visit booked" must get the same
// rule as one that still calls it "Qualified" — and a team that renamed the column away from the
// literal "Qualified" before the backfill ran has the flag off everywhere, which means the rule
// is simply dormant for them until an admin ticks it. That is the fail-safe direction.
export type ContactField = "contactName" | "phone";

// Thrown BEFORE any write when a stage with `requiresContact` would end up holding a lead whose
// contact name or phone is missing.
//
// Its own class, and it CARRIES THE FIELD LIST, because the client can fix this: the form maps
// `fields` onto per-field errors instead of showing one opaque banner. errorResponse()
// (src/lib/http.ts) answers 400 with `{ error: "contact_required", message, fields }` — the
// mapping lives there and not in a route, so every caller (leads POST/PATCH, the stage move, the
// planner) gets the same 400 rather than the 500 an unknown error class would produce.
export class ContactRequiredError extends Error {
  readonly fields: ContactField[];
  constructor(fields: ContactField[], stageName?: string) {
    super(
      `${stageName ?? "this stage"} requires contact details: ${fields.map(fieldLabel).join(" and ")}`,
    );
    this.name = "ContactRequiredError";
    this.fields = fields;
  }
}

// Entering a stage with `requiresMeeting` needs meetingAt AND a non-empty meetingNote, on the lead
// already or in the same request. errorResponse() answers 400 `{ error: "meeting_required", message, fields }`.
export type MeetingField = "meetingAt" | "meetingNote";
export class MeetingRequiredError extends Error {
  readonly fields: MeetingField[];
  constructor(fields: MeetingField[], stageName?: string) {
    super(`${stageName ?? "this stage"} requires a meeting: ${fields.map((f) => (f === "meetingAt" ? "meeting date" : "meeting note")).join(" and ")}`);
    this.name = "MeetingRequiredError";
    this.fields = fields;
  }
}

function assertMeetingPresent(
  stage: { requiresMeeting: boolean; type: StageType; name: string },
  c: { meetingAt?: Date | null; meetingNote?: string | null },
): void {
  if (!stage.requiresMeeting || stage.type === "LOST") return;
  const missing: MeetingField[] = [];
  if (!c.meetingAt) missing.push("meetingAt");
  if (isBlank(c.meetingNote)) missing.push("meetingNote");
  if (missing.length > 0) throw new MeetingRequiredError(missing, stage.name);
}

function fieldLabel(f: ContactField): string {
  return f === "contactName" ? "contact name" : "phone";
}

// BLANK MEANS EMPTY AFTER TRIM, not just null. `"   "` passes a `.min(1)` zod check and is
// indistinguishable from no contact at all on a card, so it must not satisfy the rule either.
function isBlank(v: string | null | undefined): boolean {
  return v === null || v === undefined || v.trim() === "";
}

// One value for "no contact", so a blanked field is NULL in the database rather than an empty
// string that every read path then has to treat as null anyway.
function blankToNull(v: string | null | undefined): string | null {
  return isBlank(v) ? null : (v as string).trim();
}

// Which of the two contact fields this candidate is missing, in form order.
function missingContactFields(c: {
  contactName?: string | null; phone?: string | null;
}): ContactField[] {
  const missing: ContactField[] = [];
  if (isBlank(c.contactName)) missing.push("contactName");
  if (isBlank(c.phone)) missing.push("phone");
  return missing;
}

// THE ONE PLACE THE RULE IS DECIDED. Every enforcement point below calls this, so "what counts as
// a stage that demands contact details" and "what counts as having them" cannot drift apart.
//
// LOST IS EXEMPT whatever the flag says. Marking a dead lead dead is the one move that must never
// be blockable: a building that was never reachable (no phone, nobody to name) is exactly the kind
// of lead that gets closed as Lost, and demanding its contact details first would leave it stuck
// in the pipeline forever. WON is NOT exempt — the backfill flags it on purpose, because an
// account is created from a won lead and an account with no contact is unusable.
function stageDemandsContact(stage: { requiresContact: boolean; type: StageType }): boolean {
  return stage.requiresContact && stage.type !== "LOST";
}

function assertContactPresent(
  stage: { requiresContact: boolean; type: StageType; name: string },
  candidate: { contactName?: string | null; phone?: string | null },
): void {
  if (!stageDemandsContact(stage)) return;
  const missing = missingContactFields(candidate);
  if (missing.length > 0) throw new ContactRequiredError(missing, stage.name);
}

export type CreateLeadInput = {
  // IGNORED: a lead is identified by its building name, so `title` is always set from
  // `companyName`. Kept optional so older callers that still pass it compile.
  title?: string;
  // OPTIONAL, where it used to be required: `Lead.contactName` is nullable now. A lead may be
  // opened from a drive-by ("that tower on Nizami, no idea who runs it") and only needs a contact
  // once it reaches a stage that demands one.
  contactName?: string | null;
  stageId: string;
  // REQUIRED, where it used to be optional. The company name IS the building name, and the
  // building name is the claim identity (Lead.buildingKey, unique per company). Optional, it
  // fell back to `title` — so two salespeople typing different titles for the same complex each
  // got their own claim, which is the exact thing the claim exists to prevent.
  companyName: string;
  email?: string;
  phone?: string | null;
  source?: string;
  priority?: Priority;
  ownerId?: string;
  // READ ONLY WHEN THE SUPER ADMIN NAMES ITSELF AS THE OWNER. Lead.teamId is NOT NULL and the
  // owner has no team, so that one case must say which team's book the lead lands in. For every
  // other actor resolveLeadOwner drops this value and the team keeps following the validated
  // owner — a COMPANY_ADMIN or MEMBER cannot move a lead with a forged teamId.
  teamId?: string;
  expectedCloseDate?: Date | null;
  // People who work the lead WITH its owner. Validated against the database in the same
  // transaction (lead-assignments.ts); one person who may not be assigned refuses the create.
  assigneeIds?: string[];
};

// Create a lead and claim its building, in ONE transaction.
//
// The guard and the insert MUST share a transaction: pg_advisory_xact_lock is held only until
// the transaction that took it ends, so a guard that commits before the insert serialises
// nothing at all (see building-claim.ts). Everything that decides WHERE the row lands — the
// owner, the owner's team, the company, the stage — is resolved inside that same transaction,
// so none of it can be stale by the time the row is written.
export async function createLead(db: PrismaClient, user: SessionUser, data: CreateLeadInput): Promise<Lead> {
  return db.$transaction((tx) => createLeadInTx(tx, user, data));
}

// THE WHOLE OF createLead, minus the transaction — so a caller that ALREADY holds one can create a
// lead inside it.
//
// WHY THE SPLIT. The planner's find-or-link path (work-plan.ts planLeadMeeting) must take the
// advisory lock, learn who holds the building, and then — if nobody does — create the lead and its
// meeting, all in ONE transaction. With only the wrapper available it would have to call
// `createLead`, which opens a SECOND transaction: the lock taken by the outer one is held by the
// same session, so it would not deadlock, but the holder check and the insert would sit in
// different transactions and the planner's own earlier reads could no longer be trusted.
//
// The claim guard below is called again by the planner before it gets here. That is deliberate and
// free: pg_advisory_xact_lock is re-entrant within a session, so the second acquisition is a
// counter bump, and the holder re-read is what makes this function safe to call on its own too.
export async function createLeadInTx(tx: Tx, user: SessionUser, data: CreateLeadInput): Promise<Lead> {
  const buildingKey = normalizeBuildingName(data.companyName);
  // Defensive: the route rejects a blank name with a 400 before reaching here (zod
  // `.trim().min(1)`). A name that normalizes to "" would claim the empty key — one shared
  // claim for every unnamed building in the company.
  if (!buildingKey) throw new Error("companyName (building name) is required");

  // The owner decides the team, the team decides the company. Never read a teamId from the
  // request: scope.ts validates the owner against the database and returns the pair.
  const { ownerId, teamId } = await resolveLeadOwner(tx, user, data.ownerId, data.teamId);
  const team = await tx.team.findUnique({ where: { id: teamId }, select: { companyId: true } });
  if (!team) throw new NotFoundError("team not found");
  const companyId = team.companyId;
  // Cross-company fail-safe for a corrupt session (a teamId belonging to another company than
  // the session's companyId): deriving companyId from the team would otherwise write the row
  // into that other company. A SUPER_ADMIN has no companyId of its own, so it is exempt.
  if (user.companyId && user.role !== "SUPER_ADMIN" && companyId !== user.companyId) {
    throw new ForbiddenError("team is not in your company");
  }

  // The stage must be the OWNER'S TEAM'S own stage. `teamId` in the WHERE is what rejects both
  // a sibling team's stage and an org-template row (teamId null) — template stages are never
  // attached to leads.
  const stage = await tx.stage.findFirst({ where: { id: data.stageId, companyId, teamId } });
  if (!stage) throw new NotFoundError("stage not in this team");

  // BEFORE assertBuildingUnclaimed, and so before any write: the claim guard takes a
  // pg_advisory_xact_lock on the building key, and there is no point serialising everyone else
  // behind a request we are about to refuse. A refused create persists nothing — no lead, no
  // claim, no lock held for the rest of the transaction.
  assertContactPresent(stage, { contactName: data.contactName, phone: data.phone });

  await assertBuildingUnclaimed(tx, { companyId, key: buildingKey, user, name: data.companyName });

  const lead = await tx.lead.create({
    data: {
      companyId, teamId, buildingKey, ownerId,
      title: data.companyName.trim(), contactName: blankToNull(data.contactName), stageId: data.stageId,
      companyName: data.companyName,
      email: data.email, phone: blankToNull(data.phone), source: data.source,
      priority: data.priority ?? "MEDIUM",
      expectedCloseDate: data.expectedCloseDate ?? null,
      // A lead created straight into a Won stage is won as of now. Left null, it would be a
      // won lead that no wonAt-based report ever counts.
      wonAt: stage.type === "WON" ? new Date() : null,
    },
  });
  // The creator either owns the lead or is an admin, and both may assign: no second gate needed.
  if (data.assigneeIds?.length) await addLeadAssignees(tx, lead, data.assigneeIds);
  return lead;
}

function searchFilter(q: string): Prisma.LeadWhereInput {
  return {
    OR: [
      { title: { contains: q, mode: "insensitive" } },
      { contactName: { contains: q, mode: "insensitive" } },
      { companyName: { contains: q, mode: "insensitive" } },
    ],
  };
}

// Every caller-supplied filter is AND-ed onto the scope, never spread over it.
//
// THE BUG THIS FIXES: the old body was `const where = { ...scope }; if (opts.ownerId) where.ownerId
// = opts.ownerId`. For a MEMBER the scope had just pinned `ownerId: user.id`, and that line
// OVERWROTE it — so `GET /api/leads?ownerId=<colleague>` handed a member another person's book.
// As an AND a filter can only ever narrow what the scope already allows.
// NESTED, NOT SPREAD. This was `{ ...scope, AND: applied }`, which was safe ONLY because LeadScope
// had no `AND` key of its own. IT HAS ONE NOW: a MEMBER's "own or assigned" test. The literal's `AND` would REPLACE a
// scope's `AND` rather than add to it, and the result is not a narrower query, it is a WIDER one
// (scope.ts's composition rule spells the failure out: a clobbered membership test returns the
// whole team). `{ AND: [scope, ...filters] }` cannot fail that way whatever shape the scope grows.
function scopedWhere(user: SessionUser, filters: Prisma.LeadWhereInput[]): Prisma.LeadWhereInput {
  return composeScoped(leadScopeWhere(user), filters);
}

// The same composition over the company-wide READ scope. Separate call site, same nesting rule.
function readScopedWhere(user: SessionUser, filters: Prisma.LeadWhereInput[]): Prisma.LeadWhereInput {
  return composeScoped(leadReadScopeWhere(user), filters);
}

function composeScoped(
  scope: Prisma.LeadWhereInput, filters: Prisma.LeadWhereInput[],
): Prisma.LeadWhereInput {
  const applied = filters.filter((f) => Object.keys(f).length > 0);
  return { AND: [scope, ...applied] };
}

export async function listLeads(db: PrismaClient, user: SessionUser, opts?: {
  stageId?: string; ownerId?: string; q?: string; sort?: "createdAt"; skip?: number; take?: number;
}): Promise<Lead[]> {
  const where = scopedWhere(user, [
    opts?.stageId ? { stageId: opts.stageId } : {},
    opts?.ownerId ? { ownerId: opts.ownerId } : {},
    opts?.q ? searchFilter(opts.q) : {},
  ]);
  return db.lead.findMany({
    where, orderBy: { [opts?.sort ?? "createdAt"]: "desc" }, skip: opts?.skip, take: opts?.take,
  });
}

// Enriched rows for the board cards + list table: everything worth seeing at a glance without
// opening the lead — owner, contact phone, the last time anything happened, and the next date on
// the calendar. Kept to one findMany (owner join + newest activity) so it stays cheap.
//
// COMPANY-WIDE SINCE THE "EVERYONE SEES ALL BUILDINGS" DECISION (see leadReadScopeWhere). Which is
// why a card now carries `teamId`/`teamName` — with other teams' leads on the board, "who is in
// charge" is a person AND a team — and `canEdit`, so the UI knows which of these rows it may offer
// to drag, edit or open for editing. `canEdit` is a DRAWING HINT: the server re-checks on every
// mutation through getLead (leadScopeWhere), so a client that lies about it gets a NotFoundError.
export type LeadCard = {
  // contactName is NULLABLE: Lead.contactName became optional in the schema, so the DTO follows
  // the column rather than asserting a value the database no longer guarantees.
  id: string; title: string; stageId: string; contactName: string | null; phone: string | null;
  priority: Priority; ownerName: string;
  // Everyone else working this lead, by name. The OWNER IS NOT IN IT: `ownerName` is the person in
  // charge and the UI shows them first, then these.
  assignees: LeadPerson[];
  lastActivityAt: string | null; nextDate: string | null;
  // The holding team, so a board spanning teams can label whose pipeline a card sits in.
  teamId: string; teamName: string;
  // Whether THIS actor may mutate THIS lead — leadInWriteScope, per row. Never an authorization.
  canEdit: boolean;
  // May this viewer delete this lead (admin or owner)? A drawing hint; deleteLead re-checks.
  canDelete: boolean;
  // Open tasks on THIS lead whose due date has passed (computed at read time, never stored).
  overdueTasks: number;
  // ISO due date of this lead's earliest open task; null when it has none. Lead tasks only --
  // a PlanEntry has no lead and never feeds either figure.
  nextActivityAt: string | null;
  // What that earliest open task IS, so a board card can read "Call · Dec 3" instead of a bare
  // date. Always null exactly when `nextActivityAt` is null -- both come off the same single row,
  // which is why this costs no extra query (the `tasks` select below just carries one more column).
  nextActivityKind: TaskKind | null;
  // THE "MISSING CONTACT" BADGE, in three fields rather than one so the UI never has to re-derive
  // the rule (and can never derive it differently from the server):
  //   contactName / phone      the raw values, nullable, straight off the row (above)
  //   stageRequiresContact     whether the stage this card sits in demands them
  //   missingContact           both of the above combined — exactly when the badge is shown
  //
  // `missingContact` is true ONLY for a GRANDFATHERED lead: every lead written since this rule
  // went in satisfied it on the way into the stage. So the badge marks "this predates the rule
  // and will be stopped the next time it moves", which is precisely what the owner needs to know.
  stageRequiresContact: boolean;
  stageRequiresMeeting: boolean;
  missingContact: boolean;
  // Newest NOTE on the lead, truncated. Sent for EVERY row in the list, a colleague's included (the
  // owner asked for the column, and a note is not analytics). This one preview is the whole
  // exception: the rest of the notes and every other activity kind stay behind leadScopeWhere.
  // OMITTED (never an empty string) when the lead has no note.
  lastNote?: string;
};

// What the CRM list can be narrowed to. `status` is the stage TYPE, so it is rename-proof: "open"
// is every OPEN-type stage (New, Contacted, Qualified, Proposal, Negotiation, whatever the team
// calls them). Same param vocabulary the dashboard links emit: status=open|won|lost|all, mine=1,
// teamId=<id>|all.
export type LeadCardStatus = "open" | "won" | "lost" | "all";
const STATUS_TO_TYPE: Record<Exclude<LeadCardStatus, "all">, StageType> = {
  open: "OPEN", won: "WON", lost: "LOST",
};
const NOTE_PREVIEW_MAX = 140;
function truncateNote(body: string): string {
  const t = body.trim().replace(/\s+/g, " ");
  return t.length > NOTE_PREVIEW_MAX ? `${t.slice(0, NOTE_PREVIEW_MAX - 1).trimEnd()}…` : t;
}

// The assignment rows as every lead read loads them, oldest first so the order is stable.
const ASSIGNEES = {
  orderBy: [{ createdAt: "asc" }, { id: "asc" }], select: { userId: true, user: { select: { name: true } } },
} satisfies Prisma.Lead$assignmentsArgs;
type WithAssignments = { ownerId: string; assignments: { userId: string; user: { name: string } }[] };

function toPeople(l: WithAssignments): LeadPerson[] {
  return l.assignments.filter((a) => a.userId !== l.ownerId).map((a) => ({ id: a.userId, name: a.user.name }));
}
function withAssigneeIds<T extends WithAssignments>(l: T) {
  return { ...l, assigneeIds: l.assignments.map((a) => a.userId) };
}

/** Who works this lead besides its owner. The same gate as the lead's own page: the write scope. */
export async function listLeadAssignees(db: PrismaClient, user: SessionUser, leadId: string): Promise<LeadPerson[]> {
  const lead = await db.lead.findFirst({
    where: { AND: [{ id: leadId }, leadScopeWhere(user)] }, select: { ownerId: true, assignments: ASSIGNEES },
  });
  return lead ? toPeople(lead) : [];
}

export async function listLeadCards(db: PrismaClient, user: SessionUser, opts?: {
  stageId?: string; q?: string; status?: LeadCardStatus; mine?: boolean; teamId?: string | "all";
  /**
   * WON-DATE WINDOW, HALF-OPEN `[wonFrom, wonTo)` — the same convention and the same column
   * (`wonAt`, set once at the WON transition) as the dashboard's `wonInPeriod` tile.
   *
   * WHY IT EXISTS: the "Won this period" tile linked here with `status=won` and nothing else. The
   * tile counted `wonAt` inside the period; this list had NO date filter at all, so the tile said
   * 3 and the page it opened listed every lead the team had ever won. That is precisely the
   * tile-does-not-match-its-page failure DashboardLinks claims to have eliminated.
   *
   * Either bound may be given alone (an open-ended window). `wonAt` is NULL on every lead that was
   * never won, and a Prisma `gte`/`lt` on a nullable column excludes nulls, so this filter also
   * implies "actually won" — it does not replace `status=won`, which is what pins the lead to a
   * WON-type STAGE (a lead moved back out of Won keeps its `wonAt`).
   */
  wonFrom?: Date; wonTo?: Date;
}): Promise<LeadCard[]> {
  // EVERY filter is an element of composeScoped's `{ AND: [scope, ...filters] }`. Never spread
  // beside the scope, and no top-level OR (searchFilter's OR is nested inside its own element).
  const wonAt = {
    ...(opts?.wonFrom ? { gte: opts.wonFrom } : {}),
    // `lt`, never `lte`: `wonTo` is the EXCLUSIVE end, so a lead won at exactly 00:00:00.000 on
    // the first day of the next period belongs to that period — the same rule dashboard.ts applies
    // to every comparison against `range.to`.
    ...(opts?.wonTo ? { lt: opts.wonTo } : {}),
  };
  const where = readScopedWhere(user, [
    opts?.stageId ? { stageId: opts.stageId } : {},
    opts?.q ? searchFilter(opts.q) : {},
    opts?.status && opts.status !== "all" ? { stage: { type: STATUS_TO_TYPE[opts.status] } } : {},
    // "Mine" is the leads I own AND the ones I am assigned to: the same set a MEMBER's dashboard
    // counts. Its OR is nested inside its own element, like searchFilter's.
    opts?.mine ? leadMembership(user.id) : {},
    opts?.teamId && opts.teamId !== "all" ? { teamId: opts.teamId } : {},
    // Composed THROUGH composeScoped like every other filter (`{ AND: [scope, ...] }`), never
    // spread beside the scope — see the rule in scope.ts.
    Object.keys(wonAt).length > 0 ? { wonAt } : {},
  ]);
  const leads = await db.lead.findMany({
    where,
    orderBy: { createdAt: "desc" },
    include: {
      owner: { select: { name: true, email: true } },
      team: { select: { name: true } },
      assignments: ASSIGNEES,
      // One more join on a query that already does three, for the badge. Read from the STAGE and
      // not from a list of names, because the flag is per team and per stage.
      stage: { select: { requiresContact: true, requiresMeeting: true, type: true } },
      activities: { orderBy: { occurredAt: "desc" }, take: 1, select: { occurredAt: true } },
      tasks: {
        where: { done: false, cancelledAt: null, dueDate: { not: null } },
        orderBy: { dueDate: "asc" }, take: 1, select: { dueDate: true, kind: true },
      },
      _count: { select: { tasks: { where: { done: false, cancelledAt: null, dueDate: { lt: new Date() } } } } },
    },
  });

  // THE LATEST NOTE FOLLOWS THE READ SCOPE: the ids are exactly the rows this list already returned
  // under leadReadScopeWhere. WHAT IS WIDENED IS ONLY THIS: the text of the newest NOTE-kind
  // activity. `kind: "NOTE"` and the two-column select are what keep calls, meetings, outcomes and
  // authors on a colleague's lead out of the payload, so do not loosen either.
  // distinct+desc order = the newest NOTE per lead in one query.
  const leadIds = leads.map((l) => l.id);
  const lastNotes = new Map<string, string>();
  if (leadIds.length > 0) {
    const notes = await db.activity.findMany({
      where: { leadId: { in: leadIds }, kind: "NOTE" },
      orderBy: { occurredAt: "desc" }, distinct: ["leadId"],
      select: { leadId: true, body: true },
    });
    for (const n of notes) {
      const preview = n.body ? truncateNote(n.body) : "";
      if (n.leadId && preview) lastNotes.set(n.leadId, preview);
    }
  }
  return leads.map((l) => ({
    id: l.id, title: l.companyName ?? l.title, stageId: l.stageId, contactName: l.contactName, phone: l.phone,
    priority: l.priority,
    canDelete: canManageLeadAssignees(user, l),
    ownerName: l.owner?.name ?? l.owner?.email ?? "—",
    teamId: l.teamId,
    teamName: l.team?.name ?? "—",
    assignees: toPeople(l),
    canEdit: leadInWriteScope(user, withAssigneeIds(l)),
    lastActivityAt: l.activities[0]?.occurredAt.toISOString() ?? null,
    nextDate: l.expectedCloseDate?.toISOString() ?? null,
    overdueTasks: l._count.tasks,
    nextActivityAt: l.tasks[0]?.dueDate?.toISOString() ?? null,
    nextActivityKind: l.tasks[0]?.kind ?? null,
    stageRequiresContact: stageDemandsContact(l.stage),
    stageRequiresMeeting: l.stage.requiresMeeting && l.stage.type !== "LOST",
    missingContact: stageDemandsContact(l.stage) && missingContactFields(l).length > 0,
    ...(lastNotes.has(l.id) ? { lastNote: lastNotes.get(l.id) } : {}),
  }));
}

export async function getLead(db: PrismaClient, user: SessionUser, id: string): Promise<Lead | null> {
  // `{ AND: [{ id }, scope] }`, not `{ id, ...scope }`: the scope carries an `AND` (see scope.ts).
  return db.lead.findFirst({ where: { AND: [{ id }, leadScopeWhere(user)] } });
}

// EXACTLY WHAT A COLLEAGUE WHO DOES NOT OWN THIS LEAD MAY SEE: the header fields, who is in charge
// (owner + team), where it sits in the pipeline, and what the next activity is. Nothing else.
//
// The confirmed depth of the decision, and the reason this is a hand-written DTO rather than
// `Lead & { ... }`: notes, the activity log, tasks and attachments are NOT part of it. Hiding
// controls in the UI would not be enough — the DATA must not be fetched — so this function does
// not call listActivities / listTasks / listAttachments at all. (It could not usefully: those three
// resolve their own scope through leadScopeWhere and would throw or come back empty for a
// non-owner. Relying on that would make the privacy rule an accident of another module.)
//
// The ONE touch of the task table is the next-open-task row, which IS the "next activity" the
// decision names. It is read inline, selecting the due date and the kind and NOT the title or
// anything else a task carries, exactly as a board card does.
export type LeadView = {
  id: string;
  // Header.
  title: string;
  contactName: string | null;
  companyName: string | null;
  email: string | null;
  phone: string | null;
  priority: Priority;
  source: string | null;
  expectedCloseDate: string | null;
  // Who is in charge.
  ownerId: string;
  ownerName: string;
  // Who else works it, without the owner.
  assignees: LeadPerson[];
  teamId: string;
  teamName: string;
  // Where it sits.
  stageId: string;
  stageName: string;
  stageType: Stage["type"];
  // Same three fields as LeadCard, same meaning — the detail header shows the same badge, and the
  // edit form uses `stageRequiresContact` to mark the two inputs required before it submits.
  stageRequiresContact: boolean;
  stageRequiresMeeting: boolean;
  missingContact: boolean;
  lostReason: string | null;
  meetingAt: string | null;
  meetingNote: string | null;
  apartmentCount: number | null;
  totalArea: number | null;
  wantsHardware: boolean;
  hwElevatorQty: number | null;
  hwDoorQty: number | null;
  hwParkingQty: number | null;
  hardwareNote: string | null;
  // What happens next (lead tasks only; a PlanEntry has no lead).
  nextActivityAt: string | null;
  nextActivityKind: TaskKind | null;
  // A drawing hint, per leadInWriteScope. The server re-checks on every mutation via getLead.
  canEdit: boolean;
  // May this viewer change who is assigned? Owner, team admin or super admin; never an assignee.
  canManageAssignees: boolean;
};

export async function getLeadForView(
  db: PrismaClient, user: SessionUser, id: string,
): Promise<LeadView | null> {
  const lead = await db.lead.findFirst({
    // READ scope: company-wide, and it still throws for PARTNER_VIEWER and ONBOARDING.
    where: { AND: [{ id }, leadReadScopeWhere(user)] },
    select: {
      id: true, title: true, contactName: true, companyName: true, email: true, phone: true,
      priority: true, source: true, expectedCloseDate: true, lostReason: true,
      meetingAt: true, meetingNote: true, apartmentCount: true, totalArea: true, wantsHardware: true,
      hwElevatorQty: true, hwDoorQty: true, hwParkingQty: true, hardwareNote: true,
      companyId: true, ownerId: true, teamId: true, stageId: true,
      owner: { select: { name: true, email: true } },
      team: { select: { name: true } },
      assignments: ASSIGNEES,
      stage: { select: { name: true, type: true, requiresContact: true, requiresMeeting: true } },
      tasks: {
        where: { done: false, cancelledAt: null, dueDate: { not: null } },
        orderBy: { dueDate: "asc" }, take: 1, select: { dueDate: true, kind: true },
      },
    },
  });
  if (!lead) return null;
  const canEdit = leadInWriteScope(user, withAssigneeIds(lead));
  return {
    id: lead.id,
    title: lead.companyName ?? lead.title,
    contactName: lead.contactName ?? null,
    companyName: lead.companyName ?? null,
    email: lead.email ?? null,
    phone: lead.phone ?? null,
    priority: lead.priority,
    source: lead.source ?? null,
    expectedCloseDate: lead.expectedCloseDate?.toISOString() ?? null,
    ownerId: lead.ownerId,
    ownerName: lead.owner?.name ?? lead.owner?.email ?? "—",
    assignees: toPeople(lead),
    teamId: lead.teamId,
    teamName: lead.team?.name ?? "—",
    stageId: lead.stageId,
    stageName: lead.stage?.name ?? "—",
    stageType: lead.stage.type,
    stageRequiresContact: stageDemandsContact(lead.stage),
    stageRequiresMeeting: lead.stage.requiresMeeting && lead.stage.type !== "LOST",
    missingContact: stageDemandsContact(lead.stage) && missingContactFields(lead).length > 0,
    lostReason: lead.lostReason ?? null,
    meetingAt: lead.meetingAt?.toISOString() ?? null,
    meetingNote: lead.meetingNote ?? null,
    apartmentCount: lead.apartmentCount ?? null,
    totalArea: lead.totalArea == null ? null : Number(lead.totalArea),
    wantsHardware: lead.wantsHardware,
    hwElevatorQty: lead.hwElevatorQty ?? null,
    hwDoorQty: lead.hwDoorQty ?? null,
    hwParkingQty: lead.hwParkingQty ?? null,
    hardwareNote: lead.hardwareNote ?? null,
    nextActivityAt: lead.tasks[0]?.dueDate?.toISOString() ?? null,
    nextActivityKind: lead.tasks[0]?.kind ?? null,
    canEdit,
    canManageAssignees: canEdit && canManageLeadAssignees(user, lead),
  };
}

export type UpdateLeadInput = Partial<{
  // IGNORED: `title` follows `companyName` (the building name) when that changes.
  title: string;
  // NULLABLE now, like the column. Clearing it is allowed — except while the lead sits in a stage
  // with `requiresContact`, which updateLead refuses below.
  contactName: string | null;
  email: string | null;
  phone: string | null;
  // NOT nullable: it is the building name, and a lead with no building has no claim.
  companyName: string;
  source: string | null;
  priority: Priority;
  ownerId: string;
  // Same rule as on create, plus one: OMITTED MEANS "KEEP THE LEAD'S CURRENT TEAM". The fallback
  // is found.teamId, never a default team, so a super admin re-saving their own lead without
  // naming a team cannot transfer it as a side effect.
  teamId: string;
  expectedCloseDate: Date | null;
}> & LeadDetailsInput;

export async function updateLead(
  db: PrismaClient, user: SessionUser, id: string, data: UpdateLeadInput,
): Promise<Lead> {
  const found = await getLead(db, user, id);
  if (!found) throw new NotFoundError("lead not in scope");

  // ONLY ADMINS MAY REASSIGN. Before this, PATCH /api/leads/[id] accepted `ownerId` from anyone
  // who could see the lead and checked only "is that user in my company" — so a MEMBER could
  // push a lead into a colleague's book and, under the scope rules, never see it again.
  const wantsReassign = data.ownerId !== undefined && data.ownerId !== found.ownerId;
  if (wantsReassign && !isAdmin(user)) throw new ForbiddenError("only a team admin may reassign a lead");

  // BLANKING A CONTACT FIELD UNDER A STAGE THAT DEMANDS IT, refused before the transaction opens.
  //
  // ONLY THE FIELDS THIS CALL IS BLANKING ARE CONSIDERED, which is what GRANDFATHERS the leads
  // that are already past a flagged stage with an empty phone (production has them — the flag was
  // backfilled onto stages, nothing was backfilled onto leads). Such a lead stays fully editable:
  // renaming it, re-pricing it or even FILLING IN one of the two fields touches no `undefined`
  // field and so reaches no check. It only meets the rule when it MOVES into a flagged stage, or
  // when someone tries to empty one of the two fields it does still have.
  const blanking = missingContactFields({
    // `undefined` (field not in the PATCH) is deliberately mapped to a non-blank sentinel, so
    // "not mentioned" never counts as "being cleared".
    contactName: data.contactName === undefined ? "-" : data.contactName,
    phone: data.phone === undefined ? "-" : data.phone,
  });
  if (blanking.length > 0) {
    const stage = await db.stage.findUnique({
      where: { id: found.stageId },
      select: { requiresContact: true, type: true, name: true },
    });
    // A missing stage row is not this function's problem to report (the update below would fail
    // loudly on the FK); the rule simply has nothing to key off, so it does not fire.
    if (stage && stageDemandsContact(stage)) throw new ContactRequiredError(blanking, stage.name);
  }

  const renamed = data.companyName !== undefined && data.companyName !== found.companyName;
  const nextKey = data.companyName !== undefined ? normalizeBuildingName(data.companyName) : null;
  if (data.companyName !== undefined && !nextKey) throw new Error("companyName (building name) is required");

  return db.$transaction(async (tx) => {
    const update: Prisma.LeadUncheckedUpdateInput = {};
    // Normalized on the way in: a blank reaches the column as NULL (and only ever gets here for a
    // stage that does not demand contact details — the guard above already refused the rest).
    if (data.contactName !== undefined) update.contactName = blankToNull(data.contactName);
    if (data.email !== undefined) update.email = data.email;
    if (data.phone !== undefined) update.phone = blankToNull(data.phone);
    if (data.source !== undefined) update.source = data.source;
    if (data.priority !== undefined) update.priority = data.priority;
    if (data.expectedCloseDate !== undefined) update.expectedCloseDate = data.expectedCloseDate;
    if (data.companyName !== undefined) { update.companyName = data.companyName; update.title = data.companyName.trim(); }
    Object.assign(update, detailsUpdate(found, data));
    await meetingNoteActivity(tx, found, user.id, data.meetingNote);

    // A rename is a re-claim: the building this lead occupies changes, so the new key has to be
    // free. `exceptLeadId` is this lead, so re-saving a record without really changing its
    // building (different spelling, same normalized key) never reports the lead against itself.
    if (renamed && nextKey && nextKey !== found.buildingKey) {
      await assertBuildingUnclaimed(tx, {
        companyId: found.companyId, key: nextKey, user,
        name: data.companyName, exceptLeadId: id,
      });
      update.buildingKey = nextKey;
    }

    if (wantsReassign) {
      // The TEAM FOLLOWS THE OWNER. scope.ts returns the pair precisely so they cannot drift:
      // a COMPANY_ADMIN is confined to its own team, a SUPER_ADMIN may name any team's member,
      // and that is what makes the cross-team transfer below reachable only by a super admin.
      // When the super admin names ITSELF the pair is (self, the named team) and the team
      // defaults to the lead's current one, so no transfer happens unless one was asked for.
      const assigned = await resolveLeadOwner(tx, user, data.ownerId, data.teamId ?? found.teamId);
      update.ownerId = assigned.ownerId;
      // Before the task cleanup in either branch below, which keeps whoever is still assigned.
      await pruneLeadAssignments(tx, { id, ownerId: assigned.ownerId, teamId: assigned.teamId });
      if (assigned.teamId !== found.teamId) {
        await transferTeam(tx, found, assigned.teamId, assigned.ownerId, user, update);
      } else {
        // SAME-TEAM reassignment changes who can see the lead just as a transfer does: the old
        // owner no longer can, so their open assigned tasks must not linger in My Work.
        await clearUnseeableAssignees(tx, found, assigned.teamId, assigned.ownerId);
      }
    }

    return tx.lead.update({ where: { id }, data: update });
  });
}

// A newly set / changed meeting note is also a NOTE activity, so the CRM list's `lastNote` shows it.
async function meetingNoteActivity(
  tx: Tx, lead: Pick<Lead, "id" | "companyId" | "meetingNote">, authorId: string, note: string | null | undefined,
): Promise<void> {
  const text = blankToNull(note);
  if (!text || text === lead.meetingNote) return;
  await tx.activity.create({
    data: { companyId: lead.companyId, leadId: lead.id, authorId, kind: "NOTE", body: text },
  });
}

// Move a lead into another team, in the caller's transaction. Only a SUPER_ADMIN can get here:
// resolveAssignableOwner refuses a COMPANY_ADMIN an owner outside its own team.
//
// Mutates `update` rather than returning fields, so the single lead.update at the call site
// stays the only write to the row.
async function transferTeam(
  tx: Tx, lead: Lead, toTeamId: string, toOwnerId: string, user: SessionUser,
  update: Prisma.LeadUncheckedUpdateInput,
): Promise<void> {
  const toTeam = await tx.team.findUnique({ where: { id: toTeamId }, select: { name: true, companyId: true } });
  if (!toTeam) throw new NotFoundError("target team not found");
  // Lead.companyId never changes, so a team in another company would leave the row pointing at
  // a team outside its own tenant — and the building claim (unique per COMPANY) would be
  // enforced against the wrong company from then on.
  if (toTeam.companyId !== lead.companyId) throw new ForbiddenError("cannot move a lead to another company");

  const { stageId, fromName, toName } = await remapStage(tx, lead, toTeamId);
  update.teamId = toTeamId;
  update.stageId = stageId;

  // One STAGE_CHANGE, because from the pipeline's point of view that is what happened: the lead
  // is in a differently-named column now. Without it the stage silently changes under the lead's
  // history and nobody can tell why.
  await tx.activity.create({
    data: {
      companyId: lead.companyId, leadId: lead.id, authorId: user.id, kind: "STAGE_CHANGE",
      body: `Transferred to ${toTeam.name}; stage ${fromName} → ${toName}`,
    },
  });

  await clearUnseeableAssignees(tx, lead, toTeamId, toOwnerId);
}

// Stages are per team, so the lead's old stageId is meaningless in the target team.
async function remapStage(
  tx: Tx, lead: Lead, toTeamId: string,
): Promise<{ stageId: string; fromName: string; toName: string }> {
  const from: Stage | null = await tx.stage.findUnique({ where: { id: lead.stageId } });
  if (!from) throw new NotFoundError("current stage not found");

  // SAME NAME **WITHIN THE SAME TYPE**, then the first stage of that type by order.
  //
  // Matching on name alone is not safe: the target team is free to have an OPEN stage called
  // "Won", and landing a won lead there would take it out of WON while `wonAt` stayed set — a
  // lead that is won by one metric and open by another, and every won-count shifts. The TYPE is
  // the invariant a transfer must preserve; the name is only the preference within it.
  const byName = await tx.stage.findFirst({
    where: {
      companyId: lead.companyId, teamId: toTeamId, type: from.type,
      name: { equals: from.name, mode: "insensitive" },
    },
    orderBy: { order: "asc" },
  });
  const to = byName ?? await tx.stage.findFirst({
    where: { companyId: lead.companyId, teamId: toTeamId, type: from.type },
    orderBy: { order: "asc" },
  });
  // Fail rather than park the lead in a stage of another type: a target team with no WON stage
  // cannot hold a won lead, and the transfer is the wrong place to discover that silently.
  if (!to) throw new NotFoundError(`target team has no ${from.type} stage`);
  return { stageId: to.id, fromName: from.name, toName: to.name };
}

// After a transfer the lead is visible to its new owner, to the people still assigned to it (the
// caller has already pruned those who no longer qualify) and to the new team's admins — and to
// nobody else, by the rules in scope.ts. An OPEN task still assigned to someone outside that
// set is work nobody can open, so the assignment is dropped (the task itself survives, now
// unassigned, for the new team to pick up). DONE tasks keep their assignee: that is history.
async function clearUnseeableAssignees(tx: Tx, lead: Lead, toTeamId: string, toOwnerId: string): Promise<void> {
  const admins = await tx.user.findMany({
    where: { companyId: lead.companyId, teamId: toTeamId, role: "COMPANY_ADMIN", status: "ACTIVE" },
    select: { id: true },
  });
  const assigned = await tx.leadAssignment.findMany({ where: { leadId: lead.id }, select: { userId: true } });
  const allowed = [toOwnerId, ...admins.map((a) => a.id), ...assigned.map((a) => a.userId)];
  await tx.task.updateMany({
    where: { leadId: lead.id, done: false, assigneeId: { not: null, notIn: allowed } },
    data: { assigneeId: null },
  });
}

export async function deleteLead(db: PrismaClient, user: SessionUser, id: string): Promise<void> {
  const found = await getLead(db, user, id);
  if (!found) throw new NotFoundError("lead not in scope");
  // OWNER, TEAM ADMIN OR SUPER ADMIN (owner decision). An assignee works the lead but may not
  // destroy it: deleting removes its whole history and everybody else's access to it.
  if (!canManageLeadAssignees(user, found)) {
    throw new ForbiddenError("only the owner of a lead, a team admin or a super admin may delete it");
  }
  // found.companyId, not user.companyId: the row is the authority on which tenant's upload
  // directory holds its files, and a SUPER_ADMIN has no companyId at all.
  await removeLeadDir(found.companyId, id);
  await db.lead.delete({ where: { id } });
}

// WHY A REASON. The auto-convert is swallowed on failure (the stage move is the user's action
// and must stand on its own), and "Won, but no account" has two completely different cures:
//
//   "building_claimed"  another team already holds this building. Nobody's bug; the person needs
//                       to be told WHO holds it and to ask for a reassignment.
//   "error"             a real failure. Retry, or escalate.
//
// Without it the client could only say "the conversion didn't happen" and leave the user to guess.
export type MoveLeadStageReason = "building_claimed" | "error";
export type MoveLeadStageResult = { lead: Lead; autoConverted: boolean; reason?: MoveLeadStageReason };

// WHAT HAPPENS NEXT, and it is NOT OPTIONAL when the lead stays in play.
//
// A deal that moved column and has nothing on the calendar is the single way a pipeline goes
// stale: nobody forgets to move a card, everybody forgets to book the follow-up. So a move into an
// OPEN stage must name the next activity, and the service — not the route — is where that is
// enforced, because the requirement depends on the TARGET STAGE'S TYPE, which only a database read
// knows.
export type WonDetails = {
  // null = "not sure", a real answer distinct from false ("no").
  takesOnlinePayments: boolean | null;
  collectionMode: "QONSHU" | "SELF";
};
export type MoveLeadExtras = { note?: string; wonDetails?: WonDetails; details?: LeadDetailsInput };
export const MOVE_NOTE_MAX = 2000;

export type NextActivityInput = { kind: TaskKind; title: string; dueAt: Date; startAt?: Date | null };

// NO LONGER THROWN by moveLeadStage: the follow-up became optional (owner request). Kept exported
// so existing imports and errorResponse()'s mapping keep compiling.
//
// Its own class rather than a bare Error so errorResponse() (src/lib/http.ts) can answer 400
// instead of the 500 an unknown class gets: "you forgot the follow-up" is a request the client
// can fix.
export class NextActivityRequiredError extends Error {
  constructor(message = "a next activity is required when a lead stays open") {
    super(message);
    this.name = "NextActivityRequiredError";
  }
}

export async function moveLeadStage(
  db: PrismaClient, user: SessionUser, leadId: string, toStageId: string, lostReason?: string,
  nextActivity?: NextActivityInput, extras?: MoveLeadExtras,
): Promise<MoveLeadStageResult> {
  const lead = await getLead(db, user, leadId);
  if (!lead) throw new NotFoundError("lead not in scope");
  // `teamId` in both WHEREs: stages belong to a team now, so a stage id from a sibling team (or
  // an org-template row) is not a stage this lead can be in, even inside the same company.
  const from = await db.stage.findFirst({
    where: { id: lead.stageId, companyId: lead.companyId, teamId: lead.teamId },
  });
  const to = await db.stage.findFirst({
    where: { id: toStageId, companyId: lead.companyId, teamId: lead.teamId },
  });
  if (!to) throw new NotFoundError("target stage not in this team");

  // CONTACT DETAILS FIRST, NEXT ACTIVITY SECOND. Both are checked before any write; the ORDER
  // decides which one a caller missing both is told about, and it is deliberate.
  //
  // The contact gate is the CHEAPER one to satisfy: the details are on the lead already or they
  // are not, and the form asks for them as soon as the drop target is known. The next activity is
  // a date, a time box and a title the user has to compose. Reporting next-activity first would
  // have someone fill in a meeting, press save, and only THEN be told the drag was never going to
  // land — the worst possible order, and the one the UI deliberately avoids by asking for contact
  // details up front. The server refuses in the same order so a client that skips the client-side
  // pre-check gets the same first answer rather than a different one.
  assertContactPresent(to, lead);
  // MEETING NEXT: on the lead already, or supplied in this same request.
  const details = extras?.details ?? {};
  assertMeetingPresent(to, {
    meetingAt: details.meetingAt !== undefined ? details.meetingAt : lead.meetingAt,
    meetingNote: details.meetingNote !== undefined ? details.meetingNote : lead.meetingNote,
  });
  const detailNote = blankToNull(details.meetingNote);
  const detailNoteIsNew = !!detailNote && detailNote !== lead.meetingNote;

  // THE NEXT ACTIVITY IS OPTIONAL (owner decision). It is written only when supplied AND the target
  // stays OPEN; a Won/Lost move ignores one. This is independent of the contact gate above, which
  // is untouched and still refuses before any write.
  const needsActivity = to.type === "OPEN";
  // Whitespace-only is no note. Trimmed here as well as in the route, so every caller agrees.
  const note = extras?.note?.trim().slice(0, MOVE_NOTE_MAX) || undefined;

  const enteringWon = to.type === "WON";
  const [updated] = await db.$transaction([
    db.lead.update({
      where: { id: leadId },
      data: {
        stageId: toStageId,
        lostReason: to.type === "LOST" ? (lostReason ?? null) : null,
        // Stamped on ENTERING a WON stage and nulled on LEAVING one, so "won in this period"
        // is a fact about the transition rather than about the last time anyone edited the row.
        // A WON -> WON move (a team with two won stages) keeps the original timestamp:
        // `undefined` means "leave this column alone", where null would erase the win date.
        wonAt: enteringWon ? (from?.type === "WON" ? undefined : new Date()) : null,
        ...detailsUpdate(lead, details),
      },
    }),
    db.activity.create({
      data: {
        companyId: lead.companyId, leadId, authorId: user.id, kind: "STAGE_CHANGE",
        body: `Moved from ${from?.name ?? "?"} to ${to.name}`,
      },
    }),
    ...(detailNoteIsNew
      ? [db.activity.create({
          data: { companyId: lead.companyId, leadId, authorId: user.id, kind: "NOTE", body: detailNote! },
        })]
      : []),
    // The optional note rides in the SAME array: a move can never land without its note.
    ...(note
      ? [db.activity.create({
          data: { companyId: lead.companyId, leadId, authorId: user.id, kind: "NOTE", body: note },
        })]
      : []),
    // IN THE SAME TRANSACTION ARRAY as the move and its activity, so there is no state where the
    // lead has advanced but the follow-up it was conditional on is missing.
    //
    // `assigneeId: null` DELIBERATELY. An unassigned task on a lead surfaces for that lead's OWNER
    // through work.ts's "unassigned on a lead I own" branch, which is exactly who owes the next
    // step — and naming an assignee here would need the assignability check tasks.ts does, for no
    // gain when the answer is always the owner.
    ...(needsActivity && nextActivity
      ? [db.task.create({
          data: {
            companyId: lead.companyId, leadId,
            kind: nextActivity.kind, title: nextActivity.title,
            dueDate: nextActivity.dueAt, startAt: nextActivity.startAt ?? null,
            assigneeId: null,
          },
        })]
      : []),
  ]);

  // Landing in Won auto-creates the account, so nobody has to remember the button. Deliberately
  // AFTER the transaction commits: the stage move is the user's action and must stand on its own,
  // so a conversion failure is reported and swallowed rather than left as a stuck lead. The lead
  // stays in Won either way. convertLeadToAccount is idempotent, so moving out of Won and back
  // in — or double-clicking — reuses the existing account instead of creating a second one.
  let autoConverted = false;
  let reason: MoveLeadStageReason | undefined;
  if (enteringWon) {
    try {
      await convertLeadToAccount(db, user, leadId, extras?.wonDetails);
      autoConverted = true;
    } catch (e) {
      reason = e instanceof BuildingClaimedError ? "building_claimed" : "error";
      console.error("[moveLeadStage] auto-convert to account failed", {
        leadId, reason, message: e instanceof Error ? e.message : String(e),
      });
    }
  }
  return reason ? { lead: updated, autoConverted, reason } : { lead: updated, autoConverted };
}
