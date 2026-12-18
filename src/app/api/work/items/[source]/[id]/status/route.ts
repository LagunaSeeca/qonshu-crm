import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/db/client";
import { getSessionUser } from "@/lib/auth/session";
import { errorResponse, UnauthorizedError } from "@/lib/http";
import { setWorkItemStatus, WorkItemParams, WorkStatusBody } from "@/lib/tenant/work-status";

// PATCH /api/work/items/[source]/[id]/status   body { status, from?, reason? } (reason required for CANCELLED; from = status last seen; mismatch -> 409 {error:"status_changed", status})
// -> 200 { source, id, status }. 400 bad body or unknown source, 401, 404 for any id the caller
// cannot reach (real or invented: identical), 403 only for roles with no CRM at all.
// LOGGED_MEETING is history and not accepted as a source. Authorization lives in the services.
export async function PATCH(req: NextRequest, { params }: { params: Promise<{ source: string; id: string }> }) {
  try {
    const user = await getSessionUser(); if (!user) throw new UnauthorizedError();
    const { source, id } = WorkItemParams.parse(await params);
    const { status, from, reason } = WorkStatusBody.parse(await req.json());
    return NextResponse.json(await setWorkItemStatus(prisma, user, source, id, status, from, reason));
  } catch (e) { return errorResponse(e); }
}
