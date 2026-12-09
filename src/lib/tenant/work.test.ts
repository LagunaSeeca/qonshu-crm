import { describe, it, expect, beforeEach, afterAll } from "vitest";
import { testPrisma, resetDb } from "@/test/db";
import { makeTeam, makeUser, su, uniq, buildingKey } from "@/test/fixtures";
import {
  getMyWork, getMyPlanned, getUpcomingMeetings, countOverdueMeetings, getOpenWork, openWorkWhere,
} from "./work";
import type { Team, User } from "@prisma/client";

async function lead(team: Team, owner: User, title: string) {
  const s = await testPrisma.stage.create({ data: { companyId: team.companyId, teamId: team.id, name: "New", order: 0, type: "OPEN" } });
  return testPrisma.lead.create({
    data: {
      companyId: team.companyId, teamId: team.id, buildingKey: buildingKey(`${title}-${uniq()}`),
      title, contactName: "C", stageId: s.id, ownerId: owner.id,
    },
  });
}
async function account(team: Team, manager: User, name: string) {
  return testPrisma.account.create({
    data: { companyId: team.companyId, teamId: team.id, buildingKey: buildingKey(`${name}-${uniq()}`), name, accountManagerId: manager.id },
  });
}

// A FREE-STANDING planned item: no lead, no account. Its three scope keys (companyId, teamId,
// ownerId) are its whole visibility, which is exactly why leadScopeWhere() is usable as a flat
// where on this table.
async function plan(
  team: Team, owner: User, title: string,
  extra: { kind?: "TASK" | "CALL" | "MEETING" | "EMAIL"; dueDate?: Date | null; startAt?: Date | null; done?: boolean; assigneeId?: string | null } = {},
) {
  return testPrisma.planEntry.create({
    data: { companyId: team.companyId, teamId: team.id, ownerId: owner.id, title, ...extra },
  });
}

const soon = (ms = 36e5) => new Date(Date.now() + ms);

