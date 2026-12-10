import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/db/client";
import { getSessionUser } from "@/lib/auth/session";
import { getAccountAnalytics } from "@/lib/tenant/partner-analytics";
import { periodFromParams } from "@/lib/reports/period";
import { errorResponse, UnauthorizedError } from "@/lib/http";

export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const user = await getSessionUser(); if (!user) throw new UnauthorizedError();
    const sp = req.nextUrl.searchParams;
    let range; try { range = periodFromParams(sp); }
    catch { return NextResponse.json({ error: "invalid_range" }, { status: 400 }); }
    return NextResponse.json(await getAccountAnalytics(prisma, user, (await params).id, range));
  } catch (e) { return errorResponse(e); }
}
