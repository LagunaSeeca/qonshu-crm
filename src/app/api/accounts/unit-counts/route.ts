import { NextResponse } from "next/server";
import { prisma } from "@/db/client";
import { getSessionUser } from "@/lib/auth/session";
import { assertRole } from "@/lib/auth/guards";
import { accountScopeWhere } from "@/lib/tenant/scope";
import { syncUnitCounts } from "@/lib/tenant/unit-counts";
import { errorResponse, UnauthorizedError } from "@/lib/http";

// The owner's "Refresh counts" button: the cron's work on demand, for their own company. Answers
// with counts only.
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function POST() {
  try {
    const user = await getSessionUser();
    if (!user) throw new UnauthorizedError();
    assertRole(user, ["SUPER_ADMIN"]);
    return NextResponse.json(await syncUnitCounts(prisma, accountScopeWhere(user)));
  } catch (e) {
    return errorResponse(e);
  }
}