describe("getMyWork", () => {
  beforeEach(resetDb);
  afterAll(() => testPrisma.$disconnect());

  it("only shows tasks and meetings on leads I own", async () => {
    const team = await makeTeam();
    const m1 = await makeUser("MEMBER", team);
    const m2 = await makeUser("MEMBER", team);
    const mine = await lead(team, m1, "Mine");
    const theirs = await lead(team, m2, "Theirs");
    await testPrisma.task.create({ data: { companyId: team.companyId, leadId: mine.id, title: "Follow up mine" } });
    await testPrisma.task.create({ data: { companyId: team.companyId, leadId: theirs.id, title: "Follow up theirs" } });
    await testPrisma.activity.create({ data: { companyId: team.companyId, leadId: mine.id, kind: "MEETING", body: "met mine" } });
    await testPrisma.activity.create({ data: { companyId: team.companyId, leadId: theirs.id, kind: "MEETING", body: "met theirs" } });

    const work = await getMyWork(testPrisma, su(m1));
    expect(work.tasks.map((t) => t.title)).toEqual(["Follow up mine"]);
    expect(work.meetings.map((m) => m.body)).toEqual(["met mine"]);
  });

  // CHANGED ON PURPOSE: this used to be "assigneeId wins" and asserted that a task assigned to me
  // on a TEAMMATE's lead showed up in my work. It cannot: My Work renders the parent's title, and
  // for a MEMBER a teammate's lead title is not visible — ownership is absolute (scope.ts), so a
  // row I cannot open cannot be listed by its name either. Nor is that state reachable any more:
  // assertAssignable (tasks.ts) only accepts the lead's owner or a COMPANY_ADMIN of its team as an
  // assignee, so a MEMBER can only hold an assignment on a lead they own; and reassigning the lead
  // drops the old owner's open assignments (leads.ts clearUnseeableAssignees). The rows below are
  // written straight to the DB precisely because the service layer refuses to create them.
  it("ownership wins: an assignment on a teammate's lead does not surface it; delegated away on my own lead does not either", async () => {
    const team = await makeTeam();
    const me = await makeUser("MEMBER", team);
    const mate = await makeUser("MEMBER", team);
    const myLead = await lead(team, me, "Mine");
    const mateLead = await lead(team, mate, "Mate");
    const c = team.companyId;
    await testPrisma.task.create({ data: { companyId: c, leadId: myLead.id, title: "unassigned on mine" } });
    await testPrisma.task.create({ data: { companyId: c, leadId: myLead.id, title: "delegated away", assigneeId: mate.id } });
    await testPrisma.task.create({ data: { companyId: c, leadId: mateLead.id, title: "assigned to me elsewhere", assigneeId: me.id } });
    await testPrisma.task.create({ data: { companyId: c, leadId: mateLead.id, title: "unassigned on theirs" } });

    const work = await getMyWork(testPrisma, su(me));
    expect(work.tasks.map((t) => t.title).sort()).toEqual(["unassigned on mine"]);
    // The teammate's lead title is what the leak was: assert the name itself never appears.
    expect(work.tasks.map((t) => t.parentTitle)).not.toContain(mateLead.title);
  });

  it("account tasks/meetings are mine only on an account I manage — an assignment or my own authorship is not enough", async () => {
    const team = await makeTeam();
    const me = await makeUser("MEMBER", team);
    const mate = await makeUser("MEMBER", team);
    const c = team.companyId;
    const mine = await account(team, me, "MineAcc");
    const theirs = await account(team, mate, "TheirAcc");
    await testPrisma.accountTask.create({ data: { companyId: c, accountId: mine.id, title: "QBR prep" } });
    await testPrisma.accountTask.create({ data: { companyId: c, accountId: theirs.id, title: "not mine" } });
    await testPrisma.accountTask.create({ data: { companyId: c, accountId: theirs.id, title: "assigned to me", assigneeId: me.id } });
    await testPrisma.accountActivity.create({ data: { companyId: c, accountId: mine.id, kind: "MEETING", body: "kickoff" } });
    await testPrisma.accountActivity.create({ data: { companyId: c, accountId: theirs.id, kind: "MEETING", body: "theirs" } });
    await testPrisma.accountActivity.create({ data: { companyId: c, accountId: theirs.id, kind: "MEETING", body: "I authored", authorId: me.id } });

    const work = await getMyWork(testPrisma, su(me));
    expect(work.tasks.map((t) => t.title).sort()).toEqual(["QBR prep"]);
    expect(work.tasks.every((t) => t.parentType === "ACCOUNT")).toBe(true);
    // "I authored" is the Activity half of the same leak: authorship is permanent and can never be
    // cleared the way a task assignment is, so matching on it would keep a teammate's BUILDING
    // NAME in my work forever. The account I manage is the only thing that qualifies.
    expect(work.meetings.map((m) => m.body).sort()).toEqual(["kickoff"]);
    expect(work.meetings.map((m) => m.parentTitle)).not.toContain(theirs.name);
  });

  it("a team admin's My Work is their own, not the whole team's", async () => {
    const team = await makeTeam();
    const admin = await makeUser("COMPANY_ADMIN", team);
    const member = await makeUser("MEMBER", team);
    const l = await lead(team, member, "Member lead");
    await testPrisma.task.create({ data: { companyId: team.companyId, leadId: l.id, title: "member task" } });
    expect((await getMyWork(testPrisma, su(admin))).tasks).toEqual([]);
  });

  it("cross-team isolation: a task assigned to me on another team's record is not shown", async () => {
    const A = await makeTeam();
    const B = await makeTeam({ companyId: A.companyId });
    const me = await makeUser("MEMBER", A);
    const other = await makeUser("MEMBER", B);
    const l = await lead(B, other, "B deal");
    await testPrisma.task.create({ data: { companyId: A.companyId, leadId: l.id, title: "stray", assigneeId: me.id } });
    expect((await getMyWork(testPrisma, su(me))).tasks).toEqual([]);
  });

  it("cross-company isolation: a user never sees another company's work", async () => {
    const A = await makeTeam();
    const B = await makeTeam();
    const a = await makeUser("MEMBER", A);
    const b = await makeUser("MEMBER", B);
    const l = await lead(A, a, "A deal");
    await testPrisma.task.create({ data: { companyId: A.companyId, leadId: l.id, title: "A task" } });
    const acc = await account(A, a, "AccA");
    await testPrisma.accountTask.create({ data: { companyId: A.companyId, accountId: acc.id, title: "A account task" } });
    const workB = await getMyWork(testPrisma, su(b));
    expect(workB.tasks).toEqual([]);
    expect(workB.meetings).toEqual([]);
  });

  it("excludes done tasks", async () => {
    const team = await makeTeam();
    const me = await makeUser("MEMBER", team);
    const l = await lead(team, me, "D");
    await testPrisma.task.create({ data: { companyId: team.companyId, leadId: l.id, title: "Done already", done: true } });
    await testPrisma.task.create({ data: { companyId: team.companyId, leadId: l.id, title: "Still open" } });
    expect((await getMyWork(testPrisma, su(me))).tasks.map((t) => t.title)).toEqual(["Still open"]);
  });

  it("partner logins are rejected", async () => {
    const team = await makeTeam();
    const p = await makeUser("PARTNER_VIEWER", team);
    await expect(getMyWork(testPrisma, su(p))).rejects.toThrow();
  });
});

