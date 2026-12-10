import { describe, it, expect, beforeEach, afterAll } from "vitest";
import type { Lead, Stage } from "@prisma/client";
import { testPrisma, resetDb } from "@/test/db";
import { makeCompany, makeTeam, makeUser, su, uniq } from "@/test/fixtures";
import { ForbiddenError, NotFoundError } from "@/lib/auth/guards";
import { createLead, deleteLead, getLead, listLeadCards, moveLeadStage, updateLead } from "./leads";
import { assignUserToLead, listLeadAssigneeCandidates, unassignUserFromLead } from "./lead-assignments";
import { convertLeadToAccount } from "./lead-conversion";
import { createPlanEntry, getPlanEntry, listPlanEntries } from "./plan-entries";
import { getAccount } from "./accounts";
import { getDashboardStats } from "./dashboard";
import { setUserTeam } from "./users";

// Every row in LeadAssignment is a grant, so these are authorization tests: who gains the lead, who
// does not, and that taking the row away takes the access away.

async function world() {
  const company = await makeCompany();
  const teamA = await makeTeam({ companyId: company.id, name: "Team A" });
  const teamB = await makeTeam({ companyId: company.id, name: "Team B" });
  const [adminA, owner, mate, idle] = [
    await makeUser("COMPANY_ADMIN", teamA), await makeUser("MEMBER", teamA, { name: "Owner" }),
    await makeUser("MEMBER", teamA, { name: "Mate" }), await makeUser("MEMBER", teamA, { name: "Idle" }),
  ];
  const other = await makeUser("MEMBER", teamB);
  const stages: Stage[] = [];
  for (const [i, type] of (["OPEN", "OPEN"] as const).entries()) {
    stages.push(await testPrisma.stage.create({
      data: { companyId: company.id, teamId: teamA.id, name: `S${i}`, order: i, type, probability: 10 },
    }));
  }
  const lead = await createLead(testPrisma, su(owner), {
    title: "Deal", companyName: uniq("Tower "), contactName: "C", phone: "1", stageId: stages[0].id,
    assigneeIds: [mate.id],
  });
  return { companyId: company.id, teamA, teamB, adminA, owner, mate, idle, other, stages, lead };
}
type World = Awaited<ReturnType<typeof world>>;
const rows = (lead: Lead) => testPrisma.leadAssignment.count({ where: { leadId: lead.id } });

