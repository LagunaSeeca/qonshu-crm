import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from "vitest";
import { NextRequest } from "next/server";
import { testPrisma, resetDb } from "@/test/db";
import { buildingKey, makeTeamWithUsers, makeUser, su, uniq } from "@/test/fixtures";
import type { SessionUser } from "@/lib/auth/guards";

vi.mock("@/db/client", () => ({ prisma: testPrisma }));

let mockUser: SessionUser | null = null;
vi.mock("@/lib/auth/session", () => ({
  getSessionUser: async () => mockUser,
}));

import { GET, PUT } from "./route";

function get(id: string) {
  return GET(new NextRequest(`http://localhost/api/accounts/${id}/fields`), {
    params: Promise.resolve({ id }),
  });
}

function put(id: string, body: unknown) {
  return PUT(
    new NextRequest(`http://localhost/api/accounts/${id}/fields`, {
      method: "PUT",
      body: JSON.stringify(body),
      headers: { "Content-Type": "application/json" },
    }),
    { params: Promise.resolve({ id }) },
  );
}

// -----------------------------------------------------------------------------------------------
// THE CUSTOM-FIELD READ IS OPEN TO ONBOARDING; THE WRITE IS NOT.
//
// The GET used to be `assertRole(["COMPANY_ADMIN", "MEMBER"])`, which refused activation staff the
// very columns the activation job fills in. The role gate is gone and the SCOPE is what authorizes
// now (accountScopeWhere: for this role, "the accounts an AccountAssignment row names"), with one
// explicit PARTNER_VIEWER refusal kept at the door (scope cannot make that one: a partner is inside
// its own account's scope by construction).
//
// The load-bearing assertion is the pair at the bottom: an UNASSIGNED building and an INVENTED id
// must produce the SAME status and the SAME body, or the difference is an oracle that confirms
// which buildings exist.
// -----------------------------------------------------------------------------------------------

async function world() {
  const t = await makeTeamWithUsers();
  const onboarder = await makeUser("ONBOARDING", t.team);
  const mkAccount = async (label: string) => {
    const name = uniq(`${label} `);
    return testPrisma.account.create({
      data: {
        companyId: t.companyId,
        teamId: t.team.id,
        name,
        buildingKey: buildingKey(name),
        accountManagerId: t.member.id,
      },
    });
  };
  const mine = await mkAccount("Mine");
  const other = await mkAccount("Other");
  await testPrisma.accountAssignment.create({
    data: { companyId: t.companyId, accountId: mine.id, userId: onboarder.id },
  });
  // One definition on the team, so a successful read has something in it to see.
  const def = await testPrisma.accountFieldDef.create({
    data: { companyId: t.companyId, teamId: t.team.id, label: "Block count", type: "NUMBER", order: 0 },
  });
  await testPrisma.accountFieldValue.create({
    data: { companyId: t.companyId, accountId: mine.id, fieldDefId: def.id, value: "4" },
  });
  return { ...t, onboarder, suOnboarder: su(onboarder), mine, other, def };
}

describe("GET /api/accounts/[id]/fields — ONBOARDING", () => {
  beforeEach(resetDb);
  afterEach(() => { mockUser = null; });
  afterAll(() => testPrisma.$disconnect());

  it("reads the custom fields of a building it is ASSIGNED to", async () => {
    const w = await world();
    mockUser = w.suOnboarder;
    const res = await get(w.mine.id);
    expect(res.status).toBe(200);
    // The definitions follow the ACCOUNT's team, not the reader's — an onboarding user has no team
    // at all, so a reader-keyed lookup would have returned an empty list here.
    expect(await res.json()).toEqual([
      { fieldDefId: w.def.id, label: "Block count", type: "NUMBER", order: 0, value: "4" },
    ]);
  });

  it("answers IDENTICALLY for an unassigned building and for an id that does not exist", async () => {
    const w = await world();
    mockUser = w.suOnboarder;
    const unassigned = await get(w.other.id);
    const invented = await get("acc_does_not_exist");
    expect(unassigned.status).toBe(404);
    expect(invented.status).toBe(404);
    expect(await unassigned.json()).toEqual(await invented.json());
    // Not a 403 either: a 403 on the real id and a 404 on the invented one would itself be the
    // oracle. Both are "not_found".
    expect(unassigned.status).not.toBe(403);
  });

  it("is still refused the WRITE on the building it IS assigned to", async () => {
    const w = await world();
    mockUser = w.suOnboarder;
    const res = await put(w.mine.id, { fieldDefId: w.def.id, value: "99" });
    expect(res.status).toBe(403);
    // And nothing moved.
    const row = await testPrisma.accountFieldValue.findFirstOrThrow({
      where: { accountId: w.mine.id, fieldDefId: w.def.id },
    });
    expect(row.value).toBe("4");
  });

  it("a MEMBER and a team admin are unaffected by the relaxed GET", async () => {
    const w = await world();
    for (const u of [w.suMember, w.suAdmin]) {
      mockUser = u;
      const res = await get(w.mine.id);
      expect(res.status).toBe(200);
      expect((await res.json()).map((r: { fieldDefId: string }) => r.fieldDefId)).toEqual([w.def.id]);
    }
  });

  it("a PARTNER_VIEWER is refused its OWN building's fields — these are our columns, not theirs", async () => {
    const w = await world();
    // The partner is pinned to `mine`, so accountScopeWhere alone WOULD have let it through: the
    // old assertRole was the only thing stopping it, and the explicit refusal is its replacement.
    // This is the test that would have caught removing the gate and trusting scope alone.
    const partner = await makeUser("PARTNER_VIEWER", w.team, { accountId: w.mine.id });
    mockUser = su(partner);
    expect((await get(w.mine.id)).status).toBe(403);
    expect((await put(w.mine.id, { fieldDefId: w.def.id, value: "99" })).status).toBe(403);
  });

  it("an unauthenticated request is 401", async () => {
    const w = await world();
    mockUser = null;
    expect((await get(w.mine.id)).status).toBe(401);
  });
});
