import { describe, it, expect, beforeEach, afterAll } from "vitest";
import { ForbiddenError, NotFoundError } from "@/lib/auth/guards";
import { testPrisma, resetDb } from "@/test/db";
import { buildingKey, makeTeamWithUsers, makeUser, su, uniq } from "@/test/fixtures";
import { BuildingClaimedError } from "./building-claim";
import { listStages, seedTeamStages } from "./stages";
import { createLead } from "./leads";
import { planAccountMeeting, planFreeEntry, planLeadMeeting, type PlanResult } from "./work-plan";

// PlanResult is a DISCRIMINATED UNION — `createdLeadId` exists only on the LEAD branch, because
// only that branch can have claimed a building. So a test reading it has to narrow first, which is
// the type system enforcing the same thing the UI needs: you cannot ask "which lead did this
// create" of a result that attached to an account.
function expectLead(r: PlanResult): Extract<PlanResult, { attachedTo: "LEAD" }> {
  expect(r.attachedTo).toBe("LEAD");
  if (r.attachedTo !== "LEAD") throw new Error(`expected a LEAD result, got ${r.attachedTo}`);
  return r;
}

// FIND-OR-LINK. One building is worked by exactly one team at a time, so typing a building name
// into the planner is never unambiguously "make me a new one" — it depends on who holds it. These
// tests are the decision table, plus the race the advisory lock exists for.

async function fixture(companyId?: string) {
  const t = await makeTeamWithUsers(companyId ? { companyId } : {});
  await seedTeamStages(testPrisma, t.companyId, t.team.id);
  const stages = await listStages(testPrisma, { companyId: t.companyId, teamId: t.team.id });
  const other = await makeUser("MEMBER", t.team);
  return {
    ...t, stages, other, suOther: su(other),
    open: stages.filter((s) => s.type === "OPEN").sort((a, b) => a.order - b.order)[0],
    won: stages.find((s) => s.type === "WON")!,
  };
}

const AT_TEN = new Date(Date.UTC(2031, 0, 6, 10, 0));
const AT_NOON = new Date(Date.UTC(2031, 0, 6, 12, 0));
const MEETING = { kind: "MEETING" as const, title: "Site visit", startAt: AT_TEN, dueAt: AT_NOON };

describe("planLeadMeeting: nobody holds the building", () => {
  beforeEach(resetDb);
  afterAll(() => testPrisma.$disconnect());

  it("claims it — a new lead in the planner's team, in its first OPEN stage, plus the meeting", async () => {
    const t = await fixture();
    const name = uniq("Sabah City ");

    const r = expectLead(await planLeadMeeting(testPrisma, t.suMember, {
      newBuilding: { name, contactName: "Rashad", phone: "+99450" }, activity: MEETING,
    }));

    expect(r.createdLeadId).toBeTruthy();
    expect(r.targetName).toBe(name);

    const lead = await testPrisma.lead.findUniqueOrThrow({ where: { id: r.createdLeadId! } });
    expect(lead.teamId).toBe(t.team.id);
    expect(lead.ownerId).toBe(t.member.id);
    expect(lead.companyName).toBe(name);
    expect(lead.contactName).toBe("Rashad");
    // The claim is staked, under the same normalization every other writer uses.
    expect(lead.buildingKey).toBe(buildingKey(name));
    // FIRST OPEN STAGE BY `order`, never merely the first stage: a team whose lowest-ordered
    // column happened to be Won must not swallow a brand-new building.
    expect(lead.stageId).toBe(t.open.id);
    expect(lead.wonAt).toBeNull();

    const task = await testPrisma.task.findFirstOrThrow({ where: { leadId: lead.id } });
    expect(task.kind).toBe("MEETING");
    expect(task.title).toBe("Site visit");
    expect(task.startAt).toEqual(AT_TEN);
    expect(task.dueDate).toEqual(AT_NOON);
    // The planner owns the lead, so they can be assigned it.
    expect(task.assigneeId).toBe(t.member.id);
  });

  it("books a team admin's plan on the admin, who can open any lead in their own team", async () => {
    const t = await fixture();
    const r = expectLead(await planLeadMeeting(testPrisma, t.suAdmin, {
      newBuilding: { name: uniq("Admin Tower "), contactName: "C" }, activity: MEETING,
    }));
    const task = await testPrisma.task.findFirstOrThrow({ where: { leadId: r.createdLeadId! } });
    expect(task.assigneeId).toBe(t.admin.id);
  });

  it("refuses a PARTNER_VIEWER and an ONBOARDING user before any id is read", async () => {
    const t = await fixture();
    const partner = su(await makeUser("PARTNER_VIEWER", t.team, { teamId: null }));
    const onboarding = su(await makeUser("ONBOARDING", t.team, { teamId: null }));
    const args = { newBuilding: { name: uniq("Nope "), contactName: "C" }, activity: MEETING };
    await expect(planLeadMeeting(testPrisma, partner, args)).rejects.toThrow(ForbiddenError);
    await expect(planLeadMeeting(testPrisma, onboarding, args)).rejects.toThrow(ForbiddenError);
    expect(await testPrisma.lead.count()).toBe(0);
  });
});

