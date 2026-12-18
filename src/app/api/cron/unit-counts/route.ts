import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/db/client";
import { isCronAuthorized } from "@/lib/auth/cron";
import { syncUnitCounts } from "@/lib/tenant/unit-counts";

// Daily refresh of Account.unitCount, scheduled in vercel.json. Vercel calls it with
// `Authorization: Bearer $CRON_SECRET`. There is no session here, so the secret is the whole gate.
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function GET(req: NextRequest) {
  if (!isCronAuthorized(req)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  try {
    return NextResponse.json(await syncUnitCounts(prisma));
  } catch {
    return NextResponse.json({ error: "server_error" }, { status: 500 });
  }
}