describe("several people on one lead", () => {
  let w: World;
  beforeEach(async () => { await resetDb(); w = await world(); });
  afterAll(async () => { await testPrisma.$disconnect(); });

  it("an assignee can open, edit and move the lead", async () => {
    expect((await getLead(testPrisma, su(w.mate), w.lead.id))?.id).toBe(w.lead.id);
    expect((await updateLead(testPrisma, su(w.mate), w.lead.id, { title: "Edited" })).title).toBe("Edited");
    await moveLeadStage(testPrisma, su(w.mate), w.lead.id, w.stages[1].id);
    const after = await testPrisma.lead.findUniqueOrThrow({ where: { id: w.lead.id } });
    expect(after).toMatchObject({ stageId: w.stages[1].id, ownerId: w.owner.id });
  });

  it("a teammate who is not assigned, and another team's member, can do neither", async () => {
    for (const u of [w.idle, w.other]) {
      expect(await getLead(testPrisma, su(u), w.lead.id)).toBeNull();
      await expect(updateLead(testPrisma, su(u), w.lead.id, { title: "X" })).rejects.toBeInstanceOf(NotFoundError);
      await expect(moveLeadStage(testPrisma, su(u), w.lead.id, w.stages[1].id)).rejects.toBeInstanceOf(NotFoundError);
    }
    expect(await testPrisma.lead.findUniqueOrThrow({ where: { id: w.lead.id } }))
      .toMatchObject({ title: "Deal", stageId: w.stages[0].id });
  });

  it("a row for another team's member would still grant nothing", async () => {
    await testPrisma.leadAssignment.create({
      data: { companyId: w.companyId, leadId: w.lead.id, userId: w.other.id },
    });
    expect(await getLead(testPrisma, su(w.other), w.lead.id)).toBeNull();
  });

  it("un-assigning removes access at once", async () => {
    await unassignUserFromLead(testPrisma, su(w.owner), w.lead.id, w.mate.id);
    expect(await getLead(testPrisma, su(w.mate), w.lead.id)).toBeNull();
    await expect(updateLead(testPrisma, su(w.mate), w.lead.id, { title: "X" })).rejects.toBeInstanceOf(NotFoundError);
  });

  it("the owner and their admin change the list; an assignee may not, nor delete or reassign the lead", async () => {
    await assignUserToLead(testPrisma, su(w.adminA), w.lead.id, w.idle.id);
    await assignUserToLead(testPrisma, su(w.owner), w.lead.id, w.idle.id);
    expect(await rows(w.lead)).toBe(2);
    const mate = su(w.mate);
    await expect(assignUserToLead(testPrisma, mate, w.lead.id, w.adminA.id)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(unassignUserFromLead(testPrisma, mate, w.lead.id, w.idle.id)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(listLeadAssigneeCandidates(testPrisma, mate, w.lead.id)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(deleteLead(testPrisma, mate, w.lead.id)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(updateLead(testPrisma, mate, w.lead.id, { ownerId: w.mate.id })).rejects.toBeInstanceOf(ForbiddenError);
    expect(await rows(w.lead)).toBe(2);
  });

  it("only a team admin or super admin may delete a lead; its owner may not", async () => {
    await expect(deleteLead(testPrisma, su(w.owner), w.lead.id)).rejects.toBeInstanceOf(ForbiddenError);
    expect(await testPrisma.lead.findUnique({ where: { id: w.lead.id } })).not.toBeNull();
    await deleteLead(testPrisma, su(w.adminA), w.lead.id);
    expect(await testPrisma.lead.findUnique({ where: { id: w.lead.id } })).toBeNull();
  });

  it("only active people on the lead's team can be assigned", async () => {
    await testPrisma.user.update({ where: { id: w.idle.id }, data: { status: "INACTIVE" } });
    const support = await makeUser("SUPPORT", w.teamA);
    for (const u of [w.other, w.idle, support]) {
      await expect(assignUserToLead(testPrisma, su(w.owner), w.lead.id, u.id)).rejects.toBeInstanceOf(ForbiddenError);
    }
    const ids = (await listLeadAssigneeCandidates(testPrisma, su(w.owner), w.lead.id)).map((c) => c.id).sort();
    expect(ids).toEqual([w.adminA.id, w.mate.id].sort());
  });

  it("a lead with three people is listed and counted once, and is in each person's own list", async () => {
    await assignUserToLead(testPrisma, su(w.owner), w.lead.id, w.idle.id);
    const all = await listLeadCards(testPrisma, su(w.adminA));
    expect(all).toHaveLength(1);
    expect(all[0].ownerName).toBe("Owner");
    expect(all[0].assignees.map((a) => a.name).sort()).toEqual(["Idle", "Mate"]);
    for (const u of [w.owner, w.mate, w.idle]) {
      expect(await listLeadCards(testPrisma, su(u), { mine: true })).toHaveLength(1);
    }
    expect(await listLeadCards(testPrisma, su(w.adminA), { mine: true })).toHaveLength(0);
    const range = { from: new Date("2020-01-01"), to: new Date("2040-01-01") };
    for (const u of [w.adminA, w.mate]) {
      expect((await getDashboardStats(testPrisma, su(u), range)).sales.openLeads).toBe(1);
    }
  });

  it("planner entries stay private to their owner, assignee of the same lead or not", async () => {
    const entry = await createPlanEntry(testPrisma, su(w.owner), { title: "Dentist" });
    expect(await getPlanEntry(testPrisma, su(w.owner), entry.id)).not.toBeNull();
    expect(await getPlanEntry(testPrisma, su(w.mate), entry.id)).toBeNull();
    expect(await listPlanEntries(testPrisma, su(w.mate))).toEqual([]);
  });

  it("a new owner stops being an assignee, and somebody who leaves the team loses the lead", async () => {
    await assignUserToLead(testPrisma, su(w.owner), w.lead.id, w.idle.id);
    await updateLead(testPrisma, su(w.adminA), w.lead.id, { ownerId: w.mate.id });
    expect((await testPrisma.leadAssignment.findMany({ where: { leadId: w.lead.id } })).map((r) => r.userId))
      .toEqual([w.idle.id]);
    const root = await makeUser("SUPER_ADMIN");
    await setUserTeam(testPrisma, { ...su(root), companyId: w.companyId }, w.idle.id, w.teamB.id);
    expect(await rows(w.lead)).toBe(0);
  });

  it("converting the lead carries the assignees over, and the owner stays the manager", async () => {
    await testPrisma.stage.update({ where: { id: w.stages[0].id }, data: { type: "WON" } });
    const { account } = await convertLeadToAccount(testPrisma, su(w.mate), w.lead.id);
    expect(account.accountManagerId).toBe(w.owner.id);
    expect((await getAccount(testPrisma, su(w.mate), account.id))?.id).toBe(account.id);
    expect(await getAccount(testPrisma, su(w.idle), account.id)).toBeNull();
  });
});
