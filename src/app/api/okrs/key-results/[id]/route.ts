import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/db/client";
import { getSessionUser } from "@/lib/auth/session";
import { deleteKeyResult, updateKeyResult } from "@/lib/tenant/okrs";
import { UnauthorizedError } from "@/lib/http";
import { okrErrorResponse } from "../../_respond";
import { UpdateKeyResultBody } from "../../_schema";

// Carries the manual-actual write too (`manualActual: null` clears it), so the board's inline
// "enter the figure" control and the edit form are one endpoint rather than two.
export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const user = await getSessionUser(); if (!user) throw new UnauthorizedError();
    const body = UpdateKeyResultBody.parse(await req.json());
    return NextResponse.json(await updateKeyResult(prisma, user, (await params).id, body));
  } catch (e) { return okrErrorResponse(e); }
}

export async function DELETE(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const user = await getSessionUser(); if (!user) throw new UnauthorizedError();
    await deleteKeyResult(prisma, user, (await params).id);
    return new NextResponse(null, { status: 204 });
  } catch (e) { return okrErrorResponse(e); }
}