describe("planLeadMeeting: a lead already holds the building", () => {
  beforeEach(resetDb);
  afterAll(() => testPrisma.$disconnect());

  it("LINKS to the existing lead instead of duplicating the building", async () => {
    const t = await fixture();
    const name = uniq("Linked Tower ");
    const existing = await createLead(testPrisma, t.suMember, {
      title: name, contactName: "C", stageId: t.open.id, companyName: name,
    });

    const r = expectLead(await planLeadMeeting(testPrisma, t.suMember, {
      newBuilding: { name, contactName: "Someone Else" }, activity: MEETING,
    }));

    // THE WHOLE POINT: no second record for one building, and the client is told nothing was
    // created so it can say "added to your existing lead".
    expect(r.createdLeadId).toBeUndefined();
    expect(await testPrisma.lead.count({ where: { buildingKey: buildingKey(name) } })).toBe(1);
    const tasks = await testPrisma.task.findMany({ where: { leadId: existing.id } });
    expect(tasks.length).toBe(1);
    expect(tasks[0].title).toBe("Site visit");
  });

  it("links by leadId when the caller picked the lead outright", async () => {
    const t = await fixture();
    const lead = await createLead(testPrisma, t.suMember, {
      title: "Picked", contactName: "C", stageId: t.open.id, companyName: uniq("Picked "),
    });

    const r = expectLead(
      await planLeadMeeting(testPrisma, t.suMember, { leadId: lead.id, activity: MEETING }),
    );

    expect(r.createdLeadId).toBeUndefined();
    expect(await testPrisma.task.count({ where: { leadId: lead.id } })).toBe(1);
  });

  it("refuses a MEMBER a teammate's lead, identically to an invented id", async () => {
    const t = await fixture();
    const theirs = await createLead(testPrisma, t.suOther, {
      title: "Theirs", contactName: "C", stageId: t.open.id, companyName: uniq("Theirs "),
    });

    // A MEMBER sees only its own leads (scope.ts), so a teammate's real lead id and an id that
    // never existed must answer the same thing — otherwise the difference is an id-probing oracle
    // over every lead in the org.
    const real = await planLeadMeeting(testPrisma, t.suMember, { leadId: theirs.id, activity: MEETING })
      .catch((e) => e);
    const fake = await planLeadMeeting(testPrisma, t.suMember, { leadId: "cl_nope", activity: MEETING })
      .catch((e) => e);
    expect(real).toBeInstanceOf(NotFoundError);
    expect(fake).toBeInstanceOf(NotFoundError);
    expect(real.message).toBe(fake.message);
    expect(await testPrisma.task.count()).toBe(0);
  });

  it("409s a MEMBER who names the BUILDING a teammate holds, naming the holder and nothing else", async () => {
    const t = await fixture();
    const name = uniq("Teammate Tower ");
    const theirs = await createLead(testPrisma, t.suOther, {
      title: name, contactName: "C", stageId: t.open.id, companyName: name,
    });

    const err = await planLeadMeeting(testPrisma, t.suMember, {
      newBuilding: { name, contactName: "C" }, activity: MEETING,
    }).catch((e) => e);

    expect(err).toBeInstanceOf(BuildingClaimedError);
    expect(err.holderName).toBe(t.other.name);
    // CHANGED ON PURPOSE: CRM lead reads are company-wide now, so this MEMBER can open their
    // teammate's lead regardless and the link is no longer a disclosure — it makes the refusal
    // actionable instead of a dead end. The holder's NAME is still the substance of the message.
    expect(err.message).toContain(`/crm/${theirs.id}`);
    // Nothing was written on the way to the refusal — not a lead, not a task.
    expect(await testPrisma.lead.count({ where: { buildingKey: buildingKey(name) } })).toBe(1);
    expect(await testPrisma.task.count()).toBe(0);
  });

  it("409s across teams, carrying no record id", async () => {
    const a = await fixture();
    const b = await fixture(a.companyId);
    const name = uniq("Cross Tower ");
    const held = await createLead(testPrisma, a.suMember, {
      title: name, contactName: "C", stageId: a.open.id, companyName: name,
    });

    // b's ADMIN: the widest role inside b, and still another team's record.
    const err = await planLeadMeeting(testPrisma, b.suAdmin, {
      newBuilding: { name, contactName: "C" }, activity: MEETING,
    }).catch((e) => e);

    expect(err).toBeInstanceOf(BuildingClaimedError);
    expect(err.holderName).toBe(a.member.name);
    expect(err.holderTeamName).toBe(a.team.name);
    // CHANGED ON PURPOSE: a LEAD holder's link now follows CRM read access, which is company-wide,
    // so a cross-team MEMBER gets it. The withheld-link rule still applies to ACCOUNT holders,
    // since account scope was deliberately NOT opened — see building-claim.test.ts.
    expect(err.message).toContain(`/crm/${held.id}`);
    expect(await testPrisma.lead.count({ where: { buildingKey: buildingKey(name) } })).toBe(1);
    expect(await testPrisma.task.count()).toBe(0);
  });
});

