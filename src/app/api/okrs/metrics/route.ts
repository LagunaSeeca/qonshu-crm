import { NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth/session";
import { listMetrics } from "@/lib/tenant/okrs";
import { UnauthorizedError } from "@/lib/http";
import { okrErrorResponse } from "../_respond";

// Money entries are filtered out inside `listMetrics` for a caller lacking view_money_analytics.
// No DB access at all: the catalogue is code.
export async function GET() {
  try {
    const user = await getSessionUser(); if (!user) throw new UnauthorizedError();
    return NextResponse.json({ metrics: listMetrics(user) });
  } catch (e) { return okrErrorResponse(e); }
}
