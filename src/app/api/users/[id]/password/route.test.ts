import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from "vitest";
import { NextRequest } from "next/server";
import { testPrisma, resetDb } from "@/test/db";
import { makeTeamWithUsers, makeUser, su } from "@/test/fixtures";
import { verifyPassword } from "@/lib/auth/password";
import type { SessionUser } from "@/lib/auth/guards";

vi.mock("@/db/client", () => ({ prisma: testPrisma }));

let mockUser: SessionUser | null = null;
vi.mock("@/lib/auth/session", () => ({
  getSessionUser: async () => mockUser,
}));

import { PATCH } from "./route";

function patchReq(id: string, body: unknown) {
  const req = new NextRequest(`http://localhost/api/users/${id}/password`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return PATCH(req, { params: Promise.resolve({ id }) });
}

describe("PATCH /api/users/[id]/password", () => {
  beforeEach(resetDb);
  afterEach(() => {
    mockUser = null;
  });
  afterAll(() => testPrisma.$disconnect());

  it("a team admin resets its own team's member, and the stored hash verifies", async () => {
    const { member, suAdmin } = await makeTeamWithUsers();
    mockUser = suAdmin;
    const res = await patchReq(member.id, { password: "reset-by-admin" });
    expect(res.status).toBe(200);
    // The id and NOTHING else: no hash, no echo of the submitted password.
    expect(await res.json()).toEqual({ id: member.id });
    const row = await testPrisma.user.findUniqueOrThrow({ where: { id: member.id } });
    expect(await verifyPassword("reset-by-admin", row.passwordHash)).toBe(true);
  });

  it("the SUPER_ADMIN resets a MEMBER's password", async () => {
    const { member } = await makeTeamWithUsers();
    mockUser = su(await makeUser("SUPER_ADMIN"));
    const res = await patchReq(member.id, { password: "reset-by-owner" });
    expect(res.status).toBe(200);
    const row = await testPrisma.user.findUniqueOrThrow({ where: { id: member.id } });
    expect(await verifyPassword("reset-by-owner", row.passwordHash)).toBe(true);
  });

  // Unlike the status route, which answers 403 here: changing your own password is the ordinary
  // case, so there is no self refusal to trip.
  it("changing your own password is 200", async () => {
    const { admin, suAdmin } = await makeTeamWithUsers();
    mockUser = suAdmin;
    const res = await patchReq(admin.id, { password: "my-own-new-pw" });
    expect(res.status).toBe(200);
    const row = await testPrisma.user.findUniqueOrThrow({ where: { id: admin.id } });
    expect(await verifyPassword("my-own-new-pw", row.passwordHash)).toBe(true);
  });

  it("another team's member is 404, and their hash is untouched", async () => {
    const mine = await makeTeamWithUsers();
    const theirs = await makeTeamWithUsers({ companyId: mine.team.companyId });
    mockUser = mine.suAdmin;
    expect((await patchReq(theirs.member.id, { password: "cross-team-pw" })).status).toBe(404);
    const still = await testPrisma.user.findUniqueOrThrow({ where: { id: theirs.member.id } });
    expect(still.passwordHash).toBe("x");
  });

  // Two different refusals, exactly as on the status route: a team admin cannot even SEE the owner
  // (404 — null companyId/teamId put the row outside userAdminWhere), while another owner CAN see
  // it and is allowed the write. The 403 arm of the service guard is unreachable through HTTP with
  // today's data shape and is covered directly in src/lib/tenant/users.test.ts.
  it("the owner is invisible to a team admin (404) but writable by another owner (200)", async () => {
    const { suAdmin } = await makeTeamWithUsers();
    const owner = await makeUser("SUPER_ADMIN");
    mockUser = suAdmin;
    expect((await patchReq(owner.id, { password: "takeover-pw" })).status).toBe(404);
    let still = await testPrisma.user.findUniqueOrThrow({ where: { id: owner.id } });
    expect(still.passwordHash).toBe("x");

    mockUser = su(await makeUser("SUPER_ADMIN"));
    expect((await patchReq(owner.id, { password: "rotated-by-peer" })).status).toBe(200);
    still = await testPrisma.user.findUniqueOrThrow({ where: { id: owner.id } });
    expect(await verifyPassword("rotated-by-peer", still.passwordHash)).toBe(true);
  });

  it("a MEMBER is 403, and an anonymous request is 401", async () => {
    const { member, suMember } = await makeTeamWithUsers();
    mockUser = suMember;
    expect((await patchReq(member.id, { password: "member-set-pw" })).status).toBe(403);
    mockUser = null;
    expect((await patchReq(member.id, { password: "member-set-pw" })).status).toBe(401);
  });

  it("a password shorter than 8 is 400, is not written, and is not echoed back", async () => {
    const { member, suAdmin } = await makeTeamWithUsers();
    mockUser = suAdmin;
    const res = await patchReq(member.id, { password: "short" });
    expect(res.status).toBe(400);
    expect(JSON.stringify(await res.json())).not.toContain("short");
    const still = await testPrisma.user.findUniqueOrThrow({ where: { id: member.id } });
    expect(still.passwordHash).toBe("x");
  });

  it("a missing password field is 400", async () => {
    const { member, suAdmin } = await makeTeamWithUsers();
    mockUser = suAdmin;
    expect((await patchReq(member.id, {})).status).toBe(400);
  });
});
