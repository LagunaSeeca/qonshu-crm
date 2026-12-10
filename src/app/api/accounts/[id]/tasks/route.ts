import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/db/client";
import { getSessionUser } from "@/lib/auth/session";
import { assertRole } from "@/lib/auth/guards";
import { addAccountTask, listAccountTasks } from "@/lib/tenant/account-tasks";
import { errorResponse, UnauthorizedError } from "@/lib/http";

export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const user = await getSessionUser(); if (!user) throw new UnauthorizedError();
    assertRole(user, ["COMPANY_ADMIN", "MEMBER", "SUPPORT"]);
    return NextResponse.json(await listAccountTasks(prisma, user, (await params).id));
  } catch (e) { return errorResponse(e); }
}
// Mirrors the lead task route: the two planner columns, both optional, the kind as a closed enum.
const Kind = z.enum(["TASK", "CALL", "MEETING", "EMAIL"]);
const Body = z.object({
  title: z.string().min(1),
  dueDate: z.string().datetime().optional(),
  assigneeId: z.string().optional(),
  kind: Kind.optional(),
  startAt: z.string().datetime().optional(),
  // Trimmed before the cap, so a note of 2000 spaces is stored as "" rather than a blank-looking row.
  notes: z.string().trim().max(2000).optional(),
});
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const user = await getSessionUser(); if (!user) throw new UnauthorizedError();
    assertRole(user, ["COMPANY_ADMIN", "MEMBER", "SUPPORT"]);
    const d = Body.parse(await req.json());
    const task = await addAccountTask(prisma, user, (await params).id, { title: d.title, dueDate: d.dueDate ? new Date(d.dueDate) : null, assigneeId: d.assigneeId, kind: d.kind, startAt: d.startAt ? new Date(d.startAt) : null, notes: d.notes });
    return NextResponse.json(task, { status: 201 });
  } catch (e) { return errorResponse(e); }
}
