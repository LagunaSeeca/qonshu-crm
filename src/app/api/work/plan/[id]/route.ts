import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/db/client";
import { getSessionUser } from "@/lib/auth/session";
import { deletePlanEntry, togglePlanEntry, updatePlanEntry } from "@/lib/tenant/plan-entries";
import { errorResponse, UnauthorizedError } from "@/lib/http";

// PATCH / DELETE /api/work/plan/[id] — the two calls a FREE-STANDING plan entry had no route for.
//
// THE BUG THIS CLOSES: `POST /api/work/plan` with `mode: "NONE"` writes a PlanEntry, and the Plan
// dialog's "No building" mode is reachable by any MEMBER. The toggle, edit and delete services
// existed and were tested, but nothing was wired to them — so an entry could be created and then
// never cleared. It sat in My Work's overdue group forever and permanently inflated
// `dashboard.activity.openTasks` / `overdueTasks`, fixable only by hand in SQL.
//
// A PlanEntry is NOT a Task: it has no parent lead or account, so there is no `[id]/tasks/[taskId]`
// shape to hang it off. Its own (companyId, teamId, ownerId) columns ARE its visibility, which is
// why this is a top-level id route.
//
// NO ROLE GATE HERE, matching POST /api/work/plan. Every service below opens with ONE scoped
// `findFirst` built from `leadScopeWhere`, and that query IS the authorization: the scope cannot be
// satisfied by a row the caller may not see, and it throws for PARTNER_VIEWER, for ONBOARDING and
// for a session with no company before it has looked at the id at all. A second check here would be
// a copy that can drift from the one that actually protects the row — and it is also what would
// create an id-probing oracle, because a route-level check answering before the scoped read would
// distinguish a real out-of-scope id from an invented one. As it stands both refuse identically:
// `NotFoundError("plan entry not in scope")` → 404 `{"error":"not_found"}`.

const Kind = z.enum(["TASK", "CALL", "MEETING", "EMAIL"]);

// PRESENT-KEY-ONLY, the same semantics as updateTask / updateAccountTask: a key the body never
// mentions is left alone, while an explicit `null` clears the column. `.optional()` is "absent";
// `.nullable()` is "clear it".
//
// `dueAt` is the request's name for the END of the time box (it is `dueAt` in POST /api/work/plan
// too), and the column behind it is `dueDate` — the only column overdue is ever computed from.
//
// NO ownerId AND NO assigneeId. Re-pointing the owner is a transfer, not an edit, and
// UpdatePlanEntryInput refuses to compile with one; `assigneeId` is left out of the HTTP surface
// deliberately — the planner has no delegate-this-entry UI, and accepting it here would be an
// untested write path into assertAssignable.
const Body = z.object({
  done: z.boolean().optional(),
  title: z.string().trim().min(1).max(120).optional(),
  kind: Kind.optional(),
  startAt: z.string().datetime().nullable().optional(),
  dueAt: z.string().datetime().nullable().optional(),
  notes: z.string().trim().max(2000).nullable().optional(),
}).superRefine((b, ctx) => {
  // An empty body is a request that means nothing; answer 400 rather than echo the row back as if
  // something had been saved.
  if (Object.keys(b).length === 0) {
    ctx.addIssue({ code: "custom", message: "nothing to update" });
  }
  // The time box must stay a box — but only checkable when the body supplies BOTH ends. A partial
  // edit that moves one end alone is accepted (same as updateTask, which has no cross-field check
  // at all): the other end is not in the request, and reading it back to validate against would be
  // a check this route cannot make atomically with the write.
  if (b.startAt != null && b.dueAt != null && !(new Date(b.dueAt) > new Date(b.startAt))) {
    ctx.addIssue({ code: "custom", path: ["dueAt"], message: "dueAt must be after startAt" });
  }
});

const when = (v: string | null | undefined) => (v === undefined ? undefined : v === null ? null : new Date(v));

export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const user = await getSessionUser(); if (!user) throw new UnauthorizedError();
    const { id } = await params;
    const b = Body.parse(await req.json());

    // A DONE-ONLY BODY IS A TOGGLE — `{ done: boolean }` is the contract the planner's checkbox
    // speaks, and togglePlanEntry is the service written for exactly it. Anything that also edits a
    // field goes through updatePlanEntry, which applies `done` identically. Both open with the same
    // scoped `findFirst` and throw the same NotFoundError, so the two paths cannot answer
    // differently about whether an entry is reachable.
    if (b.done !== undefined && Object.keys(b).length === 1) {
      return NextResponse.json(await togglePlanEntry(prisma, user, id, b.done));
    }
    return NextResponse.json(await updatePlanEntry(prisma, user, id, {
      ...(b.done !== undefined ? { done: b.done } : {}),
      ...(b.title !== undefined ? { title: b.title } : {}),
      ...(b.kind !== undefined ? { kind: b.kind } : {}),
      ...(b.startAt !== undefined ? { startAt: when(b.startAt) } : {}),
      ...(b.dueAt !== undefined ? { dueDate: when(b.dueAt) } : {}),
      ...(b.notes !== undefined ? { notes: b.notes } : {}),
    }));
  } catch (e) { return errorResponse(e); }
}

export async function DELETE(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const user = await getSessionUser(); if (!user) throw new UnauthorizedError();
    await deletePlanEntry(prisma, user, (await params).id);
    // 204: the entry is gone, there is no representation left to return.
    return new NextResponse(null, { status: 204 });
  } catch (e) { return errorResponse(e); }
}