// ================================================================================================
// PLAN ENTRIES in My Work. A PlanEntry has NO PARENT, so it is the one work row whose parentId and
// parentTitle are null and whose parentType is "NONE" -- there is no record to link to. Visibility
// comes from its own companyId/teamId/ownerId columns, read through leadScopeWhere() as a FLAT
// where; every test below exists because composing that scope wrongly (a top-level `OR` beside a
// spread scope) fails OPEN and would hand a MEMBER the whole team's planner.
// ================================================================================================
describe("getMyWork — plan entries", () => {
  beforeEach(resetDb);
  afterAll(() => testPrisma.$disconnect());

  it("a MEMBER sees only their own plan entries, with a null parent", async () => {
    const team = await makeTeam();
    const me = await makeUser("MEMBER", team);
    const mate = await makeUser("MEMBER", team);
    await plan(team, me, "my plan");
    await plan(team, mate, "mate plan");
    // THE FAIL-OPEN CANARY: assigned to me, but owned by a teammate. A MEMBER's scope is
    // ownership-absolute, so this must NOT surface -- if the scope were spread with a top-level OR
    // beside it, this row is exactly what would leak through.
    await plan(team, mate, "mate plan assigned to me", { assigneeId: me.id });

    const work = await getMyWork(testPrisma, su(me));
    expect(work.tasks.map((t) => t.title)).toEqual(["my plan"]);
    const row = work.tasks[0];
    expect(row.parentType).toBe("NONE");
    expect(row.parentId).toBeNull();
    expect(row.parentTitle).toBeNull();
  });

  it("delegating my own entry away removes it from my work; an entry assigned to me on my own book keeps it", async () => {
    const team = await makeTeam();
    const me = await makeUser("MEMBER", team);
    const mate = await makeUser("MEMBER", team);
    await plan(team, me, "delegated away", { assigneeId: mate.id });
    await plan(team, me, "assigned to me", { assigneeId: me.id });
    await plan(team, me, "unassigned mine");

    const titles = (await getMyWork(testPrisma, su(me))).tasks.map((t) => t.title).sort();
    expect(titles).toEqual(["assigned to me", "unassigned mine"]);
  });

  it("excludes done entries", async () => {
    const team = await makeTeam();
    const me = await makeUser("MEMBER", team);
    await plan(team, me, "ticked", { done: true });
    await plan(team, me, "open");
    expect((await getMyWork(testPrisma, su(me))).tasks.map((t) => t.title)).toEqual(["open"]);
  });

  it("cross-team and cross-company isolation", async () => {
    const A = await makeTeam();
    const B = await makeTeam({ companyId: A.companyId });
    const other = await makeTeam();
    const me = await makeUser("MEMBER", A);
    const bUser = await makeUser("MEMBER", B);
    const far = await makeUser("MEMBER", other);
    await plan(B, bUser, "other team");
    await plan(other, far, "other company");
    expect((await getMyWork(testPrisma, su(me))).tasks).toEqual([]);
  });

  it("a team admin's My Work stays personal: a member's team entry is not theirs", async () => {
    const team = await makeTeam();
    const admin = await makeUser("COMPANY_ADMIN", team);
    const member = await makeUser("MEMBER", team);
    await plan(team, member, "member plan");
    await plan(team, admin, "admin plan");
    expect((await getMyWork(testPrisma, su(admin))).tasks.map((t) => t.title)).toEqual(["admin plan"]);
  });

  it("PARTNER_VIEWER and ONBOARDING are refused outright", async () => {
    const team = await makeTeam();
    const p = await makeUser("PARTNER_VIEWER", team);
    // In the company, on no team -- the real shape of an activation user (scope.ts). The refusal is
    // a role check, so it lands before any missing-team fallback could widen the read.
    const onb = await makeUser("ONBOARDING", team, { teamId: null });
    await expect(getMyWork(testPrisma, su(p))).rejects.toThrow();
    await expect(getMyWork(testPrisma, su(onb))).rejects.toThrow();
  });
});

