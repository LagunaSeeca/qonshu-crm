import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/db/client";
import { getSessionUser } from "@/lib/auth/session";
import { moveLeadStage } from "@/lib/tenant/leads";
import { LeadDetailsSchema, parseLeadDetails, serializeLead } from "@/lib/tenant/lead-details";
import { errorResponse, UnauthorizedError } from "@/lib/http";

// `nextActivity` is fully optional now (owner decision); the service writes it only for a move
// that stays OPEN.
const NextActivity = z.object({
  kind: z.enum(["TASK", "CALL", "MEETING", "EMAIL"]),
  title: z.string().trim().min(1).max(120),
  startAt: z.string().datetime().optional(),
  dueAt: z.string().datetime(),
}).refine((a) => !a.startAt || new Date(a.dueAt) > new Date(a.startAt), {
  path: ["dueAt"], message: "dueAt must be after startAt",
});

const Body = LeadDetailsSchema.extend({
  toStageId: z.string().min(1),
  lostReason: z.string().optional(),
  nextActivity: NextActivity.optional(),
  // Trimmed; whitespace-only becomes "" and the service treats that as no note.
  note: z.string().trim().max(2000).optional(),
  // Only meaningful for a move into a WON stage; the service ignores it otherwise.
  wonDetails: z.object({
    takesOnlinePayments: z.boolean().nullable(),
    collectionMode: z.enum(["QONSHU", "SELF"]),
  }).optional(),
});
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const user = await getSessionUser(); if (!user) throw new UnauthorizedError();
    const body = Body.parse(await req.json());
    const { toStageId, lostReason, nextActivity, note, wonDetails } = body;
    // Body is `{ lead, autoConverted }`, not the bare lead: a move into Won also tries to create
    // the account, and that side effect is swallowed on failure (the stage move must stand alone).
    // `autoConverted` is how the client tells "Won, account ready" from "Won, no account" — the
    // board should surface the difference instead of reporting an unqualified success.
    const result = await moveLeadStage(prisma, user, (await params).id, toStageId, lostReason,
      nextActivity && {
        kind: nextActivity.kind, title: nextActivity.title, dueAt: new Date(nextActivity.dueAt),
        startAt: nextActivity.startAt ? new Date(nextActivity.startAt) : null,
      }, { note, wonDetails, details: parseLeadDetails(body) });
    return NextResponse.json({ ...result, lead: serializeLead(result.lead) });
  } catch (e) {
    return errorResponse(e);
  }
}
