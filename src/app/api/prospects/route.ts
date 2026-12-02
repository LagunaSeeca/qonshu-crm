import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/db/client";
import { getSessionUser } from "@/lib/auth/session";
import { createProspect, listProspects } from "@/lib/tenant/prospects";
import { Email, Phone, PlanningFields } from "./schemas";
import { errorResponse, UnauthorizedError } from "@/lib/http";

const optionalText = (max: number) => z.string().trim().max(max).nullish();

const Create = z.object({
  area: z.string().trim().max(60).nullish(),
  buildingName: z.string().trim().min(1).max(120),
  address: optionalText(200),
  contactName: optionalText(200),
  phone: Phone,
  email: Email,
  notes: optionalText(2000),
  ...PlanningFields,
  ownerId: z.string().min(1).optional(),
});

// GET /api/prospects?area=&includePromoted=1 — grouped by area. Scope is enforced in the service.
export async function GET(req: NextRequest) {
  try {
    const user = await getSessionUser(); if (!user) throw new UnauthorizedError();
    const sp = req.nextUrl.searchParams;
    const groups = await listProspects(prisma, user, {
      area: sp.get("area") || undefined,
      includePromoted: sp.get("includePromoted") === "1" || sp.get("includePromoted") === "true",
    });
    return NextResponse.json(groups);
  } catch (e) {
    return errorResponse(e);
  }
}

export async function POST(req: NextRequest) {
  try {
    const user = await getSessionUser(); if (!user) throw new UnauthorizedError();
    const b = Create.parse(await req.json());
    const created = await createProspect(prisma, user, b);
    return NextResponse.json(created, { status: 201 });
  } catch (e) {
    return errorResponse(e);
  }
}
