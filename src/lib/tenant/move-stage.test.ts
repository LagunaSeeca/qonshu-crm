import { describe, it, expect, beforeEach, afterAll } from "vitest";
import { NotFoundError } from "@/lib/auth/guards";
import { testPrisma, resetDb } from "@/test/db";
import { buildingKey, makeTeamWithUsers, makeUser, su, uniq } from "@/test/fixtures";
import { listStages, seedTeamStages } from "./stages";
import { createLead, moveLeadStage, updateLead, getLeadForView, ContactRequiredError, MeetingRequiredError } from "./leads";
import { startTrialFromLead } from "./lead-conversion";
// Asserted against the template's own length, never a literal: the checklist grew from 6 steps to
// 10 when the five per-category data-entry steps replaced one combined step, and a hardcoded count
// here fails for a reason that has nothing to do with what this test is about (seeding once).
import { ONBOARDING_TEMPLATE } from "./onboarding-template";

async function fixture(companyId?: string) {
  const t = await makeTeamWithUsers(companyId ? { companyId } : {});
  await seedTeamStages(testPrisma, t.companyId, t.team.id);
  const stages = await listStages(testPrisma, { companyId: t.companyId, teamId: t.team.id });
  return {
    ...t, stages,
    open: stages[0],
    won: stages.find((s) => s.type === "WON")!,
    lost: stages.find((s) => s.type === "LOST")!,
  };
}

// A MOVE INTO AN OPEN STAGE MUST NAME WHAT HAPPENS NEXT. Every existing move-to-OPEN test below
// therefore grows this argument — not because the assertions were weakened, but because the call
// is genuinely incomplete without it now: a deal that advanced a column with nothing on the
// calendar is the one way a pipeline goes stale.
const NEXT = {
  kind: "CALL" as const,
  title: "Follow up",
  startAt: new Date(Date.UTC(2031, 0, 6, 10, 0)),
  dueAt: new Date(Date.UTC(2031, 0, 6, 11, 0)),
};

