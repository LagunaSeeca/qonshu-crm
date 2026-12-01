import type { AccountTask, PlanEntry, PrismaClient, Prisma, Task, TaskKind } from "@prisma/client";
import { assertCan, can, NotFoundError, type SessionUser } from "@/lib/auth/guards";
import { accountScopeWhere, leadScopeWhere, resolveAssignableOwner } from "./scope";
import { buildingClaimedError, findBuildingHolder, normalizeBuildingName } from "./building-claim";
import { createLeadInTx } from "./leads";
import { createPlanEntry } from "./plan-entries";

// THE WRITE SIDE OF THE PLANNER: "book me a meeting at this building on Tuesday at 10:00".
//
// The hard part is not the meeting, it is the BUILDING. One building is worked by exactly one team
// at a time (building-claim.ts), so a planner who types a building name is doing one of four
// things, and which one depends entirely on who already holds it:
//
//   nobody holds it           -> claim it: a new lead in the planner's team, then the meeting
//   a lead the planner sees   -> LINK: the meeting goes on that lead, no second building
//   an account they can write -> the building is a customer now; the meeting is an AccountTask
//   anything else             -> 409. Name the holder, and nothing else.
//
// A PLANNED LEAD MEETING LINKS, IT NEVER DUPLICATES. That is the settled product decision, and it
// is also the only shape the claim allows: a second lead for the same building cannot exist.
//
// ALL FOUR BRANCHES RUN IN ONE TRANSACTION, with the advisory lock taken before the holder is
// read. Anything less is the race the lock exists for: two planners typing the same new building
// at the same moment would both read "free" and the second would surface a raw P2002.

// Anything shaped like an interactive-transaction client — what $transaction's callback hands us.
// Deliberately NOT PrismaClient: findBuildingHolder throws if given a full client, because the
// advisory lock would then commit (and release) before the caller's write.
type Tx = Omit<PrismaClient, "$connect" | "$disconnect" | "$on" | "$transaction" | "$use" | "$extends">;

export type PlanActivityInput = {
  kind: TaskKind;
  title: string;
  startAt?: Date | null;
  dueAt: Date;
  // Free text the planner typed on the form. Empty-after-trim arrives as "" from the route; store
  // NULL for it, so "no note" is one value in the database rather than two.
  notes?: string | null;
};

export type NewBuildingInput = { name: string; contactName: string; phone?: string };

// `attachedTo` is what the UI reads to say WHERE the thing landed — "added to the lead", "added to
// the account", or a free-standing entry — and `createdLeadId` is set only on the branch that
// actually claimed a new building, so the client can offer to open it.
export type PlanResult =
  | { attachedTo: "LEAD"; entry: Task; targetName: string; createdLeadId?: string }
  | { attachedTo: "ACCOUNT"; entry: AccountTask; targetName: string }
  | { attachedTo: "NONE"; entry: PlanEntry; targetName: string };

// Who the planner may book this on: themselves, when they can actually open the lead.
//
// Mirrors tasks.ts assertAssignable exactly — the lead's OWNER, or a COMPANY_ADMIN of the LEAD'S
// OWN TEAM. A SUPER_ADMIN sees every lead but is not assignable (no team, no work list of its own),
// so it books the activity UNASSIGNED, which surfaces it for the lead's owner through work.ts's
// "unassigned on a lead I own" branch rather than for nobody.
function plannerAssignee(user: SessionUser, lead: { ownerId: string; teamId: string }): string | null {
  if (user.role === "SUPER_ADMIN") return null;
  if (lead.ownerId === user.id) return user.id;
  if (user.role === "COMPANY_ADMIN" && user.teamId === lead.teamId) return user.id;
  // A MEMBER cannot reach a lead it does not own (leadScopeWhere pins ownerId), so this is the
  // fail-closed tail rather than a case the UI can produce.
  return null;
}

async function attachToLead(
  tx: Tx, user: SessionUser,
  lead: { id: string; companyId: string; teamId: string; ownerId: string; title: string; companyName: string | null },
  activity: PlanActivityInput,
): Promise<Task> {
  return tx.task.create({
    data: {
      companyId: lead.companyId, leadId: lead.id,
      kind: activity.kind, title: activity.title,
      startAt: activity.startAt ?? null, dueDate: activity.dueAt, notes: activity.notes?.trim() || null,
      assigneeId: plannerAssignee(user, lead),
    },
  });
}

