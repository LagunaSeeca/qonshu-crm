import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/db/client";
import { getSessionUser } from "@/lib/auth/session";
import { createObjective } from "@/lib/tenant/okrs";
import { UnauthorizedError } from "@/lib/http";
import { okrErrorResponse } from "../_respond";
import { CreateObjectiveBody } from "../_schema";

export async function POST(req: NextRequest) {
  try {
    const user = await getSessionUser(); if (!user) throw new UnauthorizedError();
    const body = CreateObjectiveBody.parse(await req.json());
    return NextResponse.json(await createObjective(prisma, user, body), { status: 201 });
  } catch (e) { return okrErrorResponse(e); }
}