describe("moveLeadStage", () => {
  beforeEach(resetDb);
  afterAll(() => testPrisma.$disconnect());

  it("writes a STAGE_CHANGE activity and sets lostReason on LOST", async () => {
    const t = await fixture();
    const lead = await createLead(testPrisma, t.suMember, {
      title: "D", contactName: "C", phone: "+994500000000", stageId: t.open.id, companyName: uniq("Building "),
    });

    const moved = await moveLeadStage(testPrisma, t.suMember, lead.id, t.lost.id, "budget");

    expect(moved.lead.stageId).toBe(t.lost.id);
    expect(moved.lead.lostReason).toBe("budget");
    // A Lost move never converts, so the flag is false — it is not a failure signal here, and
    // there is no reason to report either.
    expect(moved.autoConverted).toBe(false);
    expect(moved.reason).toBeUndefined();
    const acts = await testPrisma.activity.findMany({ where: { leadId: lead.id, kind: "STAGE_CHANGE" } });
    expect(acts.length).toBe(1);
    expect(acts[0].body).toBe(`Moved from ${t.open.name} to ${t.lost.name}`);
  });

  it("rejects a target stage from another team", async () => {
    const a = await fixture();
    const b = await fixture(a.companyId);
    const lead = await createLead(testPrisma, a.suMember, {
      title: "D", contactName: "C", phone: "+994500000000", stageId: a.open.id, companyName: uniq("Building "),
    });
    // Stages belong to a team now, so a sibling team's stage id is not somewhere this lead can
    // go, even inside the same company.
    await expect(moveLeadStage(testPrisma, a.suMember, lead.id, b.won.id)).rejects.toThrow(NotFoundError);
  });

  describe("wonAt", () => {
    it("is stamped on entering WON and nulled on leaving it", async () => {
      const t = await fixture();
      const lead = await createLead(testPrisma, t.suMember, {
        title: "D", contactName: "C", phone: "+994500000000", stageId: t.open.id, companyName: uniq("Building "),
      });
      expect(lead.wonAt).toBeNull();

      const won = await moveLeadStage(testPrisma, t.suMember, lead.id, t.won.id);
      expect(won.lead.wonAt).toBeInstanceOf(Date);

      // Replaces the old updatedAt-based "won in period" metric, which re-counted an old win
      // into the current period every time anyone edited the lead.
      // Back into OPEN, so the next step is required again — the deal is live once more.
      const back = await moveLeadStage(testPrisma, t.suMember, lead.id, t.open.id, undefined, NEXT);
      expect(back.lead.wonAt).toBeNull();
    });

    it("keeps the original timestamp across a WON -> WON move", async () => {
      const t = await fixture();
      const secondWon = await testPrisma.stage.create({
        data: { companyId: t.companyId, teamId: t.team.id, name: "Won (Upsell)", type: "WON", order: 98 },
      });
      const lead = await createLead(testPrisma, t.suMember, {
        title: "D", contactName: "C", phone: "+994500000000", stageId: t.open.id, companyName: uniq("Building "),
      });

      const first = await moveLeadStage(testPrisma, t.suMember, lead.id, t.won.id);
      const again = await moveLeadStage(testPrisma, t.suMember, lead.id, secondWon.id);

      // A team with two won columns must not re-date the win just by sliding between them.
      expect(again.lead.wonAt).toEqual(first.lead.wonAt);
    });
  });

  describe("auto-convert on Won", () => {
    it("reports autoConverted on a clean Won move", async () => {
      const t = await fixture();
      const lead = await createLead(testPrisma, t.suMember, {
        title: "D", contactName: "C", phone: "+994500000000", stageId: t.open.id, companyName: "Clean Tower",
      });
      const moved = await moveLeadStage(testPrisma, t.suMember, lead.id, t.won.id);
      expect(moved.autoConverted).toBe(true);
      expect(moved.reason).toBeUndefined();
      expect(await testPrisma.account.count({ where: { sourceLeadId: lead.id } })).toBe(1);
    });

    it("reports reason 'building_claimed' when an account already holds the building", async () => {
      const t = await fixture();
      const lead = await createLead(testPrisma, t.suMember, {
        title: "D", contactName: "C", phone: "+994500000000", stageId: t.open.id, companyName: "Shared Tower",
      });
      // Raw, because createAccount would itself be blocked by this lead's claim. A lead and an
      // account living in two tables with two separate unique indexes is exactly the state the
      // advisory lock exists to arbitrate.
      await testPrisma.account.create({
        data: {
          companyId: t.companyId, teamId: t.team.id, name: "Shared Tower",
          buildingKey: buildingKey("Shared Tower"), accountManagerId: t.admin.id,
        },
      });

      const moved = await moveLeadStage(testPrisma, t.suMember, lead.id, t.won.id);

      // The stage move stands on its own — that is the user's action.
      expect(moved.lead.stageId).toBe(t.won.id);
      expect(moved.lead.wonAt).toBeInstanceOf(Date);
      // ...but the client is told WHY no account appeared, so it can name the holder instead of
      // reporting an unqualified success or an unexplained failure.
      expect(moved.autoConverted).toBe(false);
      expect(moved.reason).toBe("building_claimed");
      expect(await testPrisma.account.count({ where: { sourceLeadId: lead.id } })).toBe(0);
    });
  });
});

