import type { Account, PrismaClient, AccountTask, TaskKind } from "@prisma/client";
import { assertCan, ForbiddenError, NotFoundError, type SessionUser } from "@/lib/auth/guards";
import { getAccountForView, getWritableAccount } from "./accounts";
import { loggedByHand } from "./tasks";

// Who may be handed a task on this account: the people who can actually OPEN it. Mirrors
// tasks.ts assertAssignable. The old check was "any user in the company", which under the teams
// model is the whole org: a member could assign work to another team's users, who cannot see the
// account (a MEMBER sees only accounts they manage), so the task became a dead link in their list.
//
// VISIBLE SET = the account's manager, PLUS anyone ASSIGNED to the account, PLUS the COMPANY_ADMINs
// of the account's own team. A PARTNER_VIEWER or SUPER_ADMIN is never assignable.
//
// THE ASSIGNMENT ARM IS NEW, and it is the same fact accountScopeWhere now reads: an
// AccountAssignment row is what puts a building in a MEMBER's or an ONBOARDING user's scope. So
// "can be given work here" and "can see this" are derived from ONE source rather than drifting —
// which is exactly the bug the old company-wide check had in the other direction. An assignment is
// checked against THIS account by its (accountId, userId) unique key, so being assigned to some
// other building grants nothing here.
//
// ONBOARDING IS REFUSED OUTRIGHT, assigned or not — and that is this file's own rule about dead
// links, applied to itself. The product decision: an onboarding user's work channel is the
// ONBOARDING CHECKLIST, whose steps already carry an assignee, a due date and a note
// (onboarding.ts assigneeSet, which DOES include them). Account tasks are the sales side's own
// to-do list on the building, and `GET /api/accounts/[id]/tasks` refuses this role — so being a
// valid assignee here while the list they would read it from answers 403 is EXACTLY the "dead link
// in their list" bug the paragraph above describes, just reached from the other direction. Fail
// closed: refuse the assignment rather than create a task nobody can see.
//
// Note what this does NOT widen: the candidate must still be an ACTIVE user of the account's own
// company.
async function assertAssignable(db: PrismaClient, account: Account, assigneeId: string): Promise<void> {
  if (assigneeId === account.accountManagerId) return;
  const candidate = await db.user.findUnique({
    where: { id: assigneeId },
    select: { role: true, status: true, companyId: true, teamId: true },
  });
  if (!candidate || candidate.status !== "ACTIVE" || candidate.companyId !== account.companyId) {
    throw new NotFoundError("assignee not in tenant");
  }
  if (candidate.role === "COMPANY_ADMIN" && candidate.teamId === account.teamId) return;
  // BEFORE the assignment lookup: an ONBOARDING user assigned to this very building would otherwise
  // pass on the next arm. ForbiddenError and not NotFoundError, matching the "assignee cannot see
  // this account" refusal below — the caller already knows the id is a real user in their company
  // (the tenancy check above answered that), so there is nothing left to probe for here.
  if (candidate.role === "ONBOARDING") {
    throw new ForbiddenError("onboarding staff are not account-task assignees — use the onboarding checklist");
  }
  // SUPPORT can open the building, but has no My Work page to find the task on, so a task handed to
  // them would be the same dead end. They add tasks for the people who work the building.
  if (candidate.role === "SUPPORT") {
    throw new ForbiddenError("support staff are not account-task assignees");
  }
  const assigned = await db.accountAssignment.findUnique({
    where: { accountId_userId: { accountId: account.id, userId: assigneeId } },
    select: { id: true },
  });
  if (assigned) return;
  throw new ForbiddenError("assignee cannot see this account");
}

// Same shape as tasks.ts TaskArgs, and for the same reason: `kind`/`startAt` default to a plain
// TASK with no start time, so every existing caller writes the row it always wrote.
export type AccountTaskArgs = {
  title: string;
  dueDate?: Date | null;
  assigneeId?: string | null;
  kind?: TaskKind;
  startAt?: Date | null;
  notes?: string | null;
};

export async function addAccountTask(db: PrismaClient, user: SessionUser, accountId: string, args: AccountTaskArgs): Promise<AccountTask> {
  const account = await getWritableAccount(db, user, accountId);
  if (!account) throw new NotFoundError("account not in scope");
  if (args.assigneeId != null) {
    await assertAssignable(db, account, args.assigneeId);
  }
  return db.accountTask.create({ data: { companyId: account.companyId, accountId, title: args.title, dueDate: args.dueDate ?? null, assigneeId: args.assigneeId ?? null, kind: args.kind ?? "TASK", startAt: args.startAt ?? null, notes: args.notes ?? null } });
}