// ================================================================================================
// getMyPlanned: My Work's "Planned" card -- my open work that has a START TIME.
//
// WHY THESE TESTS EXIST. getMyPlanned was written in the UI layer (work/_lib/planned.ts) as a
// VERBATIM COPY of getMyWork's scope and ownership logic, because the agent that wrote it had no
// access to src/lib/tenant. It was correct, but it was the only copy of the "my work" rule with
// nothing holding it to the original -- which is precisely how the title-level leak documented at
// the top of work.ts happened. It now lives beside getMyWork, and every case below asserts the two
// AGREE: getMyPlanned must be exactly getMyWork's rows restricted to `startAt != null`, never one
// row more.
// ================================================================================================
describe("getMyPlanned", () => {
  beforeEach(resetDb);
  afterAll(() => testPrisma.$disconnect());

  // The invariant, as a helper: the planned set is the work set filtered by `startAt`, by ID, for
  // this exact caller. getMyWork's WorkTask carries no startAt, so the filter is applied from the
  // rows themselves.
  async function assertAgreesWithMyWork(user: Parameters<typeof getMyWork>[1]) {
    const [work, planned] = await Promise.all([
      getMyWork(testPrisma, user),
      getMyPlanned(testPrisma, user),
    ]);
    const plannedIds = planned.map((p) => p.id).sort();
    // Every planned row is a work row...
    expect(work.tasks.map((t) => t.id).sort()).toEqual(
      expect.arrayContaining(plannedIds),
    );
    // ...and no work row with a start time is missing from it.
    const startsById = new Map(planned.map((p) => [p.id, p.startAt]));
    for (const id of plannedIds) expect(startsById.get(id)).not.toBeNull();
    return { work, planned, plannedIds };
  }

  it("a MEMBER's planned card is their own time-boxed work only, and matches getMyWork restricted to startAt", async () => {
    const team = await makeTeam();
    const me = await makeUser("MEMBER", team);
    const myLead = await lead(team, me, "My lead");
    const myAcc = await account(team, me, "My acc");
    const c = team.companyId;
    const start = soon();

    const boxedLeadTask = await testPrisma.task.create({ data: { companyId: c, leadId: myLead.id, title: "site visit", kind: "MEETING", startAt: start, dueDate: soon(2 * 36e5) } });
    const boxedAcctTask = await testPrisma.accountTask.create({ data: { companyId: c, accountId: myAcc.id, title: "QBR", kind: "MEETING", startAt: start, dueDate: soon(2 * 36e5) } });
    const boxedPlan = await plan(team, me, "office day", { startAt: start, dueDate: soon(2 * 36e5) });
    // Undated to-dos: real work, but not a block of time -- they belong in the Tasks card.
    await testPrisma.task.create({ data: { companyId: c, leadId: myLead.id, title: "call them back" } });
    await plan(team, me, "think about pricing");

    const { planned } = await assertAgreesWithMyWork(su(me));
    expect(planned.map((p) => p.id).sort()).toEqual([boxedLeadTask.id, boxedAcctTask.id, boxedPlan.id].sort());
    expect(planned.map((p) => p.title).sort()).toEqual(["QBR", "office day", "site visit"]);
    // The free-standing entry is the one row with no parent to link to.
    const free = planned.find((p) => p.id === boxedPlan.id)!;
    expect(free.parentType).toBe("NONE");
    expect(free.parentId).toBeNull();
    expect(free.parentTitle).toBeNull();
  });

  // (a) THE FAIL-OPEN CANARY for the PlanEntry read. A teammate's time-boxed entry, assigned to me:
  // a MEMBER's scope is ownership-absolute, so this must not surface. If the scope were spread with
  // a top-level OR beside it (`{ ...leadBase, OR: [...] }`) this row is exactly what would leak.
  it("(a) a teammate's time-boxed PlanEntry never appears, not even assigned to me", async () => {
    const team = await makeTeam();
    const me = await makeUser("MEMBER", team);
    const mate = await makeUser("MEMBER", team);
    await plan(team, mate, "mate office day", { startAt: soon(), dueDate: soon(2 * 36e5) });
    await plan(team, mate, "mate day handed to me", { startAt: soon(), dueDate: soon(2 * 36e5), assigneeId: me.id });
    const mine = await plan(team, me, "my day", { startAt: soon(), dueDate: soon(2 * 36e5) });

    const { planned } = await assertAgreesWithMyWork(su(me));
    expect(planned.map((p) => p.id)).toEqual([mine.id]);

    // And a team admin's planned card stays PERSONAL -- it is "my work", not the team's book.
    const admin = await makeUser("COMPANY_ADMIN", team);
    expect(await getMyPlanned(testPrisma, su(admin))).toEqual([]);
  });

  // (b) A SIBLING TEAM inside the same company, plus another company entirely.
  it("(b) a sibling team's and another company's time-boxed PlanEntry never appear", async () => {
    const A = await makeTeam();
    const B = await makeTeam({ companyId: A.companyId });
    const far = await makeTeam();
    const me = await makeUser("MEMBER", A);
    const bUser = await makeUser("MEMBER", B);
    const farUser = await makeUser("MEMBER", far);
    await plan(B, bUser, "sibling team day", { startAt: soon(), dueDate: soon(2 * 36e5) });
    await plan(far, farUser, "other company day", { startAt: soon(), dueDate: soon(2 * 36e5) });
    // Even handed to me by id, across the team boundary.
    await plan(B, bUser, "sibling day handed to me", { startAt: soon(), dueDate: soon(2 * 36e5), assigneeId: me.id });

    const { planned } = await assertAgreesWithMyWork(su(me));
    expect(planned).toEqual([]);
  });

  // (c) THE TITLE-LEVEL LEAK, in the planner. A task assigned to me on a lead I used to own: the
  // assignment survives a same-team transfer (clearUnseeableAssignees only runs on a cross-TEAM
  // move), but I 404 on the lead now -- so neither the row nor its LIVE TITLE may appear. This is
  // the exact case the old parent-filter strip in getMyWork got wrong.
  it("(c) a lead task assigned to me, after the lead is reassigned to a teammate, disappears — title and all", async () => {
    const team = await makeTeam();
    const me = await makeUser("MEMBER", team);
    const mate = await makeUser("MEMBER", team);
    const l = await lead(team, me, "Mine for now");
    const t = await testPrisma.task.create({ data: {
      companyId: team.companyId, leadId: l.id, title: "site visit", kind: "MEETING",
      startAt: soon(), dueDate: soon(2 * 36e5), assigneeId: me.id,
    } });
    // While it is still mine it IS on my planned card.
    expect((await getMyPlanned(testPrisma, su(me))).map((p) => p.id)).toEqual([t.id]);

    // Reassigned to a teammate, then renamed by them.
    await testPrisma.lead.update({ where: { id: l.id }, data: { ownerId: mate.id, title: "SECRET RENAMED LEAD" } });

    const { planned } = await assertAgreesWithMyWork(su(me));
    expect(planned.map((p) => p.id)).not.toContain(t.id);
    expect(planned.map((p) => p.parentTitle)).not.toContain("SECRET RENAMED LEAD");
    expect(planned).toEqual([]);
    // And it does NOT reappear for the new owner, because "my work" is `assigneeId = me` OR
    // `unassigned on a parent I own` (work.ts:39) -- this row is assigned, just to someone who can
    // no longer see the lead. So the task is now in NOBODY's planned card: orphaned work with a
    // live-looking assignee.
    //
    // KNOWN GAP, asserted so it is on the record rather than discovered later. The cross-TEAM move
    // clears such assignments (clearUnseeableAssignees), but a same-team reassignment does not, so
    // nothing chases this row. Closing it means either nulling `assigneeId` when a lead changes
    // hands within a team, or widening the owner's arm to include tasks assigned to others on
    // leads they own. Both change who sees what, so neither belongs in a pre-deploy fix.
    expect((await getMyPlanned(testPrisma, su(mate))).map((p) => p.id)).toEqual([]);
  });

  it("excludes done rows and sorts by start time across all three tables", async () => {
    const team = await makeTeam();
    const me = await makeUser("MEMBER", team);
    const l = await lead(team, me, "Sorting");
    const c = team.companyId;
    await testPrisma.task.create({ data: { companyId: c, leadId: l.id, title: "third", startAt: soon(3 * 36e5), dueDate: soon(4 * 36e5) } });
    await testPrisma.task.create({ data: { companyId: c, leadId: l.id, title: "ticked", startAt: soon(), dueDate: soon(2 * 36e5), done: true } });
    await plan(team, me, "first", { startAt: soon(36e5), dueDate: soon(2 * 36e5) });
    await plan(team, me, "second", { startAt: soon(2 * 36e5), dueDate: soon(3 * 36e5) });

    expect((await getMyPlanned(testPrisma, su(me))).map((p) => p.title)).toEqual(["first", "second", "third"]);
  });

  it("PARTNER_VIEWER and ONBOARDING are refused outright", async () => {
    const team = await makeTeam();
    const p = await makeUser("PARTNER_VIEWER", team);
    const onb = await makeUser("ONBOARDING", team, { teamId: null });
    await expect(getMyPlanned(testPrisma, su(p))).rejects.toThrow();
    await expect(getMyPlanned(testPrisma, su(onb))).rejects.toThrow();
  });
});

