import { describe, it, expect, beforeEach, afterAll } from "vitest";
import { ZodError } from "zod";
import { ForbiddenError, NotFoundError } from "@/lib/auth/guards";
import { testPrisma, resetDb } from "@/test/db";
import { makeTeamWithUsers, makeUser, su, uniq } from "@/test/fixtures";
import { createPlan, deletePlan, listPlans, updatePlan } from "./prospect-plans";

const RANGE = { startDate: "2031-12-05", endDate: "2031-12-12" };

// resetDb does not know the prospect tables, and their owner/team FKs are RESTRICT, so clear them first.
async function reset() {
  await testPrisma.prospectAttempt.deleteMany();
  await testPrisma.prospect.deleteMany();
  await testPrisma.prospectPlan.deleteMany();
  await resetDb();
}

async function fixture() {
  const t = await makeTeamWithUsers();
  const other = await makeUser("MEMBER", t.team);
  return { ...t, other, suOther: su(other) };
}

describe("prospect plans", () => {
  beforeEach(reset);
  afterAll(async () => { await reset(); await testPrisma.$disconnect(); });

  it("a member cannot read, update or delete another member's plan, and the refusal matches an invented id", async () => {
    const t = await fixture();
    const plan = await createPlan(testPrisma, t.suOther, { name: "Bayil", ...RANGE });
    expect((await listPlans(testPrisma, t.suMember)).map((p) => p.id)).not.toContain(plan.id);
    expect((await listPlans(testPrisma, t.suAdmin)).map((p) => p.id)).toContain(plan.id);

    const real = await updatePlan(testPrisma, t.suMember, plan.id, { name: "x" }).catch((e) => e);
    const fake = await updatePlan(testPrisma, t.suMember, "nope-invented", { name: "x" }).catch((e) => e);
    expect(real).toBeInstanceOf(NotFoundError);
    expect(fake).toBeInstanceOf(NotFoundError);
    expect(real.message).toBe(fake.message);
    const dReal = await deletePlan(testPrisma, t.suMember, plan.id).catch((e) => e);
    const dFake = await deletePlan(testPrisma, t.suMember, "nope-invented").catch((e) => e);
    expect(dReal).toBeInstanceOf(NotFoundError);
    expect(dReal.message).toBe(dFake.message);
    expect(await testPrisma.prospectPlan.count()).toBe(1);
  });

  it("refuses PARTNER_VIEWER and ONBOARDING", async () => {
    const t = await fixture();
    const partner = su(await makeUser("PARTNER_VIEWER", t.team, { teamId: null }));
    const onboarding = su(await makeUser("ONBOARDING", t.team, { teamId: null }));
    for (const u of [partner, onboarding]) {
      await expect(listPlans(testPrisma, u)).rejects.toThrow(ForbiddenError);
      await expect(createPlan(testPrisma, u, { name: "n", ...RANGE })).rejects.toThrow(ForbiddenError);
      await expect(updatePlan(testPrisma, u, "x", { name: "n" })).rejects.toThrow(ForbiddenError);
      await expect(deletePlan(testPrisma, u, "x")).rejects.toThrow(ForbiddenError);
    }
  });

  it("deleting a plan keeps its buildings, ungrouped, and deletes nothing else", async () => {
    const t = await fixture();
    const other = await createPlan(testPrisma, t.suOther, {
      name: "Other", ...RANGE, buildings: [{ buildingName: uniq("Keep ") }],
    });
    const plan = await createPlan(testPrisma, t.suMember, {
      name: "Bayil", areaName: "Bayil", ...RANGE,
      buildings: [{ buildingName: uniq("A ") }, { buildingName: uniq("B ") }],
    });
    expect(plan.buildingCount).toBe(2);
    await deletePlan(testPrisma, t.suMember, plan.id);
    expect(await testPrisma.prospectPlan.count({ where: { id: plan.id } })).toBe(0);
    expect(await testPrisma.prospect.count()).toBe(3);
    expect(await testPrisma.prospect.count({ where: { planId: null } })).toBe(2);
    expect(await testPrisma.prospect.count({ where: { planId: other.id } })).toBe(1);
  });

  it("create-with-buildings is atomic: a failing building leaves no plan and no buildings", async () => {
    const t = await fixture();
    const name = uniq("Dup ");
    // Same building twice: refused up front now, with the NAME (PlanBuildingsClashError -> 409). The
    // unique index remains the backstop for a race; either way nothing is left behind.
    await expect(createPlan(testPrisma, t.suMember, {
      name: "Bayil", ...RANGE, buildings: [{ buildingName: name }, { buildingName: name }],
    })).rejects.toMatchObject({ buildings: [name] });
    expect(await testPrisma.prospectPlan.count()).toBe(0);
    expect(await testPrisma.prospect.count()).toBe(0);
  });

  it("rejects endDate before startDate on create and on update, and requires name and dates", async () => {
    const t = await fixture();
    await expect(createPlan(testPrisma, t.suMember, {
      name: "n", startDate: "2031-12-12", endDate: "2031-12-05",
    })).rejects.toThrow(ZodError);
    await expect(createPlan(testPrisma, t.suMember, { name: "n" } as never)).rejects.toThrow(ZodError);
    const plan = await createPlan(testPrisma, t.suMember, { name: "n", ...RANGE });
    await expect(updatePlan(testPrisma, t.suMember, plan.id, { endDate: "2031-12-01" })).rejects.toThrow(ZodError);
    expect(await testPrisma.prospectPlan.count()).toBe(1);
  });

  it("a SUPER_ADMIN must name the owner; company comes from the owner's team", async () => {
    const t = await fixture();
    const root = su(await makeUser("SUPER_ADMIN", t.team, { teamId: null }));
    await expect(createPlan(testPrisma, root, { name: "n", ...RANGE })).rejects.toThrow(ForbiddenError);
    const plan = await createPlan(testPrisma, root, { name: "n", ...RANGE, ownerId: t.member.id });
    expect(plan.ownerId).toBe(t.member.id);
    expect(plan.teamId).toBe(t.team.id);
    expect(plan.companyId).toBe(t.companyId);
  });
});