describe("planLeadMeeting: an account holds the building", () => {
  beforeEach(resetDb);
  afterAll(() => testPrisma.$disconnect());

  // Raw, because createAccount would re-stake the claim itself; here the account simply IS the
  // holder before the planner arrives.
  async function holdAsAccount(t: Awaited<ReturnType<typeof fixture>>, name: string, managerId: string) {
    return testPrisma.account.create({
      data: {
        companyId: t.companyId, teamId: t.team.id, name,
        buildingKey: buildingKey(name), accountManagerId: managerId,
      },
    });
  }

  it("creates an AccountTask and reports attachedTo ACCOUNT", async () => {
    const t = await fixture();
    const name = uniq("Customer Tower ");
    const account = await holdAsAccount(t, name, t.member.id);

    const r = await planLeadMeeting(testPrisma, t.suMember, {
      newBuilding: { name, contactName: "C" }, activity: MEETING,
    });

    // The sales deal is over, so the meeting belongs on the customer record — and the UI gets to
    // SAY so rather than silently filing it where the planner did not expect.
    expect(r.attachedTo).toBe("ACCOUNT");
    expect(r.targetName).toBe(name);
    expect(await testPrisma.lead.count()).toBe(0);
    const tasks = await testPrisma.accountTask.findMany({ where: { accountId: account.id } });
    expect(tasks.length).toBe(1);
    expect(tasks[0].kind).toBe("MEETING");
    expect(tasks[0].startAt).toEqual(AT_TEN);
    expect(tasks[0].dueDate).toEqual(AT_NOON);
    expect(tasks[0].assigneeId).toBe(t.member.id);
  });

  it("409s a MEMBER who neither manages nor is assigned to the holding account", async () => {
    const t = await fixture();
    const name = uniq("Someone Elses Customer ");
    await holdAsAccount(t, name, t.other.id);

    const err = await planLeadMeeting(testPrisma, t.suMember, {
      newBuilding: { name, contactName: "C" }, activity: MEETING,
    }).catch((e) => e);

    expect(err).toBeInstanceOf(BuildingClaimedError);
    expect(err.message).not.toContain("/accounts/");
    expect(await testPrisma.accountTask.count()).toBe(0);
    expect(await testPrisma.lead.count()).toBe(0);
  });

  it("attaches once the MEMBER is ASSIGNED to the account", async () => {
    const t = await fixture();
    const name = uniq("Assigned Customer ");
    const account = await holdAsAccount(t, name, t.other.id);
    // An AccountAssignment row is what puts a building in a MEMBER's scope (scope.ts), so the
    // SAME planner now legitimately reaches the same account.
    await testPrisma.accountAssignment.create({
      data: { companyId: t.companyId, accountId: account.id, userId: t.member.id },
    });

    const r = await planLeadMeeting(testPrisma, t.suMember, {
      newBuilding: { name, contactName: "C" }, activity: MEETING,
    });

    expect(r.attachedTo).toBe("ACCOUNT");
    expect(await testPrisma.accountTask.count({ where: { accountId: account.id } })).toBe(1);
  });
});

