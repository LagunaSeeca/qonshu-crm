import type { PrismaClient } from "@prisma/client";
import { z } from "zod";
import { assertCan, ForbiddenError, NotFoundError, type SessionUser } from "@/lib/auth/guards";
import { leadScopeWhere, resolveAssignableOwner } from "./scope";
import { getLead } from "./leads";
import { getWritableAccount } from "./accounts";
import { updateTask } from "./tasks";
import { updateAccountTask } from "./account-tasks";
import { deletePlanEntry, updatePlanEntry } from "./plan-entries";
import { assertCanWriteParentTasks, readWritableItem } from "./work-status";

// EDIT / DELETE A BOARD CARD (tasks, planned meetings, free-standing entries). Building plans have
// their own routes (/api/prospect-plans/[id]); logged meetings are history and cannot be touched.
// Each service below is the same parent-first, scoped lookup the table's own edit uses, so the
// permission is exactly canEdit and a real out-of-scope id answers like an invented one (404).

export const ITEM_SOURCES = ["LEAD_TASK", "ACCOUNT_TASK", "PLAN_ENTRY"] as const;
export type ItemSource = (typeof ITEM_SOURCES)[number];
export const ItemParams = z.object({ source: z.enum(ITEM_SOURCES), id: z.string().min(1).max(64) });

// PRESENT-KEY-ONLY (absent = leave alone, null = clear), like /api/work/plan/[id]. `dueDate` is the END
// of the time box (the only column overdue reads); both ends are ISO instants.
export const ItemPatchBody = z.object({
  title: z.string().trim().min(1).max(120).optional(),
  notes: z.string().trim().max(2000).nullable().optional(),
  startAt: z.string().datetime().nullable().optional(),
  dueDate: z.string().datetime().nullable().optional(),
  assigneeId: z.string().min(1).nullable().optional(),
}).superRefine((b, ctx) => {
  if (Object.keys(b).length === 0) ctx.addIssue({ code: "custom", message: "nothing to update" });
  if (b.startAt != null && b.dueDate != null && !(new Date(b.dueDate) > new Date(b.startAt))) {
    ctx.addIssue({ code: "custom", path: ["dueDate"], message: "dueDate must be after startAt" });
  }
});
export type ItemPatch = z.infer<typeof ItemPatchBody>;

const when = (v: string | null | undefined) => (v === undefined ? undefined : v === null ? null : new Date(v));

// The chosen person cannot open that lead / building. 403 {error:"assignee_no_access"} (http.ts).
export class AssigneeNoAccessError extends ForbiddenError {}

export async function updateWorkItem(
  db: PrismaClient, user: SessionUser, source: ItemSource, id: string, b: ItemPatch,
) {
  // AUTHORIZED READ FIRST (404 for anything out of scope); every check below may use the row.
  const cur = await readWritableItem(db, user, source, id);

  // MERGED DATE CHECK, only when this request changes a date.
  if (b.startAt !== undefined || b.dueDate !== undefined) {
    const start = b.startAt !== undefined ? when(b.startAt) : cur.startAt;
    const end = b.dueDate !== undefined ? when(b.dueDate) : cur.dueDate;
    const fail = (path: string, message: string) => { throw new z.ZodError([{ code: "custom", path: [path], message }]); };
    if (start && end && !(end > start)) fail("dueDate", "dueDate must be after startAt");
    // A MEETING is something that happens AT a time: it may not lose all of it. A meeting that only
    // ever had a dueDate stays editable (its start is already null).
    if (cur.kind === "MEETING" && !start && !end) fail("dueDate", "a meeting needs a time");
  }

  const args = {
    ...(b.title !== undefined ? { title: b.title } : {}),
    ...(b.notes !== undefined ? { notes: b.notes } : {}),
    ...(b.startAt !== undefined ? { startAt: when(b.startAt) } : {}),
    ...(b.dueDate !== undefined ? { dueDate: when(b.dueDate) } : {}),
  };
  if (source === "PLAN_ENTRY") {
    if (b.assigneeId == null) {
      return updatePlanEntry(db, user, id, { ...args, ...(b.assigneeId === null ? { assigneeId: null } : {}) });
    }
    // HAND-OVER: owner, team and assignee move TOGETHER, so the entry leaves the old person's board
    // and lands on the new one's. Only an admin may; resolveAssignableOwner checks the target is on
    // their team (a super admin: in their company).
    if (user.role === "MEMBER") throw new ForbiddenError("only a team admin can hand an entry over");
    const owner = await resolveAssignableOwner(db, user, b.assigneeId);
    await updatePlanEntry(db, user, id, args);
    return db.planEntry.update({
      where: { id }, data: { ownerId: owner.ownerId, teamId: owner.teamId, assigneeId: owner.ownerId },
    });
  }
  const withAssignee = { ...args, ...(b.assigneeId !== undefined ? { assigneeId: b.assigneeId } : {}) };
  try {
    return source === "LEAD_TASK"
      ? await updateTask(db, user, id, withAssignee)
      : await updateAccountTask(db, user, id, withAssignee);
  } catch (e) {
    // Role was checked by readWritableItem, so a refusal while naming an assignee is "cannot see it".
    if (b.assigneeId != null && e instanceof ForbiddenError) throw new AssigneeNoAccessError(e.message);
    throw e;
  }
}

// Deletes the TASK ONLY. An Activity its tick logged stays: Activity.sourceTaskId is ON DELETE SET
// NULL ("deleting the task keeps the record that the meeting happened").
export async function deleteWorkItem(
  db: PrismaClient, user: SessionUser, source: ItemSource, id: string,
): Promise<void> {
  if (source === "PLAN_ENTRY") return deletePlanEntry(db, user, id);
  assertCanWriteParentTasks(user);
  if (source === "LEAD_TASK") {
    const { companyId } = leadScopeWhere(user);
    const found = await db.task.findFirst({ where: { id, companyId }, select: { leadId: true } });
    if (!found || !(await getLead(db, user, found.leadId))) throw new NotFoundError("task not in tenant");
    await db.task.delete({ where: { id } });
    return;
  }
  assertCan(user, "edit_accounts");
  const found = await db.accountTask.findUnique({ where: { id }, select: { accountId: true } });
  if (!found || !(await getWritableAccount(db, user, found.accountId))) throw new NotFoundError("task not in scope");
  await db.accountTask.delete({ where: { id } });
}
