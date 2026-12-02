import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/db/client";
import { getSessionUser } from "@/lib/auth/session";
import { deleteProspect, getProspectRow, updateProspect } from "@/lib/tenant/prospects";
import { errorResponse, NotFoundError, UnauthorizedError } from "@/lib/http";
import { Email, Phone, PlanningFields } from "../schemas";

const Patch = z.object({
  area: z.string().trim().max(60).nullish(),
  buildingName: z.string().trim().min(1).max(120).optional(),
  address: z.string().trim().max(200).nullish(),
  contactName: z.string().trim().max(200).nullish(),
  phone: Phone,
  email: Email,
  notes: z.string().trim().max(2000).nullish(),
  ...PlanningFields,
});

type Ctx = { params: Promise<{ id: string }> };

export async function GET(_req: NextRequest, { params }: Ctx) {
  try {
    const user = await getSessionUser(); if (!user) throw new UnauthorizedError();
    const row = await getProspectRow(prisma, user, (await params).id);
    if (!row) throw new NotFoundError("prospect not in scope");
    return NextResponse.json(row);
  } catch (e) {
    return errorResponse(e);
  }
}

export async function PATCH(req: NextRequest, { params }: Ctx) {
  try {
    const user = await getSessionUser(); if (!user) throw new UnauthorizedError();
    const b = Patch.parse(await req.json());
    // `undefined` keys are dropped so "not sent" stays distinct from an explicit null (clear).
    const input = Object.fromEntries(Object.entries(b).filter(([, v]) => v !== undefined));
    return NextResponse.json(await updateProspect(prisma, user, (await params).id, input));
  } catch (e) {
    return errorResponse(e);
  }
}

export async function DELETE(_req: NextRequest, { params }: Ctx) {
  try {
    const user = await getSessionUser(); if (!user) throw new UnauthorizedError();
    await deleteProspect(prisma, user, (await params).id);
    return NextResponse.json({ ok: true });
  } catch (e) {
    return errorResponse(e);
  }
}
