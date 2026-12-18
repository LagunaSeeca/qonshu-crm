import type { PrismaClient } from "@prisma/client";
import { z } from "zod";
import { assertCan, isAdmin, ForbiddenError, NotFoundError, type SessionUser } from "@/lib/auth/guards";
import { CANCEL_REASON_MAX, WORK_STATUSES, isClosed, workStatus, type WorkStatus } from "@/lib/work-board-types";
import { toggleTask } from "./tasks";
import { getLead } from "./leads";
import { getWritableAccount } from "./accounts";
import { leadScopeWhere, planEntryScopeWhere } from "./scope";
import { toggleAccountTask } from "./account-tasks";
import { getPlanEntry, togglePlanEntry } from "./plan-entries";

// MOVING A CARD BETWEEN COLUMNS. PATCH /api/work/items/[source]/[id]/status.
//
// Status is DERIVED (work-board-types.ts workStatus): `done` (a plan's `completedAt`) wins, else
// `startedAt` set means IN_PROGRESS, else TODO. So a move is two facts to write:
//   done      -- through the EXISTING toggle service of each table, never a raw update, because ticking
//                a MEETING task writes an Activity and un-ticking removes it, and PlanEntry keeps
//                `completedAt` in step. Those services are also the authorization: parent-first, the
//                same refusal (NotFoundError -> 404) for a real out-of-scope id and an invented one.
//   startedAt -- set on IN_PROGRESS (kept if already set, so repeating the move does not reset it),
//                cleared on TODO, and left alone on DONE (a finished card remembers it was started).
//   cancelledAt, cancelReason -- set together on CANCELLED, cleared on every other status. `startedAt` is
//                kept, as on DONE.
// The toggle ALWAYS runs first, even when `done` will not change, because it is the permission check
// for the startedAt write that follows. It is idempotent: ticking a done task re-matches nothing in
// toggleTask's conditional update, so the same status twice logs ONE meeting.

export const EDITABLE_WORK_SOURCES = ["LEAD_TASK", "ACCOUNT_TASK", "PLAN_ENTRY", "BUILDING_PLAN"] as const;
export type EditableWorkSource = (typeof EDITABLE_WORK_SOURCES)[number];

// WHO MAY WRITE LEAD AND ACCOUNT TASKS from the board: whoever the existing task routes admit. They
// say assertRole(COMPANY_ADMIN, MEMBER), and assertRole lets a SUPER_ADMIN through any list that
// admits a COMPANY_ADMIN (guards.ts), so the super admin is in here too. SUPPORT has no board.
// PlanEntry and building plans have no role gate (their scope is the gate).
export function canWriteParentTasks(user: SessionUser): boolean {
  return isAdmin(user) || user.role === "MEMBER";
}
export function assertCanWriteParentTasks(user: SessionUser): void {
  if (!canWriteParentTasks(user)) throw new ForbiddenError("this role cannot edit tasks");
}

export const WorkStatusBody = z.object({
  status: z.enum(WORK_STATUSES),
  // The status the client last SAW. If the row has moved on, nothing is written and the answer is 409.
  from: z.enum(WORK_STATUSES).optional(),
  // Why it was called off. Required for CANCELLED and meaningless for anything else.
  reason: z.string().trim().max(CANCEL_REASON_MAX).optional(),
}).superRefine((b, ctx) => {
  if (b.status === "CANCELLED" && !b.reason) ctx.addIssue({ code: "custom", path: ["reason"], message: "reason is required to cancel" });
});
export const WorkItemParams = z.object({
  source: z.enum(EDITABLE_WORK_SOURCES), id: z.string().min(1).max(64),
});

export type WorkStatusResult = { source: EditableWorkSource; id: string; status: WorkStatus };

// Somebody else moved the card first. Mapped to 409 {error:"status_changed", status} in http.ts.
export class WorkStatusChangedError extends Error {
  constructor(public readonly status: WorkStatus) { super("status_changed"); }
}

export type WritableItem = {
  done: boolean; startedAt: Date | null; cancelledAt: Date | null;
  kind: "TASK" | "CALL" | "MEETING" | "EMAIL" | null; startAt: Date | null; dueDate: Date | null;
};