// THE PARENT ACCOUNT IS THE AUTHORIZATION, not the companyId.
//
// This used to be `findFirst({ where: { id: taskId, companyId } })`. Under the old model companyId
// was the customer boundary, so that was a tenancy check. Under Teams it is the WHOLE ORG: every
// task in Qonshu matched, so any MEMBER could flip the state of any task on any account in any
// team just by naming its id — a task list they could never see, mutated by id. The row's own
// account is what decides, and getWritableAccount applies accountScopeWhere (manager-or-assigned
// for a MEMBER, own team for a team admin) PLUS the edit_accounts capability, so the parent is
// resolved FIRST and the child id trusted only after.
export async function toggleAccountTask(db: PrismaClient, user: SessionUser, taskId: string, done: boolean): Promise<AccountTask> {
  // THE CAPABILITY IS HOISTED ABOVE THE CHILD LOOKUP, and it has to be. getWritableAccount below
  // asserts it too (it is the chokepoint; do not remove it there), but it only runs once a task row
  // has been found — so leaving the check to it alone would answer ForbiddenError for a REAL task
  // id and NotFoundError for an invented one, i.e. an id-probing oracle over every account task in
  // the org for exactly the roles we are trying to keep out. Hoisted, the refusal is identical for
  // every id, because `edit_accounts` never looks at one.
  assertCan(user, "edit_accounts");
  const found = await db.accountTask.findUnique({ where: { id: taskId }, select: { accountId: true, companyId: true, title: true, kind: true, startAt: true, dueDate: true } });
  // One NotFoundError for both arms: "no such task" and "not your account" must be the same
  // answer, or the difference between them is an id-probing oracle over the whole org.
  if (!found || !(await getWritableAccount(db, user, found.accountId))) throw new NotFoundError("task not in scope");

  // The account-side mirror of tasks.ts toggleTask: ticking a planned MEETING done ALSO logs an
  // AccountActivity, in the SAME transaction, because the dashboard's `meetingsDone` counts activity
  // rows and not tasks. The row is linked by `sourceTaskId`, so it is logged at most once and
  // un-ticking removes exactly that row. A meeting already logged by hand is not logged again. See
  // the longer rationale on toggleTask.
  if (!done) {
    return db.$transaction(async (tx) => {
      const task = await tx.accountTask.update({ where: { id: taskId }, data: { done: false } });
      await tx.accountActivity.deleteMany({ where: { sourceTaskId: taskId } });
      return task;
    });
  }
  if (found.kind !== "MEETING") return db.accountTask.update({ where: { id: taskId }, data: { done: true, cancelledAt: null, cancelReason: null } });
  return db.$transaction(async (tx) => {
    const flipped = await tx.accountTask.updateMany({ where: { id: taskId, done: false }, data: { done: true, cancelledAt: null, cancelReason: null } });
    if (flipped.count === 1) {
      // THE COMPLETION MOMENT, not `startAt` -- the dashboard's period filter reads occurredAt, and a
      // meeting ticked off today is work done today.
      const occurredAt = new Date();
      const logged = await tx.accountActivity.findMany({
        where: { accountId: found.accountId, kind: "MEETING", sourceTaskId: null },
        select: { body: true, occurredAt: true },
      });
      if (!loggedByHand(found, logged, occurredAt)) {
        await tx.accountActivity.upsert({
          where: { sourceTaskId: taskId },
          create: {
            companyId: found.companyId, accountId: found.accountId, authorId: user.id,
            kind: "MEETING", body: found.title, occurredAt, sourceTaskId: taskId,
          },
          update: { occurredAt },
        });
      }
    }
    return tx.accountTask.findUniqueOrThrow({ where: { id: taskId } });
  });
}

// EDITING A TIME BOX on an account task. Same parent-first authorization as toggleAccountTask: the
// capability is hoisted above the child lookup (so the refusal cannot be used as an id oracle), the
// parent account is resolved through getWritableAccount, and `done` is deliberately not writable
// here -- ticking carries the AccountActivity side effect and stays in one place.
export async function updateAccountTask(
  db: PrismaClient, user: SessionUser, taskId: string,
  args: { title?: string; dueDate?: Date | null; startAt?: Date | null; kind?: TaskKind; assigneeId?: string | null; notes?: string | null },
): Promise<AccountTask> {
  assertCan(user, "edit_accounts");
  const found = await db.accountTask.findUnique({ where: { id: taskId }, select: { accountId: true } });
  if (!found) throw new NotFoundError("task not in scope");
  const account = await getWritableAccount(db, user, found.accountId);
  if (!account) throw new NotFoundError("task not in scope");
  if (args.assigneeId != null) await assertAssignable(db, account, args.assigneeId);
  return db.accountTask.update({
    where: { id: taskId },
    data: {
      // Present-key-only, so a partial edit cannot blank a column it never mentioned, while an
      // explicit `null` still clears one.
      ...(args.title !== undefined ? { title: args.title } : {}),
      ...(args.dueDate !== undefined ? { dueDate: args.dueDate } : {}),
      ...(args.startAt !== undefined ? { startAt: args.startAt } : {}),
      ...(args.kind !== undefined ? { kind: args.kind } : {}),
      ...(args.assigneeId !== undefined ? { assigneeId: args.assigneeId } : {}),
      ...(args.notes !== undefined ? { notes: args.notes } : {}),
    },
  });
}

export async function listAccountTasks(db: PrismaClient, user: SessionUser, accountId: string): Promise<AccountTask[]> {
  const account = await getAccountForView(db, user, accountId);
  if (!account) return [];
  return db.accountTask.findMany({ where: { companyId: account.companyId, accountId }, orderBy: [{ done: "asc" }, { dueDate: { sort: "asc", nulls: "last" } }] });
}

// ONE implementation of "overdue" for all three tables. This used to be a second copy of the
// expression; it is now a re-export of tasks.ts isOverdue, whose parameter is structural
// ({ done, dueDate }) so AccountTask and PlanEntry satisfy it as readily as Task. Re-exported
// rather than deleted because `import { isOverdue } from "./account-tasks"` is the natural import
// at an account call site, and because "computed at read time" only stays true while the
// expression lives in a single place.
export { isOverdue } from "./tasks";
