import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/db/client";
import { getSessionUser } from "@/lib/auth/session";
import { NoQualifyingStageError, promoteProspect } from "@/lib/tenant/prospects";
import { errorResponse, UnauthorizedError } from "@/lib/http";

// Same shape and rules as the planner's activity (api/work/plan): a non-TASK kind happens AT a
// time, so it needs startAt; dueAt is the end and must follow startAt.
const Body = z.object({
  // Optional: supplied when the prospect has no contact yet. Required by promotion either way.
  contactName: z.string().trim().max(200).nullable().optional(),
  phone: z.string().trim().max(50).nullable().optional(),
  nextActivity: z.object({
    kind: z.enum(["TASK", "CALL", "MEETING", "EMAIL"]),
    title: z.string().trim().min(1).max(120),
    startAt: z.string().datetime().optional(),
    dueAt: z.string().datetime(),
  }).superRefine((a, ctx) => {
    if (a.startAt && !(new Date(a.dueAt) > new Date(a.startAt))) {
      ctx.addIssue({ code: "custom", path: ["dueAt"], message: "dueAt must be after startAt" });
    }
    if (a.kind !== "TASK" && !a.startAt) {
      ctx.addIssue({ code: "custom", path: ["startAt"], message: `startAt is required for a ${a.kind}` });
    }
  }),
});

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const user = await getSessionUser(); if (!user) throw new UnauthorizedError();
    const { nextActivity: a, contactName, phone } = Body.parse(await req.json());
    const result = await promoteProspect(prisma, user, (await params).id, {
      kind: a.kind, title: a.title, dueAt: new Date(a.dueAt),
      startAt: a.startAt ? new Date(a.startAt) : null,
    }, { contactName, phone });
    return NextResponse.json({ leadId: result.leadId }, { status: 201 });
  } catch (e) {
    // A team-configuration problem the admin can fix, not a server fault. Mapped here because
    // http.ts is not this slice's file; ContactRequiredError / BuildingClaimedError go through
    // errorResponse (400 with `fields` / 409).
    if (e instanceof NoQualifyingStageError) {
      return NextResponse.json({ error: "no_qualifying_stage", message: e.message }, { status: 400 });
    }
    return errorResponse(e);
  }
}
