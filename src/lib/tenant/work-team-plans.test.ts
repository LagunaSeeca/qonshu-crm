import { describe, it, expect, beforeEach, afterAll } from "vitest";
import { testPrisma, resetDb } from "@/test/db";
import { makeTeam, makeUser, su, uniq } from "@/test/fixtures";
import { getMyPlanned, getOpenWork } from "./work";
import { listProspects } from "./prospects";
import { listPlans } from "./prospect-plans";

async function reset() {
  await testPrisma.prospectAttempt.deleteMany();
  await testPrisma.prospect.deleteMany();
  await testPrisma.prospectPlan.deleteMany();
  await resetDb();
}

const soon = (ms: number) => new Date(Date.now() + ms);

// Admins must see their members' plans: time-boxed planner items AND building plans/prospects.
describe("admins see members' plans", () => {
  beforeEach(reset);
  afterAll(() => testPrisma.$disconnect());

  async function seed() {
    const team = await makeTeam();
    const other = await makeTeam({ companyId: team.companyId });
    const admin = await makeUser("COMPANY_ADMIN", team, { name: "Admin" });
    const m1 = await makeUser("MEMBER", team, { name: "Member One" });
    const m2 = await makeUser("MEMBER", team, { name: "Member Two" });
    const outsider = await makeUser("MEMBER", other, { name: "Outsider" });
    // A real owner session carries the company (prisma/seed.ts); the test fixture nulls it.
    const sup = { ...su(await makeUser("SUPER_ADMIN", team)), companyId: team.companyId };
    for (const [u, t] of [[m1, team], [m2, team], [outsider, other]] as const) {
      await testPrisma.planEntry.create({
        data: { companyId: t.companyId, teamId: t.id, ownerId: u.id, title: `plan of ${u.name}`, startAt: soon(36e5), dueDate: soon(2 * 36e5) },
      });
      const plan = await testPrisma.prospectPlan.create({
        data: { companyId: t.companyId, teamId: t.id, ownerId: u.id, name: `bplan ${u.name}` },
      });
      await testPrisma.prospect.create({
        data: {
          companyId: t.companyId, teamId: t.id, ownerId: u.id, planId: plan.id,
          area: "Bayil", areaKey: "bayil", buildingName: `B ${u.name}`, buildingKey: `b-${uniq()}`,
        },
      });
    }
    return { team, admin, m1, m2, sup };
  }

  it("team admin: Planned in team mode lists both members' time boxes, not other teams'", async () => {
    const { admin } = await seed();
    const me = await getMyPlanned(testPrisma, su(admin));
    expect(me).toEqual([]); // "me" stays personal
    const team = await getMyPlanned(testPrisma, su(admin), "team");
    expect(team.map((p) => p.title).sort()).toEqual(["plan of Member One", "plan of Member Two"]);
    const names = (await getOpenWork(testPrisma, su(admin), "team")).map((t) => t.assigneeName).sort();
    expect(names).toEqual(["Member One", "Member Two"]);
  });

  it("super admin: team mode lists every team's time boxes in the company", async () => {
    const { sup } = await seed();
    const team = await getMyPlanned(testPrisma, sup, "team");
    expect(team).toHaveLength(3);
  });

  it("member: team mode is still only their own", async () => {
    const { m1 } = await seed();
    const team = await getMyPlanned(testPrisma, su(m1), "team");
    expect(team.map((p) => p.title)).toEqual(["plan of Member One"]);
  });

  it("buildings: admin sees the team's prospects (with owner) and plans; super admin sees all teams", async () => {
    const { admin, sup } = await seed();
    const rows = (await listProspects(testPrisma, su(admin), { includePromoted: true })).flatMap((g) => g.prospects);
    expect(rows.map((r) => r.ownerName).sort()).toEqual(["Member One", "Member Two"]);
    expect((await listPlans(testPrisma, su(admin))).map((p) => p.ownerName).sort()).toEqual(["Member One", "Member Two"]);
    const all = (await listProspects(testPrisma, sup, { includePromoted: true })).flatMap((g) => g.prospects);
    expect(all).toHaveLength(3);
    expect(await listPlans(testPrisma, sup)).toHaveLength(3);
  });
});
