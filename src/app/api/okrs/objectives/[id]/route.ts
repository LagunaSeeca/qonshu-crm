import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/db/client";
import { getSessionUser } from "@/lib/auth/session";
import { deleteObjective, updateObjective } from "@/lib/tenant/okrs";
import { UnauthorizedError } from "@/lib/http";
import { okrErrorResponse } from "../../_respond";
import { UpdateObjectiveBody } from "../../_schema";

// `manage_okrs` is asserted in the service BEFORE the id is resolved, and the lookup is scoped by
// companyId, so another company's objective is a 404 here and never a 403.
export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const user = await getSessionUser(); if (!user) throw new UnauthorizedError();
    const body = UpdateObjectiveBody.parse(await req.json());
    return NextResponse.json(await updateObjective(prisma, user, (await params).id, body));
  } catch (e) { return okrErrorResponse(e); }
}

export async function DELETE(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const user = await getSessionUser(); if (!user) throw new UnauthorizedError();
    await deleteObjective(prisma, user, (await params).id);
    return new NextResponse(null, { status: 204 });
  } catch (e) { return okrErrorResponse(e); }
}
