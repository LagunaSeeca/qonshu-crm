import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/db/client";
import { getSessionUser } from "@/lib/auth/session";
import { getLead, updateLead, deleteLead, moveLeadStage } from "@/lib/tenant/leads";
import { LeadDetailsSchema, parseLeadDetails, serializeLead } from "@/lib/tenant/lead-details";
import { errorResponse, NotFoundError, UnauthorizedError } from "@/lib/http";

export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const user = await getSessionUser(); if (!user) throw new UnauthorizedError();
    const lead = await getLead(prisma, user, (await params).id);
    if (!lead) return NextResponse.json({ error: "not_found" }, { status: 404 });
    return NextResponse.json(serializeLead(lead));
  } catch (e) { return errorResponse(e); }
}
// `companyName` is no longer nullable: it is the building name this lead claims, and a lead
// without one has no claim. It may be CHANGED (which re-runs the claim guard in updateLead) but
// not cleared.
//
// `ownerId` is still accepted here, but updateLead now rejects it for a MEMBER: handing a lead
// to someone else is a team-admin action. Before, any member who could see a lead could PATCH
// its owner — and under the team scope rules would then never see it again.
const Patch = LeadDetailsSchema.extend({
  // Optional stage move in the same request (the move rules, incl. meeting/contact gates, apply).
  stageId: z.string().min(1).optional(),
  title: z.string().min(1).optional(),
  // NULLABLE: clearing the contact name is a legitimate edit. updateLead refuses it — 400
  // `contact_required` naming the field — only while the lead sits in a stage whose
  // `requiresContact` is set, which again is a fact this schema cannot know.
  contactName: z.string().nullable().optional(),
  email: z.string().email().nullable().optional(), phone: z.string().nullable().optional(),
  companyName: z.string().trim().min(1).optional(), source: z.string().nullable().optional(),
  priority: z.enum(["LOW","MEDIUM","HIGH"]).optional(),
  ownerId: z.string().optional(), expectedCloseDate: z.string().datetime().nullable().optional(),
  // See the POST route: only read when the SUPER_ADMIN names itself as the owner. Omitted, the
  // lead keeps the team it already has.
  teamId: z.string().optional(),
});
export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const user = await getSessionUser(); if (!user) throw new UnauthorizedError();
    const parsed = Patch.parse(await req.json());
    const { meetingAt: _ma, stageId, ...d } = parsed;
    const id = (await params).id;
    const details = parseLeadDetails(parsed);
    const fields = { ...d, expectedCloseDate: d.expectedCloseDate === undefined ? undefined : d.expectedCloseDate ? new Date(d.expectedCloseDate) : null };
    const current = await getLead(prisma, user, id);
    if (!current) throw new NotFoundError("lead not in scope");
    if (!stageId || stageId === current.stageId) {
      const lead = await updateLead(prisma, user, id, { ...fields, ...details });
      return NextResponse.json(serializeLead(lead));
    }
    // Stage change: edit the plain fields first (contact details may be what the gate needs), then
    // move, carrying the meeting/hardware details so the meeting rule sees them in the same request.
    await updateLead(prisma, user, id, fields);
    const moved = await moveLeadStage(prisma, user, id, stageId, undefined, undefined, { details });
    const lead = moved.lead;
    return NextResponse.json(serializeLead(lead));
  } catch (e) { return errorResponse(e); }
}
export async function DELETE(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const user = await getSessionUser(); if (!user) throw new UnauthorizedError();
    await deleteLead(prisma, user, (await params).id);
    return NextResponse.json({ ok: true });
  } catch (e) { return errorResponse(e); }
}