// The stage move's own view of a trial: a building already on DEMO is ACTIVATED by the Won move
// rather than converted a second time. moveLeadStage reaches this through convertLeadToAccount —
// the same function the manual Convert button calls — so there is one promotion path, not two.
describe("moveLeadStage: a building already on trial", () => {
  beforeEach(resetDb);
  afterAll(() => testPrisma.$disconnect());

  it("activates the DEMO account instead of creating a second one, and seeds the checklist once", async () => {
    const t = await fixture();
    const lead = await createLead(testPrisma, t.suMember, {
      title: "D", contactName: "C", phone: "+994500000000", stageId: t.open.id, companyName: uniq("Trial Tower "),
    });
    const { account } = await startTrialFromLead(testPrisma, t.suMember, lead.id, {
      trialEndsAt: new Date(Date.UTC(2030, 0, 1)),
    });
    expect(account.status).toBe("DEMO");
    // Nothing to onboard until a contract exists.
    expect(await testPrisma.onboardingStep.count({ where: { accountId: account.id } })).toBe(0);

    const moved = await moveLeadStage(testPrisma, t.suMember, lead.id, t.won.id);

    expect(moved.autoConverted).toBe(true);
    expect(moved.reason).toBeUndefined();
    expect(await testPrisma.account.count({ where: { sourceLeadId: lead.id } })).toBe(1);
    const promoted = await testPrisma.account.findUniqueOrThrow({ where: { id: account.id } });
    expect(promoted.status).toBe("ACTIVE");
    expect(await testPrisma.onboardingStep.count({ where: { accountId: account.id } })).toBe(ONBOARDING_TEMPLATE.length);
  });

  it("leaves the DEMO account alone on a LOST move", async () => {
    const t = await fixture();
    const lead = await createLead(testPrisma, t.suMember, {
      title: "D", contactName: "C", phone: "+994500000000", stageId: t.open.id, companyName: uniq("Trial Tower "),
    });
    const { account } = await startTrialFromLead(testPrisma, t.suMember, lead.id, {
      trialEndsAt: new Date(Date.UTC(2030, 0, 1)),
    });

    const moved = await moveLeadStage(testPrisma, t.suMember, lead.id, t.lost.id, "budget");

    // A lost trial is written off by hand (CHURNED), never automatically: the building may still
    // be using the app while the commercial conversation continues.
    expect(moved.autoConverted).toBe(false);
    expect((await testPrisma.account.findUniqueOrThrow({ where: { id: account.id } })).status).toBe("DEMO");
    expect(await testPrisma.onboardingStep.count({ where: { accountId: account.id } })).toBe(0);
  });
});

