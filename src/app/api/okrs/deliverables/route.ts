import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/db/client";
import { getSessionUser } from "@/lib/auth/session";
import { chooseDeliverables, createDeliverable } from "@/lib/tenant/deliverables";
import { UnauthorizedError } from "@/lib/http";
import { okrErrorResponse } from "../_respond";
import { ChooseDeliverablesBody, CreateDeliverableBody } from "../_schema";

/** Sets the quarter's whole selection at once. */
export async function PUT(req: NextRequest) {
  try {
    const user = await getSessionUser(); if (!user) throw new UnauthorizedError();
    const { fiscalYear, quarter, ids } = ChooseDeliverablesBody.parse(await req.json());
    await chooseDeliverables(prisma, user, { fy: fiscalYear, q: quarter }, ids);
    return new NextResponse(null, { status: 204 });
  } catch (e) { return okrErrorResponse(e); }
}

export async function POST(req: NextRequest) {
  try {
    const user = await getSessionUser(); if (!user) throw new UnauthorizedError();
    const { fiscalYear, quarter, ...input } = CreateDeliverableBody.parse(await req.json());
    const row = await createDeliverable(prisma, user, { fy: fiscalYear, q: quarter }, input);
    return NextResponse.json({ id: row.id }, { status: 201 });
  } catch (e) { return okrErrorResponse(e); }
}
