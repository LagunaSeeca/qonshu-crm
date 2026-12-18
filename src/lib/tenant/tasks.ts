import type { Lead, PrismaClient, Task, TaskKind } from "@prisma/client";
import { ForbiddenError, NotFoundError, type SessionUser } from "@/lib/auth/guards";
import { leadScopeWhere } from "./scope";
import { getLead } from "./leads";
import { bakuToday } from "@/lib/baku-time";

// Who may be handed a task on this lead: the people who can actually OPEN it.
//
// THE BUG THIS FIXES: the old check was `user.findFirst({ id: assigneeId, companyId })` — "any
// human in the org". Under the teams model that is the whole company, so a task could be
// assigned to a member of another team, or to a member of this team who is not the owner. Either
// way the assignee cannot see the lead (scope.ts: a MEMBER sees only its own rows), so the task
// shows up in their work list pointing at a 404 and the work is quietly lost.
//
// The visible set is exactly: the lead's OWNER, the people ASSIGNED to it (LeadAssignment), and the
// COMPANY_ADMINs ("Team Admins") of the lead's own team. A SUPER_ADMIN sees everything but is not assignable — it has no team and no
// work list of its own (see OWNABLE_ROLES in scope.ts).
async function assertAssignable(db: PrismaClient, lead: Lead, assigneeId: string): Promise<void> {
  if (assigneeId === lead.ownerId) return;
  const candidate = await db.user.findUnique({
    where: { id: assigneeId },
    select: { role: true, status: true, companyId: true, teamId: true },
  });
  // NotFoundError for "no such assignable user in this tenant" — unknown id, deactivated, or
  // another company's — so a caller cannot probe which of the three it was.
  if (!candidate || candidate.status !== "ACTIVE" || candidate.companyId !== lead.companyId) {
    throw new NotFoundError("assignee not in tenant");
  }
  // ForbiddenError, not NotFound: this is a real colleague the caller can legitimately see in
  // the picker, so the honest answer is "that person cannot open this lead", not "who?".
  // The team test covers the assignee too: an assignment never reaches across teams (scope.ts).
  const onTeam = candidate.teamId === lead.teamId;
  const canOpen = onTeam && (candidate.role === "COMPANY_ADMIN"
    || (await db.leadAssignment.count({ where: { leadId: lead.id, userId: assigneeId } })) > 0);
  if (!canOpen) {
    throw new ForbiddenError("assignee cannot see this lead");
  }
}

export type TaskArgs = {
  title: string;
  dueDate?: Date | null;
  assigneeId?: string | null;
  // The planner columns. Both default to the way a pre-planner row looks -- a plain TASK with no
  // start time -- so every existing caller keeps writing exactly the rows it used to.
  kind?: TaskKind;
  startAt?: Date | null;
  // Optional free-text note. Absent and null both store NULL.
  notes?: string | null;
};

export async function addTask(
  db: PrismaClient, user: SessionUser, leadId: string, args: TaskArgs,
): Promise<Task> {
  const lead = await getLead(db, user, leadId);
  if (!lead) throw new NotFoundError("lead not in scope");
  if (args.assigneeId != null) await assertAssignable(db, lead, args.assigneeId);
  return db.task.create({
    data: {
      companyId: lead.companyId, leadId, title: args.title,
      dueDate: args.dueDate ?? null, assigneeId: args.assigneeId ?? null,
      kind: args.kind ?? "TASK", startAt: args.startAt ?? null,
      notes: args.notes ?? null,
    },
  });
}

// Did somebody already log this very meeting by hand? `logged` is the parent's UNLINKED meeting rows.
//
// Same meeting = same title and same Baku day, where the day is today (what the tick would write) or
// the day the meeting was planned for: a Monday meeting logged on Monday and ticked off on Tuesday is
// still one meeting. Compared here rather than in SQL because the title match ignores case and
// surrounding spaces. Shared with account-tasks.ts.
export function loggedByHand(
  task: { title: string; startAt: Date | null; dueDate: Date | null },
  logged: { body: string; occurredAt: Date }[],
  now: Date,
): boolean {
  const title = (s: string) => s.trim().toLowerCase();
  const planned = task.startAt ?? task.dueDate;
  const days = [bakuToday(now), ...(planned ? [bakuToday(planned)] : [])];
  return logged.some((a) => title(a.body) === title(task.title) && days.includes(bakuToday(a.occurredAt)));
}