// THE REQUIRED NEXT ACTIVITY. The rule the planner feature adds to the board: a lead that stays in
// play must leave the move with something on the calendar, and a closed one must not be asked for
// anything. Enforced in the service rather than the route, because it depends on the TARGET
// STAGE'S TYPE — a fact only a database read knows.
describe("moveLeadStage: the next activity", () => {
  beforeEach(resetDb);
  afterAll(() => testPrisma.$disconnect());

  async function openLead(t: Awaited<ReturnType<typeof fixture>>) {
    return createLead(testPrisma, t.suMember, {
      title: "D", contactName: "C", phone: "+994500000000", stageId: t.open.id, companyName: uniq("Building "),
    });
  }

  it("is OPTIONAL for an OPEN target: the move lands with no follow-up task", async () => {
    const t = await fixture();
    const lead = await openLead(t);
    const second = await testPrisma.stage.create({
      data: { companyId: t.companyId, teamId: t.team.id, name: "Qualified", type: "OPEN", order: 2 },
    });

    const moved = await moveLeadStage(testPrisma, t.suMember, lead.id, second.id);

    expect(moved.lead.stageId).toBe(second.id);
    expect(await testPrisma.activity.count({ where: { leadId: lead.id, kind: "STAGE_CHANGE" } })).toBe(1);
    expect(await testPrisma.task.count({ where: { leadId: lead.id } })).toBe(0);
  });

  it("STILL refuses a requiresContact stage for a lead with no contact (gate untouched)", async () => {
    const t = await fixture();
    // The default first stage now requires contact too; relax it so a contact-less lead can exist.
    await testPrisma.stage.update({ where: { id: t.open.id }, data: { requiresContact: false } });
    const lead = await createLead(testPrisma, t.suMember, {
      title: "D", stageId: t.open.id, companyName: uniq("Building "),
    });
    const second = await testPrisma.stage.create({
      data: {
        companyId: t.companyId, teamId: t.team.id, name: "Qualified", type: "OPEN", order: 2,
        requiresContact: true,
      },
    });

    // No next activity either, and the answer is still the contact refusal, before any write.
    await expect(moveLeadStage(testPrisma, t.suMember, lead.id, second.id))
      .rejects.toThrow(ContactRequiredError);
    expect((await testPrisma.lead.findUniqueOrThrow({ where: { id: lead.id } })).stageId).toBe(t.open.id);
    expect(await testPrisma.activity.count({ where: { leadId: lead.id, kind: "STAGE_CHANGE" } })).toBe(0);
  });

  it("writes an optional note as a NOTE activity with the move; whitespace-only is no note", async () => {
    const t = await fixture();
    const lead = await openLead(t);
    const other = await openLead(t);
    const second = await testPrisma.stage.create({
      data: { companyId: t.companyId, teamId: t.team.id, name: "Qualified", type: "OPEN", order: 2 },
    });

    await moveLeadStage(testPrisma, t.suMember, lead.id, second.id, undefined, undefined, { note: "  spoke to manager  " });
    await moveLeadStage(testPrisma, t.suMember, other.id, second.id, undefined, undefined, { note: "   " });

    const note = await testPrisma.activity.findFirstOrThrow({ where: { leadId: lead.id, kind: "NOTE" } });
    expect(note.body).toBe("spoke to manager");
    expect(note.authorId).toBe(t.suMember.id);
    expect(await testPrisma.activity.count({ where: { leadId: other.id, kind: "NOTE" } })).toBe(0);
  });

  it("Won details: written onto a NEW account; null (not sure) stays distinct from false", async () => {
    const t = await fixture();
    const lead = await openLead(t);
    await moveLeadStage(testPrisma, t.suMember, lead.id, t.won.id, undefined, undefined, {
      wonDetails: { takesOnlinePayments: null, collectionMode: "SELF" },
    });
    const acc = await testPrisma.account.findUniqueOrThrow({ where: { sourceLeadId: lead.id } });
    expect(acc.takesOnlinePayments).toBeNull();
    expect(acc.collectionMode).toBe("SELF");

    const lead2 = await openLead(t);
    await moveLeadStage(testPrisma, t.suMember, lead2.id, t.won.id, undefined, undefined, {
      wonDetails: { takesOnlinePayments: false, collectionMode: "QONSHU" },
    });
    const acc2 = await testPrisma.account.findUniqueOrThrow({ where: { sourceLeadId: lead2.id } });
    expect(acc2.takesOnlinePayments).toBe(false);
    expect(acc2.collectionMode).toBe("QONSHU");
  });

  // ==============================================================================================
  // WON DETAILS ON A BUILDING THAT ALREADY EXISTS — the FIRST-ANSWER rule.
  //
  // What this block used to assert was the VULNERABILITY, pinned as intended behaviour: an
  // unconditional `account.update` behind `edit_accounts` (which includes MEMBER) with NO account
  // scope check at all, so the actor here — `t.suMember`, a MEMBER — could set AND later change
  // `collectionMode`, the column that decides whether Qonshu owes a building money, on any
  // building whose lead they owned, in or out of their scope. The dedicated route refuses that
  // exact write to anyone but a SUPER_ADMIN (api/accounts/[id]/collection-mode/route.ts).
  //
  // The rule now: the account resolves through getWritableAccount (so accountScopeWhere applies),
  // only fields still at their SCHEMA DEFAULT are written, and changing a non-default
  // `collectionMode` needs `write_settlements`. See applyWonDetailsToExisting.
  // ==============================================================================================
  async function trialFor(t: Awaited<ReturnType<typeof fixture>>) {
    const lead = await openLead(t);
    const { account } = await startTrialFromLead(testPrisma, t.suMember, lead.id, {
      trialEndsAt: new Date(Date.UTC(2030, 0, 1)),
    });
    return { lead, account };
  }

  it("Won details: the FIRST answer is written onto an EXISTING trial account, which still activates", async () => {
    const t = await fixture();
    const { lead, account } = await trialFor(t);
    // Both columns are at their schema default on a fresh trial: takesOnlinePayments null
    // ("not asked"), collectionMode QONSHU.
    expect(account.takesOnlinePayments).toBeNull();
    expect(account.collectionMode).toBe("QONSHU");

    const moved = await moveLeadStage(testPrisma, t.suMember, lead.id, t.won.id, undefined, undefined, {
      wonDetails: { takesOnlinePayments: true, collectionMode: "SELF" },
    });

    // The conversion still runs: the member owns the lead AND manages the building (the account
    // manager comes from the lead's owner), so getWritableAccount resolves it.
    expect(moved.autoConverted).toBe(true);
    const after = await testPrisma.account.findUniqueOrThrow({ where: { id: account.id } });
    expect(after.status).toBe("ACTIVE");
    expect(after.takesOnlinePayments).toBe(true);
    expect(after.collectionMode).toBe("SELF");
  });

  it("Won details: a MEMBER is refused on a building OUTSIDE their account scope", async () => {
    const t = await fixture();
    const { lead, account } = await trialFor(t);
    // The member keeps the LEAD but loses the BUILDING: it is handed to the team admin and the
    // member holds no AccountAssignment row. Before this fix the only authorization on this write
    // was getLeadInScope, so the member wrote collectionMode anyway — the one account write in the
    // codebase that skipped the membership test.
    await testPrisma.account.update({ where: { id: account.id }, data: { accountManagerId: t.admin.id } });

    const moved = await moveLeadStage(testPrisma, t.suMember, lead.id, t.won.id, undefined, undefined, {
      wonDetails: { takesOnlinePayments: true, collectionMode: "SELF" },
    });

    // The MOVE itself stands (it is the user's action and commits first); the conversion is the
    // part that is refused, and moveLeadStage reports that rather than throwing — leads.ts:798.
    expect(moved.lead.stageId).toBe(t.won.id);
    expect(moved.autoConverted).toBe(false);
    expect(moved.reason).toBe("error");
    const after = await testPrisma.account.findUniqueOrThrow({ where: { id: account.id } });
    expect(after.takesOnlinePayments).toBeNull();
    expect(after.collectionMode).toBe("QONSHU");
  });

  it("Won details: a non-default collectionMode is NOT overwritten without write_settlements", async () => {
    const t = await fixture();
    const { lead, account } = await trialFor(t);
    // Somebody with the capability has already decided this building collects its own money.
    await testPrisma.account.update({ where: { id: account.id }, data: { collectionMode: "SELF" } });

    const moved = await moveLeadStage(testPrisma, t.suMember, lead.id, t.won.id, undefined, undefined, {
      wonDetails: { takesOnlinePayments: true, collectionMode: "QONSHU" },
    });

    // The refused field is DROPPED, not thrown: throwing would abandon the DEMO -> ACTIVE
    // promotion and the checklist seed as collateral damage. Everything the member IS entitled to
    // answer still lands.
    expect(moved.autoConverted).toBe(true);
    const after = await testPrisma.account.findUniqueOrThrow({ where: { id: account.id } });
    expect(after.status).toBe("ACTIVE");
    expect(after.collectionMode).toBe("SELF");   // untouched
    expect(after.takesOnlinePayments).toBe(true); // still at its default, so still writable
  });

  it("Won details: a SUPER_ADMIN (write_settlements) MAY move an established building off SELF", async () => {
    const t = await fixture();
    const { lead, account } = await trialFor(t);
    await testPrisma.account.update({ where: { id: account.id }, data: { collectionMode: "SELF" } });
    // A SUPER_ADMIN row carries companyId null; the session it acts under names the company it is
    // working inside, which is what leadScopeWhere's SUPER_ADMIN branch requires.
    const superUser = su(await makeUser("SUPER_ADMIN"));
    const sa = { ...superUser, companyId: t.companyId };

    await moveLeadStage(testPrisma, sa, lead.id, t.won.id, undefined, undefined, {
      wonDetails: { takesOnlinePayments: null, collectionMode: "QONSHU" },
    });

    const after = await testPrisma.account.findUniqueOrThrow({ where: { id: account.id } });
    expect(after.collectionMode).toBe("QONSHU");
  });

  it("Won details: a CONFIRMED takesOnlinePayments is never reset to null by a re-move through Won", async () => {
    const t = await fixture();
    const { lead, account } = await trialFor(t);
    // `false` is a real answer ("this building takes no card payments"), distinct from null
    // ("nobody has asked yet") — and it must survive the dialog's "Not sure".
    await testPrisma.account.update({ where: { id: account.id }, data: { takesOnlinePayments: false } });

    await moveLeadStage(testPrisma, t.suMember, lead.id, t.won.id, undefined, undefined, {
      wonDetails: { takesOnlinePayments: null, collectionMode: "QONSHU" },
    });
    // And again, the way a real re-move through Won happens: out of Won, then back in.
    await moveLeadStage(testPrisma, t.suMember, lead.id, t.open.id, undefined, NEXT);
    await moveLeadStage(testPrisma, t.suMember, lead.id, t.won.id, undefined, undefined, {
      wonDetails: { takesOnlinePayments: null, collectionMode: "QONSHU" },
    });

    const after = await testPrisma.account.findUniqueOrThrow({ where: { id: account.id } });
    expect(after.takesOnlinePayments).toBe(false);
  });

  it("writes the task ATOMICALLY with the move and its activity", async () => {
    const t = await fixture();
    const lead = await openLead(t);
    const second = await testPrisma.stage.create({
      data: { companyId: t.companyId, teamId: t.team.id, name: "Qualified", type: "OPEN", order: 2 },
    });

    const moved = await moveLeadStage(testPrisma, t.suMember, lead.id, second.id, undefined, NEXT);

    expect(moved.lead.stageId).toBe(second.id);
    // All three rows, from one $transaction array: the move, its history entry, and the follow-up
    // the move was conditional on. There is no ordering in which the lead advances and the
    // activity is missing.
    expect(await testPrisma.activity.count({ where: { leadId: lead.id, kind: "STAGE_CHANGE" } })).toBe(1);
    const task = await testPrisma.task.findFirstOrThrow({ where: { leadId: lead.id } });
    expect(task.kind).toBe("CALL");
    expect(task.title).toBe("Follow up");
    expect(task.startAt).toEqual(NEXT.startAt);
    expect(task.dueDate).toEqual(NEXT.dueAt);
    expect(task.done).toBe(false);
    // UNASSIGNED ON PURPOSE: an unassigned task on a lead surfaces for that lead's OWNER through
    // work.ts's "unassigned on a lead I own" branch, which is exactly who owes the next step.
    expect(task.assigneeId).toBeNull();
    expect(task.companyId).toBe(lead.companyId);
  });

  it("is SKIPPED for WON and for LOST", async () => {
    const t = await fixture();
    const wonLead = await openLead(t);
    const lostLead = await openLead(t);

    // No argument, and no refusal: a closed deal has no next step by definition, and demanding one
    // would make the Won button impossible to press.
    const won = await moveLeadStage(testPrisma, t.suMember, wonLead.id, t.won.id);
    const lost = await moveLeadStage(testPrisma, t.suMember, lostLead.id, t.lost.id, "budget");

    expect(won.lead.stageId).toBe(t.won.id);
    expect(lost.lead.stageId).toBe(t.lost.id);
    expect(await testPrisma.task.count({ where: { leadId: wonLead.id } })).toBe(0);
    expect(await testPrisma.task.count({ where: { leadId: lostLead.id } })).toBe(0);
  });

  it("IGNORES a next activity passed with a WON or LOST target", async () => {
    const t = await fixture();
    const lead = await openLead(t);

    // A client that posts the field anyway (the form keeps its state when the user switches
    // column) must not plant a follow-up on a deal that is over.
    await moveLeadStage(testPrisma, t.suMember, lead.id, t.lost.id, "budget", NEXT);

    expect(await testPrisma.task.count({ where: { leadId: lead.id } })).toBe(0);
  });

  it("keeps the gate on the lead's own scope, ahead of the activity rule", async () => {
    const a = await fixture();
    const b = await fixture(a.companyId);
    const lead = await createLead(testPrisma, a.suMember, {
      title: "D", contactName: "C", phone: "+994500000000", stageId: a.open.id, companyName: uniq("Building "),
    });

    // Another team's admin naming a real lead id gets the unchanged 404 — the missing activity
    // never becomes a 400 that confirms the lead exists.
    await expect(moveLeadStage(testPrisma, b.suAdmin, lead.id, b.open.id))
      .rejects.toThrow(NotFoundError);
  });
});