const LEAD_SELECT = {
  id: true, companyId: true, teamId: true, ownerId: true, title: true, companyName: true,
} satisfies Prisma.LeadSelect;

// FIND-OR-LINK. Pass `leadId` to plan against a lead the caller already picked, or `newBuilding` to
// plan against a building by NAME and let the claim decide what that means.
export async function planLeadMeeting(db: PrismaClient, user: SessionUser, args: {
  leadId?: string;
  newBuilding?: NewBuildingInput;
  activity: PlanActivityInput;
}): Promise<PlanResult> {
  // BEFORE THE TRANSACTION, and before anything the caller sent is read: leadScopeWhere throws for
  // PARTNER_VIEWER, for ONBOARDING and for a session with no company, so those roles never reach a
  // query at all and cannot tell a real id from an invented one.
  const scope = leadScopeWhere(user);

  if (args.leadId) {
    const leadId = args.leadId;
    // ONE SCOPED QUERY IS THE AUTHORIZATION. Not findUnique-then-check: see account-tasks.ts:74-86
    // for what that shape costs. A MEMBER naming a teammate's real lead id gets exactly the same
    // NotFoundError as one naming an id that never existed.
    const lead = await db.lead.findFirst({ where: { AND: [scope, { id: leadId }] }, select: LEAD_SELECT });
    if (!lead) throw new NotFoundError("lead not in scope");
    // No transaction: there is no claim to take and nothing to serialise — the lead already holds
    // its building, and this is a single insert.
    const entry = await attachToLead(db, user, lead, args.activity);
    return { attachedTo: "LEAD", entry, targetName: lead.companyName ?? lead.title };
  }

  const nb = args.newBuilding;
  if (!nb) throw new NotFoundError("no lead or building named");
  const key = normalizeBuildingName(nb.name);
  // A name that normalizes to "" would claim the empty key — one shared claim for every unnamed
  // building in the company. The route rejects a blank name first; this is the backstop.
  if (!key) throw new Error("a building name is required");

  return db.$transaction(async (tx) => {
    // LOCK FIRST, THEN READ. findBuildingHolder takes pg_advisory_xact_lock on (companyId, key)
    // and holds it to the end of THIS transaction, so the holder it reports cannot change under us
    // and a concurrent planner for the same building waits here. This is the single reason the
    // whole decision table lives inside one transaction.
    const holder = await findBuildingHolder(tx, { companyId: scope.companyId, key });

    // ---- NOBODY HOLDS IT: claim the building ------------------------------------------------
    if (!holder) {
      // The planner's own team and the planner as owner. resolveAssignableOwner returns the
      // validated pair and refuses a SUPER_ADMIN that did not name an owner — which is correct
      // here: a super admin has no team for a new lead to land in, so planning a brand-new
      // building is not an operation it has.
      const { ownerId, teamId } = await resolveAssignableOwner(tx, user, undefined);
      // THE FIRST OPEN STAGE BY `order`, and OPEN specifically: a planned first meeting is the
      // start of a deal, so a team whose lowest-ordered stage happened to be Won must not swallow
      // it. `teamId` in the WHERE rejects both a sibling team's stage and an org-template row
      // (teamId null), which are never attached to leads.
      const stage = await tx.stage.findFirst({
        where: { companyId: scope.companyId, teamId, type: "OPEN" },
        orderBy: { order: "asc" },
        select: { id: true },
      });
      if (!stage) throw new NotFoundError("your team has no open stage to put a new building in");

      // createLeadInTx re-reads the claim under the lock we already hold (re-entrant, so free) and
      // resolves the owner itself, so the lead lands under exactly the same rules as one created
      // from the CRM form — including the cross-company fail-safe.
      const lead = await createLeadInTx(tx, user, {
        title: nb.name, companyName: nb.name, contactName: nb.contactName,
        phone: nb.phone, stageId: stage.id, ownerId,
      });
      const entry = await attachToLead(tx, user, lead, args.activity);
      return {
        attachedTo: "LEAD" as const, entry,
        targetName: lead.companyName ?? lead.title, createdLeadId: lead.id,
      };
    }

    // ---- A LEAD HOLDS IT: link, if the caller can see that lead ------------------------------
    if (holder.recordKind === "lead") {
      // RE-CHECKED UNDER THE FULL SCOPE, INSIDE THE TRANSACTION. findBuildingHolder is a
      // claim-wide read by design (its whole job is to see holders the caller cannot), so its
      // answer is NOT an authorization. This findFirst is.
      const lead = await tx.lead.findFirst({
        where: { AND: [scope, { id: holder.recordId }] }, select: LEAD_SELECT,
      });
      // Out of scope: another team's lead, or — for a MEMBER — a teammate's. The caller learns who
      // holds the building and whom to ask, and nothing else.
      if (!lead) throw buildingClaimedError(holder, user, nb.name);
      const entry = await attachToLead(tx, user, lead, args.activity);
      return { attachedTo: "LEAD" as const, entry, targetName: lead.companyName ?? lead.title };
    }

    // ---- AN ACCOUNT HOLDS IT: the building is a customer -------------------------------------
    // The sales deal is over, so a meeting here is an ACCOUNT task, and `attachedTo: "ACCOUNT"` is
    // how the UI gets to say so instead of silently filing it somewhere the planner did not expect.
    //
    // `can`, not `assertCan`: a caller without edit_accounts must get the SAME 409 as one who
    // simply cannot see the account. Asserting would answer 403 for a building held by an account
    // and 409 for one held by a lead, which is a probe for what kind of record holds a building.
    const account = can(user, "edit_accounts")
      ? await tx.account.findFirst({
          where: { AND: [accountScopeWhere(user), { id: holder.recordId }] },
          select: { id: true, companyId: true, name: true, accountManagerId: true },
        })
      : null;
    if (!account) throw buildingClaimedError(holder, user, nb.name);
    const entry = await tx.accountTask.create({
      data: {
        companyId: account.companyId, accountId: account.id,
        kind: args.activity.kind, title: args.activity.title,
        startAt: args.activity.startAt ?? null, dueDate: args.activity.dueAt, notes: args.activity.notes?.trim() || null,
        // The caller reached this account through accountScopeWhere (manager or assigned) PLUS
        // edit_accounts, which is exactly the visible set account-tasks.ts assertAssignable
        // enforces — so booking it on themselves needs no second lookup. A SUPER_ADMIN is never
        // assignable (no team, no work list), so it books unassigned.
        assigneeId: user.role === "SUPER_ADMIN" ? null : user.id,
      },
    });
    return { attachedTo: "ACCOUNT" as const, entry, targetName: account.name };
  });
}