// THE BUG THIS FIXES: this used to be `task.findFirst({ id: taskId, companyId })` and nothing
// else — the task's PARENT LEAD was never consulted. Any MEMBER who knew (or guessed) a task id
// could tick off or un-tick any task anywhere in the organisation, including on leads in other
// teams they cannot even read. Routing the task through getLead applies the full scope: company,
// team, and own-rows-only for a MEMBER.
export async function toggleTask(db: PrismaClient, user: SessionUser, taskId: string, done: boolean): Promise<Task> {
  const { companyId } = leadScopeWhere(user);
  const found = await db.task.findFirst({ where: { id: taskId, companyId } });
  if (!found) throw new NotFoundError("task not in tenant");
  const lead = await getLead(db, user, found.leadId);
  // Same message as above on purpose: whether the task does not exist or belongs to a lead out
  // of scope, the caller learns only that it is not theirs.
  if (!lead) throw new NotFoundError("task not in tenant");

  // TICKING A PLANNED MEETING DONE ALSO LOGS THE MEETING. The dashboard's `meetingsDone` counts
  // Activity rows, not tasks, so without this a manager who planned every meeting in the planner
  // and ticked them all off would read zero meetings held. `kind` and `leadId` are both on the row,
  // so this needs no extra lookup, and the Activity is written in the SAME transaction as the
  // `done` flip -- there is no window in which the task is done and the meeting unlogged.
  //
  // THE ACTIVITY IS LINKED TO THE TASK (`sourceTaskId`, unique), and that link is the whole
  // mechanism: at most one Activity per task however often it is ticked, two meetings with the same
  // title never confused for one, and un-ticking removes exactly the row ticking wrote. A meeting
  // somebody logged by hand has no link and is never touched: if it records this same meeting (see
  // loggedByHand) the tick logs nothing, so the meeting counts once and un-ticking leaves it there.
  if (!done) {
    return db.$transaction(async (tx) => {
      const task = await tx.task.update({ where: { id: taskId }, data: { done: false } });
      // Not conditional on `kind`: the task may have been re-typed since it was ticked.
      await tx.activity.deleteMany({ where: { sourceTaskId: taskId } });
      return task;
    });
  }
  if (found.kind !== "MEETING") return db.task.update({ where: { id: taskId }, data: { done: true, cancelledAt: null, cancelReason: null } });
  return db.$transaction(async (tx) => {
    // A conditional update IS the false -> true transition, atomically: two concurrent ticks of the
    // same task cannot both match `done: false`, so only one of them logs the meeting.
    const flipped = await tx.task.updateMany({ where: { id: taskId, done: false }, data: { done: true, cancelledAt: null, cancelReason: null } });
    if (flipped.count === 1) {
      // THE COMPLETION MOMENT, not `startAt`: `occurredAt` is what the dashboard's period filter
      // reads, and a meeting ticked off today is work done today even if it had been planned for
      // some other date.
      const occurredAt = new Date();
      const logged = await tx.activity.findMany({
        where: { leadId: found.leadId, kind: "MEETING", sourceTaskId: null },
        select: { body: true, occurredAt: true },
      });
      if (!loggedByHand(found, logged, occurredAt)) {
        await tx.activity.upsert({
          where: { sourceTaskId: taskId },
          create: {
            companyId: lead.companyId, leadId: found.leadId, authorId: user.id, kind: "MEETING",
            body: found.title, occurredAt, sourceTaskId: taskId,
          },
          update: { occurredAt },
        });
      }
    }
    // Re-read rather than trusting `flipped`: updateMany returns a count, and this function's
    // contract is the row.
    return tx.task.findUniqueOrThrow({ where: { id: taskId } });
  });
}

// EDITING A TIME BOX. Same parent-first authorization as toggleTask -- the task id is trusted only
// after its lead has been resolved through getLead -- and deliberately NOT a `done` writer: ticking
// carries the Activity side effect above and stays in exactly one place.
export async function updateTask(
  db: PrismaClient, user: SessionUser, taskId: string,
  args: { title?: string; dueDate?: Date | null; startAt?: Date | null; kind?: TaskKind; assigneeId?: string | null; notes?: string | null },
): Promise<Task> {
  const { companyId } = leadScopeWhere(user);
  const found = await db.task.findFirst({ where: { id: taskId, companyId }, select: { leadId: true } });
  if (!found) throw new NotFoundError("task not in tenant");
  const lead = await getLead(db, user, found.leadId);
  if (!lead) throw new NotFoundError("task not in tenant");
  if (args.assigneeId != null) await assertAssignable(db, lead, args.assigneeId);
  return db.task.update({
    where: { id: taskId },
    data: {
      // Each key is applied only when PRESENT, so a partial edit cannot blank a column it never
      // mentioned. `null` IS a meaningful value here (clear the due date, the start, the assignee),
      // which is why the test is `!== undefined` rather than a truthiness check.
      ...(args.title !== undefined ? { title: args.title } : {}),
      ...(args.dueDate !== undefined ? { dueDate: args.dueDate } : {}),
      ...(args.startAt !== undefined ? { startAt: args.startAt } : {}),
      ...(args.kind !== undefined ? { kind: args.kind } : {}),
      ...(args.assigneeId !== undefined ? { assigneeId: args.assigneeId } : {}),
      ...(args.notes !== undefined ? { notes: args.notes } : {}),
    },
  });
}

export async function listTasks(db: PrismaClient, user: SessionUser, leadId: string): Promise<Task[]> {
  const lead = await getLead(db, user, leadId);
  if (!lead) return [];
  return db.task.findMany({
    where: { companyId: lead.companyId, leadId },
    orderBy: [{ done: "asc" }, { dueDate: { sort: "asc", nulls: "last" } }],
  });
}

// OVERDUE IS COMPUTED, NEVER STORED -- there is no status column and no cron, so this expression is
// the whole definition of the word and it must exist exactly ONCE. The parameter is STRUCTURAL
// rather than `Task` so this one implementation serves Task, AccountTask and PlanEntry alike
// (account-tasks.ts re-exports this very function). Do not write a second copy of the expression.
export type OverduePart = { done: boolean; dueDate: Date | null };

export function isOverdue(task: OverduePart): boolean {
  return !task.done && !!task.dueDate && task.dueDate < new Date();
}
