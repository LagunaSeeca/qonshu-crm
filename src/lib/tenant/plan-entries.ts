import type { PlanEntry, Prisma, PrismaClient, TaskKind } from "@prisma/client";
import { ForbiddenError, NotFoundError, type SessionUser } from "@/lib/auth/guards";
import { planEntryScopeWhere, resolveAssignableOwner } from "./scope";

// A PLANNED ITEM WITH NO PARENT. "Office day, 10:00-12:00." "Team meeting." Work that belongs on
// somebody's calendar and to no building at all.
//
// WHY ITS OWN TABLE rather than a nullable `leadId` on Task: Task's parent lead IS its
// authorization (tasks.ts resolves every toggle through getLead, and every aggregate filters
// `lead: leadScopeWhere(user)`), so a nullable parent would make one table where some rows are
// authorized by their parent and some by their own columns — and the row with no parent would be
// the one that fell through every existing filter. A PlanEntry carries its own
// (companyId, teamId, ownerId), which IS its visibility.
//
// OVERDUE IS NOT HERE, and must not be added. It is computed at read time from
// `!done && dueDate < now` (see tasks.ts isOverdue). There is no status column and no cron.

// THE SCOPE. It used to be leadScopeWhere, reused; it is its own function now because a lead can
// have several people on it and a planner cannot (see planEntryScopeWhere in scope.ts).
//
// planEntryScopeWhere returns exactly `{ companyId, teamId?, ownerId? }` — the same three columns
// PlanEntry carries, with the same meaning:
//
//   SUPER_ADMIN    { companyId }                        every team in the company it is given
//   COMPANY_ADMIN  { companyId, teamId }                its own team, all owners
//   MEMBER         { companyId, teamId, ownerId }       its own entries only
//
// and it THROWS for PARTNER_VIEWER, ONBOARDING and SUPPORT and for a session with no company, before it
// has looked at anything the caller sent. That throw is what keeps those roles out of the planner
// entirely, and it is also why the single scoped findFirst below IS the authorization: the scope
// cannot be satisfied by a row the caller may not see, so a real id that belongs to someone else
// refuses identically to an id that was invented.
function planScopeWhere(user: SessionUser): Prisma.PlanEntryWhereInput {
  return planEntryScopeWhere(user);
}

// COMPOSE WITH AND, NEVER WITH A SPREAD. `{ ...scope, OR: [...] }` and `{ ...scope, AND: [...] }`
// both FAIL OPEN the moment the scope grows a key of the same name — scope.ts:127-146 documents
// the shape and what it costs (the whole team, not fewer rows). Nesting the scope inside an AND
// can only ever narrow it.
function scoped(user: SessionUser, ...filters: Prisma.PlanEntryWhereInput[]): Prisma.PlanEntryWhereInput {
  return { AND: [planScopeWhere(user), ...filters.filter((f) => Object.keys(f).length > 0)] };
}

// Who may be handed a plan entry: the people who can actually SEE it. Mirrors tasks.ts
// assertAssignable — the entry's OWNER, or a COMPANY_ADMIN of the entry's OWN TEAM, active and in
// the same company. Anyone else would get work in a list they cannot open.
//
// A SUPER_ADMIN is never assignable (it has no team and no work list of its own; see OWNABLE_ROLES
// in scope.ts), and neither is a PARTNER_VIEWER or an ONBOARDING user — none of them is a
// COMPANY_ADMIN of the team, so they fall through to the refusal.
async function assertAssignable(
  db: Pick<PrismaClient, "user">,
  entry: { companyId: string; teamId: string; ownerId: string },
  assigneeId: string,
): Promise<void> {
  if (assigneeId === entry.ownerId) return;
  const candidate = await db.user.findUnique({
    where: { id: assigneeId },
    select: { role: true, status: true, companyId: true, teamId: true },
  });
  // NotFoundError for "no such assignable user in this tenant" — unknown id, deactivated, or
  // another company's — so a caller cannot probe which of the three it was.
  if (!candidate || candidate.status !== "ACTIVE" || candidate.companyId !== entry.companyId) {
    throw new NotFoundError("assignee not in tenant");
  }
  // ForbiddenError, not NotFound: this is a real colleague the caller sees in the picker, so the
  // honest answer is "that person cannot see this entry", not "who?".
  if (!(candidate.role === "COMPANY_ADMIN" && candidate.teamId === entry.teamId)) {
    throw new ForbiddenError("assignee cannot see this entry");
  }
}

export type CreatePlanEntryInput = {
  title: string;
  kind?: TaskKind;
  startAt?: Date | null;
  dueDate?: Date | null;
  notes?: string | null;
  ownerId?: string;
  assigneeId?: string | null;
};

export async function createPlanEntry(
  db: PrismaClient, user: SessionUser, args: CreatePlanEntryInput,
): Promise<PlanEntry> {
  // THE OWNER DECIDES THE TEAM, AND THE TEAM DECIDES THE COMPANY. resolveAssignableOwner returns
  // exactly the `{ ownerId, teamId }` pair this row needs, validated against the database, and it
  // already refuses PARTNER_VIEWER and ONBOARDING outright. The pair is written TOGETHER and never
  // mixed with a teamId of the actor's: for a SUPER_ADMIN the team is the OWNER'S, not the actor's
  // (it has none).
  const { ownerId, teamId } = await resolveAssignableOwner(db, user, args.ownerId);
  // companyId follows the TEAM, never the actor: a SUPER_ADMIN has no companyId of its own, and
  // taking it from the session would let a corrupt session plant the row in another tenant.
  const team = await db.team.findUnique({ where: { id: teamId }, select: { companyId: true } });
  if (!team) throw new NotFoundError("team not found");
  const companyId = team.companyId;
  if (user.companyId && user.role !== "SUPER_ADMIN" && companyId !== user.companyId) {
    throw new ForbiddenError("team is not in your company");
  }

  if (args.assigneeId != null) {
    await assertAssignable(db, { companyId, teamId, ownerId }, args.assigneeId);
  }

  return db.planEntry.create({
    data: {
      companyId, teamId, ownerId,
      title: args.title,
      kind: args.kind ?? "TASK",
      startAt: args.startAt ?? null,
      dueDate: args.dueDate ?? null,
      notes: args.notes ?? null,
      assigneeId: args.assigneeId ?? null,
    },
  });
}

