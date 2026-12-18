import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/db/client";
import { getSessionUser } from "@/lib/auth/session";
import { errorResponse, UnauthorizedError } from "@/lib/http";
import { deleteWorkItem, ItemParams, ItemPatchBody, updateWorkItem } from "@/lib/tenant/work-items";

type Ctx = { params: Promise<{ source: string; id: string }> };

// PATCH  /api/work/items/[source]/[id]  body { title?, notes?, startAt?, dueDate?, assigneeId? } -> 200 row
// DELETE /api/work/items/[source]/[id]                                                          -> 204
// source: LEAD_TASK | ACCOUNT_TASK | PLAN_ENTRY. Errors: 400 bad source/body, 401, 403 (role cannot edit
// tasks, or assignee cannot see the record), 404 (out of scope or invented id, identical).
export async function PATCH(req: NextRequest, { params }: Ctx) {
  try {
    const user = await getSessionUser(); if (!user) throw new UnauthorizedError();
    const { source, id } = ItemParams.parse(await params);
    return NextResponse.json(await updateWorkItem(prisma, user, source, id, ItemPatchBody.parse(await req.json())));
  } catch (e) { return errorResponse(e); }
}

export async function DELETE(_req: NextRequest, { params }: Ctx) {
  try {
    const user = await getSessionUser(); if (!user) throw new UnauthorizedError();
    const { source, id } = ItemParams.parse(await params);
    await deleteWorkItem(prisma, user, source, id);
    return new NextResponse(null, { status: 204 });
  } catch (e) { return errorResponse(e); }
}
