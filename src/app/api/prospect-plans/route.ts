import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/db/client";
import { getSessionUser } from "@/lib/auth/session";
import { createPlan, listPlans } from "@/lib/tenant/prospect-plans";
import { errorResponse, UnauthorizedError } from "@/lib/http";

// Validation (required name/dates, endDate >= startDate) and authorization both live in the service.
export async function GET() {
  try {
    const user = await getSessionUser(); if (!user) throw new UnauthorizedError();
    return NextResponse.json(await listPlans(prisma, user));
  } catch (e) {
    return errorResponse(e);
  }
}

export async function POST(req: NextRequest) {
  try {
    const user = await getSessionUser(); if (!user) throw new UnauthorizedError();
    return NextResponse.json(await createPlan(prisma, user, await req.json()), { status: 201 });
  } catch (e) {
    return errorResponse(e);
  }
}