describe("planLeadMeeting: two planners, one new building", () => {
  beforeEach(resetDb);
  afterAll(() => testPrisma.$disconnect());

  it("produces EXACTLY ONE lead, and the loser gets a 409 rather than a raw P2002", async () => {
    const t = await fixture();
    const name = uniq("Race Tower ");
    const plan = (user: typeof t.suAdmin) =>
      planLeadMeeting(testPrisma, user, {
        newBuilding: { name, contactName: "C" }, activity: MEETING,
      });

    // THE WHOLE REASON THE ADVISORY LOCK EXISTS. Both planners read the claim at the same moment;
    // the lock serialises them on (companyId, key), so the second one reads the first one's
    // COMMITTED lead instead of inserting a second claim on the same building.
    const results = await Promise.allSettled([plan(t.suMember), plan(t.suOther)]);

    expect(await testPrisma.lead.count({ where: { buildingKey: buildingKey(name) } })).toBe(1);

    // "Who claimed the building" is exactly "whose result carries a createdLeadId", and only the
    // LEAD branch can.
    const claimed = (r: PromiseSettledResult<PlanResult>) =>
      r.status === "fulfilled" && r.value.attachedTo === "LEAD" && !!r.value.createdLeadId;
    expect(results.filter(claimed).length).toBe(1);

    // The loser either LINKED to the winner's lead (same team, so it may be in scope) or got the
    // claim 409 — never a unique-index violation, which is what the client would otherwise see as
    // an unexplained 409 with no holder in it.
    const loser = results.find((r) => !claimed(r))!;
    if (loser.status === "rejected") {
      expect(loser.reason).toBeInstanceOf(BuildingClaimedError);
    } else {
      expect(loser.value.attachedTo).toBe("LEAD");
    }
    // One lead, and one meeting per planner that got through.
    const leadId = (await testPrisma.lead.findFirstOrThrow({ where: { buildingKey: buildingKey(name) } })).id;
    const tasks = await testPrisma.task.count({ where: { leadId } });
    expect(tasks).toBe(results.filter((r) => r.status === "fulfilled").length);
  });
});

describe("planAccountMeeting and planFreeEntry", () => {
  beforeEach(resetDb);
  afterAll(() => testPrisma.$disconnect());

  it("books on an account the caller may write to", async () => {
    const t = await fixture();
    const name = uniq("Named Customer ");
    const account = await testPrisma.account.create({
      data: {
        companyId: t.companyId, teamId: t.team.id, name,
        buildingKey: buildingKey(name), accountManagerId: t.member.id,
      },
    });

    const r = await planAccountMeeting(testPrisma, t.suMember, account.id, MEETING);
    expect(r.attachedTo).toBe("ACCOUNT");
    expect(await testPrisma.accountTask.count({ where: { accountId: account.id } })).toBe(1);
  });

  it("refuses an account out of scope, identically to an invented id", async () => {
    const a = await fixture();
    const b = await fixture(a.companyId);
    const name = uniq("B's Customer ");
    const account = await testPrisma.account.create({
      data: {
        companyId: b.companyId, teamId: b.team.id, name,
        buildingKey: buildingKey(name), accountManagerId: b.member.id,
      },
    });

    const real = await planAccountMeeting(testPrisma, a.suMember, account.id, MEETING).catch((e) => e);
    const fake = await planAccountMeeting(testPrisma, a.suMember, "cl_nope", MEETING).catch((e) => e);
    expect(real).toBeInstanceOf(NotFoundError);
    expect(real.message).toBe(fake.message);
  });

  it("refuses an ONBOARDING user the account path — edit_accounts is hoisted above the lookup", async () => {
    const t = await fixture();
    const onboarding = su(await makeUser("ONBOARDING", t.team, { teamId: null }));
    // ForbiddenError and not NotFound, and raised BEFORE any id is read: the capability check
    // never looks at an id, so the refusal cannot depend on whether the id was real.
    await expect(planAccountMeeting(testPrisma, onboarding, "cl_anything", MEETING))
      .rejects.toThrow(ForbiddenError);
  });

  it("writes a free-standing entry with no lead and no account", async () => {
    const t = await fixture();
    const r = await planFreeEntry(testPrisma, t.suMember, {
      kind: "TASK", title: "Office day", startAt: AT_TEN, dueAt: AT_NOON,
    });
    expect(r.attachedTo).toBe("NONE");
    const entry = await testPrisma.planEntry.findUniqueOrThrow({ where: { id: r.entry.id } });
    expect(entry.ownerId).toBe(t.member.id);
    expect(entry.teamId).toBe(t.team.id);
    expect(entry.dueDate).toEqual(AT_NOON);
    expect(await testPrisma.lead.count()).toBe(0);
  });
});
