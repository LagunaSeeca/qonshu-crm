import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/db/client";
import { getSessionUser } from "@/lib/auth/session";
import { assertRole } from "@/lib/auth/guards";
import { setUserEmail } from "@/lib/tenant/users";
import { errorResponse, UnauthorizedError } from "@/lib/http";

// `z.string().email()` matches every other email field in the API (users POST, teams POST,
// partner-login POST). It also rejects surrounding whitespace, which is why setUserEmail does not
// trim — see the normalization note there.
const Body = z.object({ email: z.string().email() });

export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const user = await getSessionUser();
    if (!user) throw new UnauthorizedError();
    // Team admins AND the owner: assertRole widens SUPER_ADMIN into any gate that admits
    // COMPANY_ADMIN (see guards.ts), so the owner reaches this route despite its null companyId.
    assertRole(user, ["COMPANY_ADMIN"]);
    const { id } = await params;
    const { email } = Body.parse(await req.json());
    // Scope (another team's user -> 404), the super-admin refusal (-> 403), the unchanged-address
    // no-op and the P2002 -> 409 translation all live in setUserEmail. Self is deliberately
    // permitted there.
    const updated = await setUserEmail(prisma, user, id, email);
    return NextResponse.json({ id: updated.id, email: updated.email });
  } catch (e) {
    return errorResponse(e);
  }
}