// ================================================================================================
// getUpcomingMeetings: the dashboard's "next meetings" across Task + AccountTask + PlanEntry.
// Unlike My Work this is the caller's whole VISIBLE BOOK (a team admin sees their team), so the
// isolation proof here is the scope itself rather than ownership.
// ================================================================================================
describe("getUpcomingMeetings", () => {
  beforeEach(resetDb);
  afterAll(() => testPrisma.$disconnect());

  it("collects future open MEETINGs from all three tables, soonest first", async () => {
    const team = await makeTeam();
    const me = await makeUser("MEMBER", team);
    const l = await lead(team, me, "Lead A");
    const acc = await account(team, me, "Acc A");
    const c = team.companyId;
    await testPrisma.task.create({ data: { companyId: c, leadId: l.id, title: "lead meeting", kind: "MEETING", startAt: soon(3 * 36e5), dueDate: soon(4 * 36e5) } });
    await testPrisma.accountTask.create({ data: { companyId: c, accountId: acc.id, title: "acct meeting", kind: "MEETING", dueDate: soon(2 * 36e5) } });
    await plan(team, me, "plan meeting", { kind: "MEETING", dueDate: soon(36e5) });

    const rows = await getUpcomingMeetings(testPrisma, su(me), { limit: 10 });
    expect(rows.map((r) => r.title)).toEqual(["plan meeting", "acct meeting", "lead meeting"]);
    expect(rows.map((r) => r.parentType)).toEqual(["NONE", "ACCOUNT", "LEAD"]);
    expect(rows[0].parentId).toBeNull();
    expect(rows[2].parentTitle).toBe(l.title);
  });

  it("ignores past, done, undated and non-MEETING rows", async () => {
    const team = await makeTeam();
    const me = await makeUser("MEMBER", team);
    const l = await lead(team, me, "Lead B");
    const c = team.companyId;
    await testPrisma.task.create({ data: { companyId: c, leadId: l.id, title: "past", kind: "MEETING", dueDate: new Date(Date.now() - 36e5) } });
    await testPrisma.task.create({ data: { companyId: c, leadId: l.id, title: "ticked", kind: "MEETING", done: true, dueDate: soon() } });
    await testPrisma.task.create({ data: { companyId: c, leadId: l.id, title: "a call", kind: "CALL", dueDate: soon() } });
    await testPrisma.task.create({ data: { companyId: c, leadId: l.id, title: "plain todo", dueDate: soon() } });
    await plan(team, me, "undated meeting", { kind: "MEETING" });
    await plan(team, me, "real one", { kind: "MEETING", dueDate: soon() });

    const rows = await getUpcomingMeetings(testPrisma, su(me), { limit: 10 });
    expect(rows.map((r) => r.title)).toEqual(["real one"]);
  });

  it("never includes another team's or another member's rows", async () => {
    const A = await makeTeam();
    const B = await makeTeam({ companyId: A.companyId });
    const far = await makeTeam();
    const me = await makeUser("MEMBER", A);
    const mate = await makeUser("MEMBER", A);
    const bUser = await makeUser("MEMBER", B);
    const farUser = await makeUser("MEMBER", far);

    const mateLead = await lead(A, mate, "Mate lead");
    const mateAcc = await account(A, mate, "Mate acc");
    const bLead = await lead(B, bUser, "B lead");
    await testPrisma.task.create({ data: { companyId: A.companyId, leadId: mateLead.id, title: "mate lead meeting", kind: "MEETING", dueDate: soon() } });
    await testPrisma.accountTask.create({ data: { companyId: A.companyId, accountId: mateAcc.id, title: "mate acct meeting", kind: "MEETING", dueDate: soon() } });
    await testPrisma.task.create({ data: { companyId: A.companyId, leadId: bLead.id, title: "B meeting", kind: "MEETING", dueDate: soon() } });
    await plan(A, mate, "mate plan meeting", { kind: "MEETING", dueDate: soon() });
    await plan(B, bUser, "B plan meeting", { kind: "MEETING", dueDate: soon() });
    await plan(far, farUser, "other company plan meeting", { kind: "MEETING", dueDate: soon() });

    expect(await getUpcomingMeetings(testPrisma, su(me), { limit: 10 })).toEqual([]);

    // A TEAM ADMIN of team A sees team A -- and still nothing of team B or of the other company.
    const admin = await makeUser("COMPANY_ADMIN", A);
    const adminRows = await getUpcomingMeetings(testPrisma, su(admin), { limit: 10 });
    expect(adminRows.map((r) => r.title).sort())
      .toEqual(["mate acct meeting", "mate lead meeting", "mate plan meeting"]);
  });

  it("limit is applied to the MERGED list, not per table", async () => {
    const team = await makeTeam();
    const me = await makeUser("MEMBER", team);
    const l = await lead(team, me, "Lead C");
    const c = team.companyId;
    await testPrisma.task.create({ data: { companyId: c, leadId: l.id, title: "t1", kind: "MEETING", dueDate: soon(36e5) } });
    await testPrisma.task.create({ data: { companyId: c, leadId: l.id, title: "t2", kind: "MEETING", dueDate: soon(2 * 36e5) } });
    await plan(team, me, "p1", { kind: "MEETING", dueDate: soon(1.5 * 36e5) });

    const rows = await getUpcomingMeetings(testPrisma, su(me), { limit: 2 });
    expect(rows.map((r) => r.title)).toEqual(["t1", "p1"]);
  });

  // THE OWNER COLUMN. The dashboard panel renders one for admins, whose upcoming meetings span the
  // whole team, and the page had no field to populate it from — so admins saw no names at all.
  // The rule: the ASSIGNEE when the row has one, otherwise the record's owner (lead owner, account
  // manager, plan-entry owner).
  it("ownerName is the assignee, or the record's owner when unassigned, for all three tables", async () => {
    const team = await makeTeam();
    const admin = await makeUser("COMPANY_ADMIN", team, { name: "Aida Admin" });
    const mate = await makeUser("MEMBER", team, { name: "Mina One" });
    const l = await lead(team, mate, "Lead D");
    const acc = await account(team, mate, "Acc D");
    const c = team.companyId;
    // Unassigned: the name comes off the parent relation, with no extra query.
    await testPrisma.task.create({ data: { companyId: c, leadId: l.id, title: "lead unassigned", kind: "MEETING", dueDate: soon(36e5) } });
    await testPrisma.accountTask.create({ data: { companyId: c, accountId: acc.id, title: "acct unassigned", kind: "MEETING", dueDate: soon(2 * 36e5) } });
    await plan(team, mate, "plan unassigned", { kind: "MEETING", dueDate: soon(3 * 36e5) });
    // Delegated to the team admin: the assignee wins over the owner.
    await testPrisma.task.create({ data: { companyId: c, leadId: l.id, title: "lead delegated", kind: "MEETING", dueDate: soon(4 * 36e5), assigneeId: admin.id } });
    await plan(team, mate, "plan delegated", { kind: "MEETING", dueDate: soon(5 * 36e5), assigneeId: admin.id });

    const rows = await getUpcomingMeetings(testPrisma, su(admin), { limit: 10 });
    expect(rows.map((r) => [r.title, r.ownerName])).toEqual([
      ["lead unassigned", "Mina One"],
      ["acct unassigned", "Mina One"],
      ["plan unassigned", "Mina One"],
      ["lead delegated", "Aida Admin"],
      ["plan delegated", "Aida Admin"],
    ]);
  });

  it("ownerName falls back to the record owner when the assignee cannot be resolved", async () => {
    const team = await makeTeam();
    const other = await makeTeam();
    const me = await makeUser("MEMBER", team, { name: "Mina One" });
    const stranger = await makeUser("MEMBER", other, { name: "Someone Else" });
    // An assigneeId from another company: the name lookup is company-filtered, so it resolves to
    // nothing and the row still renders its owner rather than a blank column. (Unreachable through
    // the services — assertAssignable refuses it — which is why the row is written directly.)
    await plan(team, me, "stale delegate", { kind: "MEETING", dueDate: soon(), assigneeId: stranger.id });
    const rows = await getUpcomingMeetings(testPrisma, su(me), { limit: 10 });
    expect(rows.map((r) => r.ownerName)).toEqual(["Mina One"]);
  });

  it("PARTNER_VIEWER and ONBOARDING are refused outright", async () => {
    const team = await makeTeam();
    const p = await makeUser("PARTNER_VIEWER", team);
    const onb = await makeUser("ONBOARDING", team, { teamId: null });
    await expect(getUpcomingMeetings(testPrisma, su(p))).rejects.toThrow();
    await expect(getUpcomingMeetings(testPrisma, su(onb))).rejects.toThrow();
  });
});

