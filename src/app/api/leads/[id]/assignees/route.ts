import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/db/client";
import { getSessionUser } from "@/lib/auth/session";
import { NotFoundError } from "@/lib/auth/guards";
import { getLead, listLeadAssignees } from "@/lib/tenant/leads";
import {
  assignUserToLead, canManageLeadAssignees, listLeadAssigneeCandidates,
} from "@/lib/tenant/lead-assignments";
import { errorResponse, UnauthorizedError } from "@/lib/http";

// Who is on a lead besides its owner. Modelled on /api/accounts/[id]/assignments: no role list here,
// because leadScopeWhere refuses every role without a CRM and the service decides who may write.
//
// `candidates` is present ONLY for somebody who may change the list, and absent for an assignee.
export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const user = await getSessionUser(); if (!user) throw new UnauthorizedError();
    const { id } = await params;
    const lead = await getLead(prisma, user, id);
    if (!lead) throw new NotFoundError("lead not in scope");
    const assignees = await listLeadAssignees(prisma, user, id);
    if (!canManageLeadAssignees(user, lead)) return NextResponse.json({ assignees });
    return NextResponse.json({ assignees, candidates: await listLeadAssigneeCandidates(prisma, user, id) });
  } catch (e) { return errorResponse(e); }
}

const Body = z.object({ userId: z.string().min(1) }).strict();
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const user = await getSessionUser(); if (!user) throw new UnauthorizedError();
    const { userId } = Body.parse(await req.json());
    const { id } = await params;
    await assignUserToLead(prisma, user, id, userId);
    return NextResponse.json({ assignees: await listLeadAssignees(prisma, user, id) }, { status: 201 });
  } catch (e) { return errorResponse(e); }
}
