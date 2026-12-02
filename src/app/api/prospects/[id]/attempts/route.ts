import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/db/client";
import { getSessionUser } from "@/lib/auth/session";
import { addAttempt } from "@/lib/tenant/prospects";
import { errorResponse, UnauthorizedError } from "@/lib/http";

const Body = z.object({
  channel: z.enum(["CALL", "SMS", "EMAIL", "VISIT"]),
  outcome: z.enum(["NO_ANSWER", "REACHED", "CALL_BACK", "MEETING_ARRANGED", "NOT_INTERESTED", "WRONG_CONTACT"]),
  note: z.string().trim().max(2000).nullish(),
  // An attempt records something that happened: a future time is a 400 here (the service refuses
  // it too, but as a 403 — the client should get the fixable answer).
  occurredAt: z.string().datetime().optional().refine(
    (v) => v === undefined || new Date(v).getTime() <= Date.now(), "occurredAt cannot be in the future",
  ),
});

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const user = await getSessionUser(); if (!user) throw new UnauthorizedError();
    const b = Body.parse(await req.json());
    const attempt = await addAttempt(prisma, user, (await params).id, {
      channel: b.channel, outcome: b.outcome, note: b.note,
      occurredAt: b.occurredAt ? new Date(b.occurredAt) : undefined,
    });
    return NextResponse.json(attempt, { status: 201 });
  } catch (e) {
    return errorResponse(e);
  }
}