// ONE SCOPED QUERY, which IS the authorization — not a findUnique followed by a check.
//
// account-tasks.ts:74-86 records what the other shape costs: resolving the row first and checking
// afterwards answers one error for a real id and another for an invented one, i.e. an id-probing
// oracle over every row in the org. Here the scope is INSIDE the WHERE, so both refuse identically.
export async function getPlanEntry(
  db: PrismaClient, user: SessionUser, id: string,
): Promise<PlanEntry | null> {
  return db.planEntry.findFirst({ where: scoped(user, { id }) });
}

export async function listPlanEntries(db: PrismaClient, user: SessionUser, opts?: {
  done?: boolean; from?: Date; to?: Date; ownerId?: string;
}): Promise<PlanEntry[]> {
  const where = scoped(user,
    opts?.done !== undefined ? { done: opts.done } : {},
    opts?.ownerId ? { ownerId: opts.ownerId } : {},
    // The window is read off `dueDate` (the END of the time box), which is the one column overdue
    // is computed from. An entry with no due date never falls in a window and is listed only by
    // an unfiltered read.
    opts?.from || opts?.to
      ? { dueDate: { ...(opts.from ? { gte: opts.from } : {}), ...(opts.to ? { lt: opts.to } : {}) } }
      : {},
  );
  return db.planEntry.findMany({
    where,
    orderBy: [{ done: "asc" }, { dueDate: { sort: "asc", nulls: "last" } }, { createdAt: "asc" }],
  });
}

// `completedAt` IS WRITTEN WITH `done`, ALWAYS, by both functions that can write `done`. It is the
// moment of the false -> true transition, which is what the dashboard counts a planner meeting by.
// Re-sending `done: true` for an entry already done keeps the original moment, so a redundant tick
// cannot move a meeting into a later period; un-ticking clears it.
// Done also ends a cancellation: the two can never both be true.
function completion(
  wasDone: boolean, done: boolean,
): { done: boolean; completedAt?: Date | null; cancelledAt?: null; cancelReason?: null } {
  if (!done) return { done, completedAt: null };
  return wasDone ? { done } : { done, completedAt: new Date(), cancelledAt: null, cancelReason: null };
}

export async function togglePlanEntry(
  db: PrismaClient, user: SessionUser, id: string, done: boolean,
): Promise<PlanEntry> {
  const found = await db.planEntry.findFirst({ where: scoped(user, { id }), select: { done: true } });
  // One message for both arms — "no such entry" and "not yours" must be the same answer, or the
  // difference between them is an id-probing oracle.
  if (!found) throw new NotFoundError("plan entry not in scope");
  return db.planEntry.update({ where: { id }, data: completion(found.done, done) });
}

export type UpdatePlanEntryInput = Partial<{
  title: string;
  kind: TaskKind;
  startAt: Date | null;
  dueDate: Date | null;
  notes: string | null;
  done: boolean;
  assigneeId: string | null;
}>;

// NO ownerId AND NO teamId. Those two are the row's whole visibility and they were written
// together from a validated pair; re-pointing one of them is a transfer, not an edit, and this
// feature has no transfer. Naming either must fail to compile.
export async function updatePlanEntry(
  db: PrismaClient, user: SessionUser, id: string, data: UpdatePlanEntryInput,
): Promise<PlanEntry> {
  const found = await db.planEntry.findFirst({
    where: scoped(user, { id }),
    select: { companyId: true, teamId: true, ownerId: true, done: true },
  });
  if (!found) throw new NotFoundError("plan entry not in scope");
  // Non-null: clearing the assignee is always allowed, so only a named one is checked.
  if (data.assigneeId != null) await assertAssignable(db, found, data.assigneeId);

  const update: Prisma.PlanEntryUncheckedUpdateInput = {};
  if (data.title !== undefined) update.title = data.title;
  if (data.kind !== undefined) update.kind = data.kind;
  if (data.startAt !== undefined) update.startAt = data.startAt;
  if (data.dueDate !== undefined) update.dueDate = data.dueDate;
  if (data.notes !== undefined) update.notes = data.notes;
  if (data.done !== undefined) Object.assign(update, completion(found.done, data.done));
  if (data.assigneeId !== undefined) update.assigneeId = data.assigneeId;
  return db.planEntry.update({ where: { id }, data: update });
}

export async function deletePlanEntry(db: PrismaClient, user: SessionUser, id: string): Promise<void> {
  const found = await db.planEntry.findFirst({ where: scoped(user, { id }), select: { id: true } });
  if (!found) throw new NotFoundError("plan entry not in scope");
  await db.planEntry.delete({ where: { id } });
}

// ONE implementation of "overdue" for all three tables, re-exported here exactly as
// account-tasks.ts does it. This used to be a third copy of the expression; tasks.ts isOverdue is
// the single definition and its parameter is structural ({ done, dueDate }), so a PlanEntry
// satisfies it as readily as a Task. Re-exported rather than dropped because
// `import { isOverdue } from "./plan-entries"` is the natural import at a planner call site, and
// because "computed at read time, never stored" only stays true while the expression lives in one
// place.
export { isOverdue } from "./tasks";
