import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/db/client";
import { getSessionUser } from "@/lib/auth/session";
import { deleteDeliverable, updateDeliverable } from "@/lib/tenant/deliverables";
import { UnauthorizedError } from "@/lib/http";
import { okrErrorResponse } from "../../_respond";
import { DeliverableBody } from "../../_schema";

export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const user = await getSessionUser(); if (!user) throw new UnauthorizedError();
    const row = await updateDeliverable(prisma, user, (await params).id, DeliverableBody.parse(await req.json()));
    return NextResponse.json({ id: row.id });
  } catch (e) { return okrErrorResponse(e); }
}

export async function DELETE(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const user = await getSessionUser(); if (!user) throw new UnauthorizedError();
    await deleteDeliverable(prisma, user, (await params).id);
    return new NextResponse(null, { status: 204 });
  } catch (e) { return okrErrorResponse(e); }
}
