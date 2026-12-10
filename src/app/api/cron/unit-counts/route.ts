import { createHash, timingSafeEqual } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/db/client";
import { syncUnitCounts } from "@/lib/tenant/unit-counts";

// Daily refresh of Account.unitCount, scheduled in vercel.json. Vercel calls it with
// `Authorization: Bearer $CRON_SECRET`. There is no session here, so the secret is the whole gate.
export const dynamic = "force-dynamic";
export const maxDuration = 60;

// FAILS CLOSED: with CRON_SECRET unset or blank every request is refused, including one that sends
// an empty bearer. Both sides are hashed first because timingSafeEqual needs equal lengths, and
// returning early on a length mismatch would leak the secret's length.
function isAuthorized(req: NextRequest): boolean {
  const secret = process.env.CRON_SECRET?.trim();
  if (!secret) return false;
  const digest = (s: string) => createHash("sha256").update(s).digest();
  return timingSafeEqual(digest(req.headers.get("authorization") ?? ""), digest(`Bearer ${secret}`));
}

export async function GET(req: NextRequest) {
  if (!isAuthorized(req)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  try {
    return NextResponse.json(await syncUnitCounts(prisma));
  } catch {
    return NextResponse.json({ error: "server_error" }, { status: 500 });
  }
}
