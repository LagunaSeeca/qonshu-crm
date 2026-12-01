import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/db/client";
import { getSessionUser } from "@/lib/auth/session";
import { moveLeadStage } from "@/lib/tenant/leads";
import { errorResponse, UnauthorizedError } from "@/lib/http";

// `nextActivity` is OPTIONAL IN THE SCHEMA and REQUIRED IN THE SERVICE for a move into an OPEN
// stage. It cannot be required here: whether the follow-up is needed depends on the TARGET STAGE'S
// TYPE, and a stage's type is a database fact this handler has not read. A move to Won or Lost
// legitimately carries none, and making the field mandatory in the schema would break the Won
// button for a rule that does not apply to it.
const NextActivity = z.object({
  kind: z.enum(["TASK", "CALL", "MEETING", "EMAIL"]),
  title: z.string().trim().min(1).max(120),
  startAt: z.string().datetime().optional(),
  dueAt: z.string().datetime(),
}).refine((a) => !a.startAt || new Date(a.dueAt) > new Date(a.startAt), {
  path: ["dueAt"], message: "dueAt must be after startAt",
});

const Body = z.object({
  toStageId: z.string().min(1),
  lostReason: z.string().optional(),
  nextActivity: NextActivity.optional(),
});
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const user = await getSessionUser(); if (!user) throw new UnauthorizedError();
    const { toStageId, lostReason, nextActivity } = Body.parse(await req.json());
    // Body is `{ lead, autoConverted }`, not the bare lead: a move into Won also tries to create
    // the account, and that side effect is swallowed on failure (the stage move must stand alone).
    // `autoConverted` is how the client tells "Won, account ready" from "Won, no account" — the
    // board should surface the difference instead of reporting an unqualified success.
    const result = await moveLeadStage(prisma, user, (await params).id, toStageId, lostReason,
      nextActivity && {
        kind: nextActivity.kind, title: nextActivity.title, dueAt: new Date(nextActivity.dueAt),
        startAt: nextActivity.startAt ? new Date(nextActivity.startAt) : null,
      });
    return NextResponse.json(result);
  } catch (e) {
    return errorResponse(e);
  }
}
