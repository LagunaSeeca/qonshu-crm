import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/db/client";
import { getSessionUser } from "@/lib/auth/session";
import { createDeliverable } from "@/lib/tenant/deliverables";
import { UnauthorizedError } from "@/lib/http";
import { okrErrorResponse } from "../_respond";
import { CreateDeliverableBody } from "../_schema";

export async function POST(req: NextRequest) {
  try {
    const user = await getSessionUser(); if (!user) throw new UnauthorizedError();
    const { fiscalYear, quarter, ...input } = CreateDeliverableBody.parse(await req.json());
    const row = await createDeliverable(prisma, user, { fy: fiscalYear, q: quarter }, input);
    return NextResponse.json({ id: row.id }, { status: 201 });
  } catch (e) { return okrErrorResponse(e); }
}
