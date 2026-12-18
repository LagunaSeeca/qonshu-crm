import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/db/client";
import { isCronAuthorized } from "@/lib/auth/cron";
import { freezeEndedQuarter } from "@/lib/tenant/okrs";

// Nightly, scheduled in vercel.json for 20:05 UTC = 00:05 in Baku, so a quarter's automatic figures
// are kept within the hour after it ends. Every other night there is nothing left to freeze.
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function GET(req: NextRequest) {
  if (!isCronAuthorized(req)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  try {
    return NextResponse.json(await freezeEndedQuarter(prisma, new Date()));
  } catch {
    return NextResponse.json({ error: "server_error" }, { status: 500 });
  }
}
