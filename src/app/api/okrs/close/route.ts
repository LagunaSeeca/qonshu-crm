import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/db/client";
import { getSessionUser } from "@/lib/auth/session";
import { closeQuarter } from "@/lib/tenant/okrs";
import { UnauthorizedError } from "@/lib/http";
import { okrErrorResponse } from "../_respond";
import { CloseBody } from "../_schema";

// The result counts are RETURNED to the client ({ frozen, alreadyFrozen, noData }) because closing
// is idempotent and does not overwrite: a second close freezes nothing, and the UI must be able to
// say so rather than claim it just sealed the quarter again.
export async function POST(req: NextRequest) {
  try {
    const user = await getSessionUser(); if (!user) throw new UnauthorizedError();
    const { fy, q } = CloseBody.parse(await req.json());
    return NextResponse.json(await closeQuarter(prisma, user, { fy, q }));
  } catch (e) { return okrErrorResponse(e); }
}
