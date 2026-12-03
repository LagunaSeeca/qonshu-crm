import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/db/client";
import { getSessionUser } from "@/lib/auth/session";
import { getOkrBoard } from "@/lib/tenant/okrs";
import { UnauthorizedError } from "@/lib/http";
import { okrErrorResponse } from "./_respond";
import { quarterFromParams } from "./_schema";

// NO ROLE GATE HERE, and the route is not ungated: `getOkrBoard` asserts `view_okrs` as its first
// statement and applies the money filter itself. Keeping both in the service is what stops a
// second caller (a server component rendering the board straight into the client bundle, which is
// how the /okrs page will read it) from shipping the money rows past a route-only gate.
export async function GET(req: NextRequest) {
  try {
    const user = await getSessionUser(); if (!user) throw new UnauthorizedError();
    const fq = quarterFromParams(req.nextUrl.searchParams);
    return NextResponse.json(await getOkrBoard(prisma, user, fq));
  } catch (e) { return okrErrorResponse(e); }
}