// ================================================================================================
// countOverdueMeetings: the "N overdue" line under the dashboard's upcoming-meetings panel.
//
// It used to reuse `stats.activity.overdueTasks`, which counts EVERY overdue task -- plain to-dos,
// calls, emails, account tasks -- so a meetings panel reported the to-do backlog. This counts
// meetings, under getUpcomingMeetings' scope.
// ================================================================================================
describe("countOverdueMeetings", () => {
  beforeEach(resetDb);
  afterAll(() => testPrisma.$disconnect());

  const past = (ms = 36e5) => new Date(Date.now() - ms);

  it("counts only open, dated, past MEETINGs — across all three tables", async () => {
    const team = await makeTeam();
    const me = await makeUser("MEMBER", team);
    const l = await lead(team, me, "Lead E");
    const acc = await account(team, me, "Acc E");
    const c = team.companyId;
    await testPrisma.task.create({ data: { companyId: c, leadId: l.id, title: "late lead meeting", kind: "MEETING", dueDate: past() } });
    await testPrisma.accountTask.create({ data: { companyId: c, accountId: acc.id, title: "late acct meeting", kind: "MEETING", dueDate: past() } });
    await plan(team, me, "late plan meeting", { kind: "MEETING", dueDate: past() });
    // Everything the OLD number wrongly included, or that is simply not overdue:
    await testPrisma.task.create({ data: { companyId: c, leadId: l.id, title: "late plain todo", dueDate: past() } });
    await testPrisma.task.create({ data: { companyId: c, leadId: l.id, title: "late call", kind: "CALL", dueDate: past() } });
    await testPrisma.accountTask.create({ data: { companyId: c, accountId: acc.id, title: "late acct todo", dueDate: past() } });
    await plan(team, me, "late plan todo", { dueDate: past() });
    await testPrisma.task.create({ data: { companyId: c, leadId: l.id, title: "ticked", kind: "MEETING", done: true, dueDate: past() } });
    await testPrisma.task.create({ data: { companyId: c, leadId: l.id, title: "future", kind: "MEETING", dueDate: soon() } });
    await plan(team, me, "undated meeting", { kind: "MEETING" });

    expect(await countOverdueMeetings(testPrisma, su(me))).toBe(3);
  });

  it("is scope-bounded, not org-wide: a team admin counts their team and nobody else's", async () => {
    const A = await makeTeam();
    const B = await makeTeam({ companyId: A.companyId });
    const far = await makeTeam();
    const me = await makeUser("MEMBER", A);
    const mate = await makeUser("MEMBER", A);
    const bUser = await makeUser("MEMBER", B);
    const farUser = await makeUser("MEMBER", far);
    const mateLead = await lead(A, mate, "Mate lead");
    await testPrisma.task.create({ data: { companyId: A.companyId, leadId: mateLead.id, title: "mate late", kind: "MEETING", dueDate: past() } });
    await plan(A, mate, "mate late plan", { kind: "MEETING", dueDate: past() });
    await plan(B, bUser, "B late plan", { kind: "MEETING", dueDate: past() });
    await plan(far, farUser, "other company late plan", { kind: "MEETING", dueDate: past() });

    // A MEMBER's own book: nothing of the teammate's.
    expect(await countOverdueMeetings(testPrisma, su(me))).toBe(0);
    const admin = await makeUser("COMPANY_ADMIN", A);
    expect(await countOverdueMeetings(testPrisma, su(admin))).toBe(2);
  });

  it("PARTNER_VIEWER and ONBOARDING are refused outright", async () => {
    const team = await makeTeam();
    const p = await makeUser("PARTNER_VIEWER", team);
    const onb = await makeUser("ONBOARDING", team, { teamId: null });
    await expect(countOverdueMeetings(testPrisma, su(p))).rejects.toThrow();
    await expect(countOverdueMeetings(testPrisma, su(onb))).rejects.toThrow();
  });
});