// Plan against an account the caller NAMED (rather than one found behind a building name).
//
// getWritableAccount's two halves, in its order: the capability first — hoisted above any lookup
// that takes an id, so the refusal cannot depend on whether the id was real — then the scope.
export async function planAccountMeeting(
  db: PrismaClient, user: SessionUser, accountId: string, activity: PlanActivityInput,
): Promise<PlanResult> {
  assertCan(user, "edit_accounts");
  const account = await db.account.findFirst({
    where: { AND: [accountScopeWhere(user), { id: accountId }] },
    select: { id: true, companyId: true, name: true },
  });
  if (!account) throw new NotFoundError("account not in scope");
  const entry = await db.accountTask.create({
    data: {
      companyId: account.companyId, accountId: account.id,
      kind: activity.kind, title: activity.title,
      startAt: activity.startAt ?? null, dueDate: activity.dueAt, notes: activity.notes?.trim() || null,
      assigneeId: user.role === "SUPER_ADMIN" ? null : user.id,
    },
  });
  return { attachedTo: "ACCOUNT", entry, targetName: account.name };
}

// A free-standing entry: no lead, no account. "Office day, 10:00-12:00."
export async function planFreeEntry(
  db: PrismaClient, user: SessionUser, activity: PlanActivityInput,
): Promise<PlanResult> {
  const entry = await createPlanEntry(db, user, {
    title: activity.title, kind: activity.kind,
    startAt: activity.startAt ?? null, dueDate: activity.dueAt, notes: activity.notes?.trim() || null,
    // Booked on the planner. createPlanEntry derives the owner (and therefore the team and the
    // company) through resolveAssignableOwner, so this is "me" for every role that has a team.
    assigneeId: user.role === "SUPER_ADMIN" ? null : user.id,
  });
  return { attachedTo: "NONE", entry, targetName: "" };
}
