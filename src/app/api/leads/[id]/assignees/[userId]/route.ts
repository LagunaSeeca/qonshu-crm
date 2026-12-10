import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/db/client";
import { getSessionUser } from "@/lib/auth/session";
import { unassignUserFromLead } from "@/lib/tenant/lead-assignments";
import { errorResponse, UnauthorizedError } from "@/lib/http";

// Taking somebody off a lead. The scope (404) and then the owner/admin rule (403) are both applied
// inside the service.
export async function DELETE(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string; userId: string }> },
) {
  try {
    const user = await getSessionUser(); if (!user) throw new UnauthorizedError();
    const { id, userId } = await params;
    await unassignUserFromLead(prisma, user, id, userId);
    return NextResponse.json({ ok: true });
  } catch (e) { return errorResponse(e); }
}
