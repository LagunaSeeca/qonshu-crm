import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from "vitest";
import { NextRequest } from "next/server";
import { testPrisma, resetDb } from "@/test/db";
import { makeTeamWithUsers, makeUser, su, uniq } from "@/test/fixtures";
import type { SessionUser } from "@/lib/auth/guards";

vi.mock("@/db/client", () => ({ prisma: testPrisma }));

let mockUser: SessionUser | null = null;
vi.mock("@/lib/auth/session", () => ({
  getSessionUser: async () => mockUser,
}));

import { PATCH } from "./route";

function patchReq(id: string, body: unknown) {
  const req = new NextRequest(`http://localhost/api/users/${id}/email`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return PATCH(req, { params: Promise.resolve({ id }) });
}

describe("PATCH /api/users/[id]/email", () => {
  beforeEach(resetDb);
  afterEach(() => {
    mockUser = null;
  });
  afterAll(() => testPrisma.$disconnect());

  it("a team admin moves its own team's member to a new address", async () => {
    const { member, suAdmin } = await makeTeamWithUsers();
    mockUser = suAdmin;
    const email = `${uniq("moved-")}@test.local`;
    const res = await patchReq(member.id, { email });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ id: member.id, email });
    const row = await testPrisma.user.findUniqueOrThrow({ where: { id: member.id } });
    expect(row.email).toBe(email);
  });

  it("the SUPER_ADMIN changes a MEMBER's email", async () => {
    const { member } = await makeTeamWithUsers();
    mockUser = su(await makeUser("SUPER_ADMIN"));
    const email = `${uniq("owner-moved-")}@test.local`;
    expect((await patchReq(member.id, { email })).status).toBe(200);
    const row = await testPrisma.user.findUniqueOrThrow({ where: { id: member.id } });
    expect(row.email).toBe(email);
  });

  it("changing your own email is 200", async () => {
    const { admin, suAdmin } = await makeTeamWithUsers();
    mockUser = suAdmin;
    const email = `${uniq("self-")}@test.local`;
    expect((await patchReq(admin.id, { email })).status).toBe(200);
    const row = await testPrisma.user.findUniqueOrThrow({ where: { id: admin.id } });
    expect(row.email).toBe(email);
  });

  it("another team's member is 404, and their address is untouched", async () => {
    const mine = await makeTeamWithUsers();
    const theirs = await makeTeamWithUsers({ companyId: mine.team.companyId });
    mockUser = mine.suAdmin;
    const res = await patchReq(theirs.member.id, { email: "crossteam@test.local" });
    expect(res.status).toBe(404);
    const still = await testPrisma.user.findUniqueOrThrow({ where: { id: theirs.member.id } });
    expect(still.email).toBe(theirs.member.email);
  });

  // Same two-refusal shape as the status and password routes: the owner is outside a team admin's
  // visibility (404), and another owner may write it (200). The service's 403 arm for a non-owner
  // actor with a visible SUPER_ADMIN target is covered in src/lib/tenant/users.test.ts.
  it("the owner is invisible to a team admin (404) but writable by another owner (200)", async () => {
    const { suAdmin } = await makeTeamWithUsers();
    const owner = await makeUser("SUPER_ADMIN");
    mockUser = suAdmin;
    expect((await patchReq(owner.id, { email: "takeover@test.local" })).status).toBe(404);
    let still = await testPrisma.user.findUniqueOrThrow({ where: { id: owner.id } });
    expect(still.email).toBe(owner.email);

    mockUser = su(await makeUser("SUPER_ADMIN"));
    const email = `${uniq("owner-rotated-")}@test.local`;
    expect((await patchReq(owner.id, { email })).status).toBe(200);
    still = await testPrisma.user.findUniqueOrThrow({ where: { id: owner.id } });
    expect(still.email).toBe(email);
  });

  it("a MEMBER is 403, and an anonymous request is 401", async () => {
    const { member, suMember } = await makeTeamWithUsers();
    mockUser = suMember;
    expect((await patchReq(member.id, { email: "memberset@test.local" })).status).toBe(403);
    mockUser = null;
    expect((await patchReq(member.id, { email: "memberset@test.local" })).status).toBe(401);
  });

  // 409 with a machine-readable reason, NOT the bare "conflict" a raw P2002 would produce.
  it("an address another user already holds is 409", async () => {
    const { team, member, suAdmin } = await makeTeamWithUsers();
    const other = await makeUser("MEMBER", team);
    mockUser = suAdmin;
    const res = await patchReq(member.id, { email: other.email });
    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe("email_taken");
    const still = await testPrisma.user.findUniqueOrThrow({ where: { id: member.id } });
    expect(still.email).toBe(member.email);
  });

  // User carries no updatedAt column, so "no write" is asserted against the update call itself
  // rather than against a timestamp.
  it("the member's own current address is 200 with no write", async () => {
    const { member, suAdmin } = await makeTeamWithUsers();
    mockUser = suAdmin;
    const update = vi.spyOn(testPrisma.user, "update");
    try {
      const res = await patchReq(member.id, { email: member.email });
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ id: member.id, email: member.email });
      expect(update).not.toHaveBeenCalled();
    } finally {
      update.mockRestore();
    }
  });

  it("a malformed address is 400, and nothing is written", async () => {
    const { member, suAdmin } = await makeTeamWithUsers();
    mockUser = suAdmin;
    expect((await patchReq(member.id, { email: "not-an-email" })).status).toBe(400);
    expect((await patchReq(member.id, {})).status).toBe(400);
    const still = await testPrisma.user.findUniqueOrThrow({ where: { id: member.id } });
    expect(still.email).toBe(member.email);
  });
});
