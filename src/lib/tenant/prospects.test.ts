import { describe, it, expect, beforeEach, afterAll } from "vitest";
import { NotFoundError } from "@/lib/auth/guards";
import { testPrisma, resetDb } from "@/test/db";
import { makeTeamWithUsers, uniq } from "@/test/fixtures";
import { createProspect, getProspectRow, listProspects, updateProspect } from "./prospects";

// resetDb (src/test/db.ts) does not know the prospect tables, and their RESTRICT owner FK would
// block its user.deleteMany — so clear them first, children before parents.
async function reset() {
  await testPrisma.prospectAttempt.deleteMany();
  await testPrisma.prospect.deleteMany();
  await testPrisma.prospectPlan.deleteMany();
  await resetDb();
}

describe("prospects: planning fields", () => {
  beforeEach(reset);
  afterAll(() => testPrisma.$disconnect());

  it("creates with ONLY a building name; empty area is stored as '' and grouped", async () => {
    const t = await makeTeamWithUsers();
    const name = uniq("Bare Tower ");
    const p = await createProspect(testPrisma, t.suMember, { buildingName: name });
    expect(p.area).toBe("");
    expect(p.areaKey).toBe("");
    const groups = await listProspects(testPrisma, t.suMember);
    expect(groups).toHaveLength(1);
    expect(groups[0].areaKey).toBe("");
    expect(groups[0].prospects[0].buildingName).toBe(name);
  });

  it("round-trips the new fields; dueDate is end of Baku day; overdue is computed", async () => {
    const t = await makeTeamWithUsers();
    const plan = await testPrisma.prospectPlan.create({
      data: { companyId: t.companyId, teamId: t.team.id, ownerId: t.member.id, name: "Week 1" },
    });
    const p = await createProspect(testPrisma, t.suMember, {
      buildingName: uniq("Full Tower "), buildingType: "BUSINESS", street: "Nizami 1",
      floors: 12, units: 40, sourceUrl: "https://example.com/x", dueDate: "2031-01-06", planId: plan.id,
    });
    expect(p.dueDate?.toISOString()).toBe("2031-01-06T19:59:00.000Z");
    const row = await getProspectRow(testPrisma, t.suMember, p.id);
    expect(row).toMatchObject({
      buildingType: "BUSINESS", street: "Nizami 1", floors: 12, units: 40, planId: plan.id,
      planName: "Week 1", overdue: false,
    });
    await updateProspect(testPrisma, t.suMember, p.id, { floors: 20, dueDate: "2020-01-01" });
    const after = await getProspectRow(testPrisma, t.suMember, p.id);
    expect(after).toMatchObject({ floors: 20, units: 40, overdue: true });
  });

  it("explicit null clears a field; an omitted key does not", async () => {
    const t = await makeTeamWithUsers();
    const p = await createProspect(testPrisma, t.suMember, {
      buildingName: uniq("Clear Tower "), street: "S", units: 5, phone: "+994 50 111 22 33",
    });
    const kept = await updateProspect(testPrisma, t.suMember, p.id, { notes: "hi" });
    expect(kept).toMatchObject({ street: "S", units: 5, phone: "+994 50 111 22 33" });
    const cleared = await updateProspect(testPrisma, t.suMember, p.id, { street: null, units: null });
    expect(cleared).toMatchObject({ street: null, units: null, phone: "+994 50 111 22 33" });
  });

  it("a plan in another tenant is NotFound, identical to an invented id", async () => {
    const a = await makeTeamWithUsers();
    const b = await makeTeamWithUsers();
    const foreign = await testPrisma.prospectPlan.create({
      data: { companyId: b.companyId, teamId: b.team.id, ownerId: b.member.id, name: "Theirs" },
    });
    const real = await createProspect(testPrisma, a.suMember, { buildingName: uniq("T ") });
    const e1 = await createProspect(testPrisma, a.suMember, { buildingName: uniq("X "), planId: foreign.id })
      .catch((e) => e);
    const e2 = await createProspect(testPrisma, a.suMember, { buildingName: uniq("Y "), planId: "nope" })
      .catch((e) => e);
    expect(e1).toBeInstanceOf(NotFoundError);
    expect(e2).toBeInstanceOf(NotFoundError);
    expect(e1.message).toBe(e2.message);
    await expect(updateProspect(testPrisma, a.suMember, real.id, { planId: foreign.id }))
      .rejects.toThrow(NotFoundError);
  });

  it("re-adding the same building for the same owner is still a unique violation", async () => {
    const t = await makeTeamWithUsers();
    const name = uniq("Dup Tower ");
    await createProspect(testPrisma, t.suMember, { buildingName: name });
    const err = await createProspect(testPrisma, t.suMember, { buildingName: name }).catch((e) => e);
    expect(err.code).toBe("P2002");
  });
});
