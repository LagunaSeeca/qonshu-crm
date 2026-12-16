import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/db/client";
import { getSessionUser } from "@/lib/auth/session";
import { assertRole, ForbiddenError } from "@/lib/auth/guards";
import { getAccountFields, setAccountFieldValue } from "@/lib/tenant/account-fields";
import { errorResponse, UnauthorizedError } from "@/lib/http";

// NO assertRole ON THE READ. The role list here was COMPANY_ADMIN|MEMBER, which locked out
// ONBOARDING — and the product decision is that activation staff DO read a building's custom
// fields: the team's columns are where the building's own data (block count, manager's name, access
// details) is recorded, and entering that data is the activation job. account-fields.ts already
// documents this intent: getAccountFields is keyed off `account.teamId`, NOT the reader's team,
// precisely so everyone who can legitimately open the account sees the same columns.
//
// WHAT AUTHORIZES IT INSTEAD: getAccountFields -> getAccount, i.e. accountScopeWhere, which for
// this role is "the accounts an AccountAssignment row names and nothing else". An unassigned (or
// nonexistent) id is NotFound either way, so existence does not leak.
//
// THE ONE THING SCOPE CANNOT DO IS REFUSE A PARTNER, so that refusal stays here explicitly. These
// are the TEAM's internal columns on its own record of the building, not the building's data to
// read back — and a PARTNER_VIEWER is inside its own account's scope BY CONSTRUCTION, so dropping
// the gate outright (rather than narrowing it) would have handed partners a payload they have never
// had. `assertRole(["COMPANY_ADMIN","MEMBER"])` was refusing them only as a side effect of refusing
// everyone who was not sales.
//
// Left in the route rather than pushed into the service on purpose: getAccountFields answers
// NotFound for every id a partner may not read (team-isolation.test.ts pins that), and a role throw
// inside it would turn that into Forbidden across the board. The only server component that calls
// the service is /accounts/[id], which (app)/layout.tsx never lets a partner reach.
export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const user = await getSessionUser(); if (!user) throw new UnauthorizedError();
    if (user.role === "PARTNER_VIEWER") throw new ForbiddenError("partners cannot read account fields");
    return NextResponse.json(await getAccountFields(prisma, user, (await params).id));
  } catch (e) { return errorResponse(e); }
}

const Body = z.object({ fieldDefId: z.string().min(1), value: z.string() });
// THE WRITE IS UNCHANGED, deliberately: reading the building's recorded data and editing the
// team's record of it are different acts. setAccountFieldValue also re-checks through
// getWritableAccount (edit_accounts), so this role gate is the outer of two.
async function setValue(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const user = await getSessionUser(); if (!user) throw new UnauthorizedError();
    assertRole(user, ["SUPER_ADMIN", "COMPANY_ADMIN", "MEMBER", "SUPPORT"]);
    const d = Body.parse(await req.json());
    const value = await setAccountFieldValue(prisma, user, (await params).id, d.fieldDefId, d.value);
    return NextResponse.json(value);
  } catch (e) { return errorResponse(e); }
}

export const PUT = setValue;
export const POST = setValue;