describe("meeting rule + lead details", () => {
  beforeEach(resetDb);
  afterAll(() => testPrisma.$disconnect());

  async function setup() {
    const t = await fixture();
    const meeting = await testPrisma.stage.create({
      data: {
        companyId: t.companyId, teamId: t.team.id, name: "Meeting Done", type: "OPEN", order: 2,
        requiresContact: true, requiresMeeting: true,
      },
    });
    const lead = await createLead(testPrisma, t.suMember, {
      title: "D", contactName: "C", phone: "+994500000000", stageId: t.open.id, companyName: uniq("Building "),
    });
    return { t, meeting, lead };
  }

  it("refuses entering a requiresMeeting stage without meetingAt + note, before any write", async () => {
    const { t, meeting, lead } = await setup();
    const err = await moveLeadStage(testPrisma, t.suMember, lead.id, meeting.id).catch((e) => e);
    expect(err).toBeInstanceOf(MeetingRequiredError);
    expect(err.fields).toEqual(["meetingAt", "meetingNote"]);
    expect((await testPrisma.lead.findUniqueOrThrow({ where: { id: lead.id } })).stageId).toBe(t.open.id);
    // note alone is not enough
    await expect(moveLeadStage(testPrisma, t.suMember, lead.id, meeting.id, undefined, undefined,
      { details: { meetingNote: "x" } })).rejects.toThrow(MeetingRequiredError);
  });

  it("accepts meeting details in the same request and logs the note as a NOTE activity", async () => {
    const { t, meeting, lead } = await setup();
    const at = new Date(Date.UTC(2031, 0, 6, 10, 0));
    const moved = await moveLeadStage(testPrisma, t.suMember, lead.id, meeting.id, undefined, undefined,
      { details: { meetingAt: at, meetingNote: "  met the manager  " } });
    expect(moved.lead.stageId).toBe(meeting.id);
    expect(moved.lead.meetingAt).toEqual(at);
    expect(moved.lead.meetingNote).toBe("met the manager");
    const note = await testPrisma.activity.findFirstOrThrow({ where: { leadId: lead.id, kind: "NOTE" } });
    expect(note.body).toBe("met the manager");
  });

  it("accepts details already on the lead (set via updateLead), one NOTE only", async () => {
    const { t, meeting, lead } = await setup();
    const at = new Date(Date.UTC(2031, 0, 6, 10, 0));
    await updateLead(testPrisma, t.suMember, lead.id, { meetingAt: at, meetingNote: "visited" });
    await updateLead(testPrisma, t.suMember, lead.id, { meetingNote: "visited" });
    await moveLeadStage(testPrisma, t.suMember, lead.id, meeting.id);
    expect(await testPrisma.activity.count({ where: { leadId: lead.id, kind: "NOTE" } })).toBe(1);
  });

  it("wantsHardware=false clears the hardware fields; true keeps them; area is stored to 2dp", async () => {
    const { t, lead } = await setup();
    await updateLead(testPrisma, t.suMember, lead.id, {
      wantsHardware: true, hwElevatorQty: 2, hwDoorQty: 3, hwParkingQty: 1, hardwareNote: "n",
      apartmentCount: 40, totalArea: 1234.567,
    });
    let row = await testPrisma.lead.findUniqueOrThrow({ where: { id: lead.id } });
    expect([row.hwElevatorQty, row.hwDoorQty, row.hwParkingQty, row.hardwareNote]).toEqual([2, 3, 1, "n"]);
    expect(Number(row.totalArea)).toBe(1234.57);
    await updateLead(testPrisma, t.suMember, lead.id, { wantsHardware: false });
    row = await testPrisma.lead.findUniqueOrThrow({ where: { id: lead.id } });
    expect(row.wantsHardware).toBe(false);
    expect([row.hwElevatorQty, row.hwDoorQty, row.hwParkingQty, row.hardwareNote]).toEqual([null, null, null, null]);
    expect(row.apartmentCount).toBe(40);
    const view = await getLeadForView(testPrisma, t.suMember, lead.id);
    expect(view?.totalArea).toBe(1234.57);
    expect(view?.stageRequiresMeeting).toBe(false);
  });
});