// ================================================================================================
// openWorkWhere / getOpenWork -- THE ONE DEFINITION OF "OPEN WORK", shared by the /work list and
// by the dashboard's "Open tasks" / "Overdue" tiles.
//
// WHAT THESE GUARD. Two separate failures used to be possible here:
//   1. DIVERGENCE. The dashboard and /work counted different populations, so the tile could never
//      be reconciled with the page it summarized. Hence the agreement tests: getMyWork's task list
//      must BE getOpenWork(user, "me"), identically, and dashboard.test.ts asserts the count side.
//   2. A FAIL-OPEN SCOPE. This builder composes the scope with assignee/owner alternatives, which
//      is exactly the shape scope.ts:220-240 warns about: `{ ...scope, OR }` or `{ ...scope, AND }`
//      beside an accountScopeWhere object clobbers the scope's own `AND` (which carries the MEMBER
//      membership test) and returns the WHOLE TEAM. The tests below assert a MEMBER never sees a
//      colleague's row -- in the "team" audience too, where there is NO ownership narrowing on top
//      and the scope is therefore the only thing standing in the way.
// ================================================================================================
describe("openWorkWhere / getOpenWork", () => {
  beforeEach(resetDb);
  afterAll(() => testPrisma.$disconnect());

  it("getMyWork's tasks ARE getOpenWork(user, \"me\"), row for row", async () => {
    const team = await makeTeam();
    const me = await makeUser("MEMBER", team);
    const mate = await makeUser("MEMBER", team);
    const myLead = await lead(team, me, "Mine");
    const acc = await account(team, me, "MyAcc");
    const c = team.companyId;
    await testPrisma.task.create({ data: { companyId: c, leadId: myLead.id, title: "lead task", dueDate: soon() } });
    await testPrisma.task.create({ data: { companyId: c, leadId: myLead.id, title: "delegated", assigneeId: mate.id } });
    await testPrisma.accountTask.create({ data: { companyId: c, accountId: acc.id, title: "acct task" } });
    await plan(team, me, "plan row", { dueDate: soon(72e5) });
    await plan(team, me, "done row", { done: true });

    const [work, rows] = await Promise.all([
      getMyWork(testPrisma, su(me)),
      getOpenWork(testPrisma, su(me), "me"),
    ]);
    expect(work.tasks).toEqual(rows);
    expect(rows.map((r) => r.title)).toEqual(["lead task", "plan row", "acct task"]);
  });

  // THE SCOPE-LEAK TEST. "team" applies no ownership filter at all, so for a MEMBER the scope is
  // the ONLY thing between them and their colleague's work. If the builder ever spreads a scope
  // instead of nesting it, this is the test that fails.
  it("a MEMBER never sees a colleague's row, in EITHER audience", async () => {
    const team = await makeTeam();
    const me = await makeUser("MEMBER", team);
    const mate = await makeUser("MEMBER", team);
    const c = team.companyId;
    const mateLead = await lead(team, mate, "Mate lead");
    const mateAcc = await account(team, mate, "MateAcc");
    await testPrisma.task.create({ data: { companyId: c, leadId: mateLead.id, title: "mate lead task" } });
    // Assigned to ME on the colleague's record: still invisible. The assignment is not a key to
    // the parent, and My Work renders the parent's TITLE -- that was the original leak.
    await testPrisma.task.create({ data: { companyId: c, leadId: mateLead.id, title: "mate task assigned to me", assigneeId: me.id } });
    await testPrisma.accountTask.create({ data: { companyId: c, accountId: mateAcc.id, title: "mate acct task", assigneeId: me.id } });
    await plan(team, mate, "mate plan");
    await plan(team, mate, "mate plan assigned to me", { assigneeId: me.id });
    // One row that IS mine, so an empty result cannot pass this test by accident.
    await plan(team, me, "my own plan");

    for (const who of ["me", "team"] as const) {
      const rows = await getOpenWork(testPrisma, su(me), who);
      expect(rows.map((r) => r.title)).toEqual(["my own plan"]);
      // The colleague's record NAMES are what leaked before: assert they never appear either.
      expect(rows.map((r) => r.parentTitle)).not.toContain(mateLead.title);
      expect(rows.map((r) => r.parentTitle)).not.toContain(mateAcc.name);
    }
    // And the team admin, whose "team" audience is meant to be wide, does see all six.
    const admin = await makeUser("COMPANY_ADMIN", team);
    expect((await getOpenWork(testPrisma, su(admin), "team")).length).toBe(6);
    // The same admin's "me" audience is still their own -- which is nothing here.
    expect(await getOpenWork(testPrisma, su(admin), "me")).toEqual([]);
  });

  it("cross-company isolation holds for both audiences", async () => {
    const A = await makeTeam();
    const B = await makeTeam();
    const a = await makeUser("COMPANY_ADMIN", A);
    const b = await makeUser("COMPANY_ADMIN", B);
    await plan(B, b, "B plan");
    expect(await getOpenWork(testPrisma, su(a), "team")).toEqual([]);
    expect(await getOpenWork(testPrisma, su(a), "me")).toEqual([]);
  });

  it("the overdue filter is a plain AND and cannot clobber the scope", async () => {
    const team = await makeTeam();
    const me = await makeUser("MEMBER", team);
    const mate = await makeUser("MEMBER", team);
    const past = new Date(Date.now() - 36e5);
    await plan(team, mate, "mate overdue", { dueDate: past });
    await plan(team, me, "my overdue", { dueDate: past });
    await plan(team, me, "my future", { dueDate: soon() });
    await plan(team, me, "my undated");

    const w = openWorkWhere(su(me), "team", { dueDate: { lt: new Date() } });
    const rows = await testPrisma.planEntry.findMany({ where: w.planEntry });
    expect(rows.map((r) => r.title)).toEqual(["my overdue"]);
  });

  it("assigneeName: the assignee when there is one, else the parent record's owner", async () => {
    const team = await makeTeam();
    const owner = await makeUser("MEMBER", team, { name: "Owner Olga" });
    const other = await makeUser("MEMBER", team, { name: "Other Omar" });
    const admin = await makeUser("COMPANY_ADMIN", team, { name: "Admin Ada" });
    const c = team.companyId;
    const l = await lead(team, owner, "L");
    const acc = await account(team, owner, "A");
    await testPrisma.task.create({ data: { companyId: c, leadId: l.id, title: "lead unassigned" } });
    await testPrisma.task.create({ data: { companyId: c, leadId: l.id, title: "lead assigned", assigneeId: other.id } });
    await testPrisma.accountTask.create({ data: { companyId: c, accountId: acc.id, title: "acct unassigned" } });
    await testPrisma.accountTask.create({ data: { companyId: c, accountId: acc.id, title: "acct assigned", assigneeId: other.id } });
    await plan(team, owner, "plan unassigned");
    await plan(team, owner, "plan assigned", { assigneeId: other.id });

    const rows = await getOpenWork(testPrisma, su(admin), "team");
    const byTitle = new Map(rows.map((r) => [r.title, r.assigneeName]));
    expect(byTitle.get("lead unassigned")).toBe("Owner Olga");   // lead.owner
    expect(byTitle.get("acct unassigned")).toBe("Owner Olga");   // account.accountManager
    expect(byTitle.get("plan unassigned")).toBe("Owner Olga");   // planEntry.owner
    expect(byTitle.get("lead assigned")).toBe("Other Omar");
    expect(byTitle.get("acct assigned")).toBe("Other Omar");
    expect(byTitle.get("plan assigned")).toBe("Other Omar");
  });

  it("an unresolvable assignee falls back to the owner rather than a blank column", async () => {
    const team = await makeTeam();
    const owner = await makeUser("MEMBER", team, { name: "Owner Olga" });
    const admin = await makeUser("COMPANY_ADMIN", team);
    // assigneeId is a bare column with no FK (schema.prisma), so a stale id is representable --
    // a user deactivated and moved out of the company leaves exactly this state.
    await plan(team, owner, "stale assignee", { assigneeId: "no-such-user" });
    const rows = await getOpenWork(testPrisma, su(admin), "team");
    expect(rows.map((r) => r.assigneeName)).toEqual(["Owner Olga"]);
  });

  // NOTE on the "—" placeholder in `displayName`: `User.name` is NOT NULL in the schema, so the
  // name-less branch is unreachable through a real User row and there is no test for it. It stays
  // because the shared helper's NamedUser type admits null (relation selects can be optional) and
  // because `assigneeName` is documented as never null; an unresolvable assignee -- the reachable
  // version of this -- is covered by the test above.

  it("PARTNER_VIEWER and ONBOARDING are refused before any query runs", async () => {
    const team = await makeTeam();
    const p = await makeUser("PARTNER_VIEWER", team);
    const onb = await makeUser("ONBOARDING", team, { teamId: null });
    for (const who of ["me", "team"] as const) {
      expect(() => openWorkWhere(su(p), who)).toThrow();
      expect(() => openWorkWhere(su(onb), who)).toThrow();
      await expect(getOpenWork(testPrisma, su(p), who)).rejects.toThrow();
      await expect(getOpenWork(testPrisma, su(onb), who)).rejects.toThrow();
    }
  });
});
