import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/db/client";
import { getSessionUser } from "@/lib/auth/session";
import { assertRole } from "@/lib/auth/guards";
import { setUserPassword } from "@/lib/tenant/users";
import { errorResponse, UnauthorizedError } from "@/lib/http";

// `min(8)` mirrors the create route's rule (src/app/api/users/route.ts) so an admin cannot set a
// weaker password on an existing account than they could on a new one.
const Body = z.object({ password: z.string().min(8) });

export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const user = await getSessionUser();
    if (!user) throw new UnauthorizedError();
    // Team admins AND the owner: assertRole widens SUPER_ADMIN into any gate that admits
    // COMPANY_ADMIN (see guards.ts), so the owner reaches this route despite its null companyId.
    assertRole(user, ["COMPANY_ADMIN"]);
    const { id } = await params;
    const { password } = Body.parse(await req.json());
    // Scope (another team's user -> 404) and the super-admin refusal (-> 403) both live in
    // setUserPassword. Self is deliberately permitted there.
    const updated = await setUserPassword(prisma, user, id, password);
    // `{ id }` ONLY. The User row carries passwordHash, and neither the hash nor the submitted
    // password may appear in a response body — the contract is the id and nothing else.
    return NextResponse.json({ id: updated.id });
  } catch (e) {
    // errorResponse never echoes a request body, so a ZodError from a short password reports the
    // schema's own message and not the password that failed it.
    return errorResponse(e);
  }
}