// THE AUTHORIZED READ: the row, only if the caller may write it -- the same parent-first scoped lookup
// each table's own toggle/edit uses, so an out-of-scope id and an invented one both throw
// NotFoundError. Everything after it (status check, merged date check) may therefore speak about the
// row without revealing anything about ids the caller cannot reach.
export async function readWritableItem(
  db: PrismaClient, user: SessionUser, source: EditableWorkSource, id: string,
): Promise<WritableItem> {
  if (source === "LEAD_TASK") {
    assertCanWriteParentTasks(user);
    const { companyId } = leadScopeWhere(user);
    const t = await db.task.findFirst({ where: { id, companyId } });
    if (!t || !(await getLead(db, user, t.leadId))) throw new NotFoundError("task not in tenant");
    return t;
  }
  if (source === "ACCOUNT_TASK") {
    assertCanWriteParentTasks(user);
    assertCan(user, "edit_accounts");
    const t = await db.accountTask.findUnique({ where: { id } });
    if (!t || !(await getWritableAccount(db, user, t.accountId))) throw new NotFoundError("task not in scope");
    return t;
  }
  if (source === "PLAN_ENTRY") {
    const e = await getPlanEntry(db, user, id);
    if (!e) throw new NotFoundError("plan entry not in scope");
    return e;
  }
  const p = await db.prospectPlan.findFirst({
    where: { AND: [planEntryScopeWhere(user), { id }] },
    select: { startedAt: true, completedAt: true, cancelledAt: true },
  });
  if (!p) throw new NotFoundError("plan not in scope");
  return { done: p.completedAt != null, startedAt: p.startedAt, cancelledAt: p.cancelledAt, kind: null, startAt: null, dueDate: null };
}

// ONE MOVE AT A TIME PER CARD. A transaction-scoped advisory lock keyed on the card serializes
// status requests, so "read the current status, compare with `from`, write" cannot interleave with
// another status request for the same card. (The services below run on their own connections and are
// not blocked: only status requests queue behind each other.)
async function withCardLock<T>(db: PrismaClient, key: string, fn: () => Promise<T>): Promise<T> {
  return db.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${key}))`;
    return fn();
  }, { timeout: 20_000 });
}

export async function setWorkItemStatus(
  db: PrismaClient, user: SessionUser, source: EditableWorkSource, id: string, status: WorkStatus,
  from?: WorkStatus, reason?: string,
): Promise<WorkStatusResult> {
  const why = status === "CANCELLED" ? reason?.trim() : undefined;
  if (status === "CANCELLED" && !why) throw new RangeError("reason is required to cancel");
  // Authorize BEFORE locking or comparing anything: a 409 must never answer for an id the caller
  // cannot reach.
  await readWritableItem(db, user, source, id);
  return withCardLock(db, `${source}:${id}`, async () => {
    const cur = await readWritableItem(db, user, source, id);
    const curStatus = workStatus(cur);
    if (from !== undefined && from !== curStatus) throw new WorkStatusChangedError(curStatus);
    // UN-COMPLETING IS EXPLICIT. TODO <-> IN_PROGRESS must never reopen a card somebody else has
    // finished (it would also delete the meeting their tick logged) or cancelled (it would lose the
    // reason), so leaving either needs the client to say it saw that status.
    if (isClosed(curStatus) && status !== curStatus && from !== curStatus) throw new WorkStatusChangedError(curStatus);
    if (curStatus === status) return { source, id, status };

    const wantDone = status === "DONE";
    const startedAt = status === "IN_PROGRESS" ? cur.startedAt ?? new Date() : status === "TODO" ? null : cur.startedAt;
    const facts = { startedAt, cancelledAt: why ? new Date() : null, cancelReason: why ?? null };
    // Through the table's own toggle whenever `done` changes: it logs / removes the MEETING activity.
    if (cur.done !== wantDone) {
      if (source === "LEAD_TASK") await toggleTask(db, user, id, wantDone);
      else if (source === "ACCOUNT_TASK") await toggleAccountTask(db, user, id, wantDone);
      else if (source === "PLAN_ENTRY") await togglePlanEntry(db, user, id, wantDone);
    }
    if (source === "LEAD_TASK") await db.task.update({ where: { id }, data: facts });
    else if (source === "ACCOUNT_TASK") await db.accountTask.update({ where: { id }, data: facts });
    else if (source === "PLAN_ENTRY") await db.planEntry.update({ where: { id }, data: facts });
    else await db.prospectPlan.update({ where: { id }, data: { ...facts, completedAt: wantDone ? new Date() : null } });
    return { source, id, status };
  });
}
