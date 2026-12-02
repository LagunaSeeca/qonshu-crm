import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/db/client";
import { getSessionUser } from "@/lib/auth/session";
import { deleteAttempt } from "@/lib/tenant/prospects";
import { errorResponse, UnauthorizedError } from "@/lib/http";

export async function DELETE(
  _req: NextRequest, { params }: { params: Promise<{ id: string; attemptId: string }> },
) {
  try {
    const user = await getSessionUser(); if (!user) throw new UnauthorizedError();
    const { id, attemptId } = await params;
    await deleteAttempt(prisma, user, id, attemptId);
    return NextResponse.json({ ok: true });
  } catch (e) {
    return errorResponse(e);
  }
}
