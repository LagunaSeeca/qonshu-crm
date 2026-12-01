import { describe, it, expect, beforeEach, afterAll } from "vitest";
import { NotFoundError } from "@/lib/auth/guards";
import { testPrisma, resetDb } from "@/test/db";
import { buildingKey, makeTeamWithUsers, uniq } from "@/test/fixtures";
import { listStages, seedTeamStages } from "./stages";
import { createLead, moveLeadStage, NextActivityRequiredError } from "./leads";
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
      title: "D", contactName: "C", stageId: t.open.id, companyName: uniq("Building "),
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
      title: "D", contactName: "C", stageId: a.open.id, companyName: uniq("Building "),
    });
    // Stages belong to a team now, so a sibling team's stage id is not somewhere this lead can
    // go, even inside the same company.
    await expect(moveLeadStage(testPrisma, a.suMember, lead.id, b.won.id)).rejects.toThrow(NotFoundError);
  });

  describe("wonAt", () => {
    it("is stamped on entering WON and nulled on leaving it", async () => {
      const t = await fixture();
      const lead = await createLead(testPrisma, t.suMember, {
        title: "D", contactName: "C", stageId: t.open.id, companyName: uniq("Building "),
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
        title: "D", contactName: "C", stageId: t.open.id, companyName: uniq("Building "),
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
        title: "D", contactName: "C", stageId: t.open.id, companyName: "Clean Tower",
      });
      const moved = await moveLeadStage(testPrisma, t.suMember, lead.id, t.won.id);
      expect(moved.autoConverted).toBe(true);
      expect(moved.reason).toBeUndefined();
      expect(await testPrisma.account.count({ where: { sourceLeadId: lead.id } })).toBe(1);
    });

    it("reports reason 'building_claimed' when an account already holds the building", async () => {
      const t = await fixture();
      const lead = await createLead(testPrisma, t.suMember, {
        title: "D", contactName: "C", stageId: t.open.id, companyName: "Shared Tower",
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
      title: "D", contactName: "C", stageId: t.open.id, companyName: uniq("Trial Tower "),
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
      title: "D", contactName: "C", stageId: t.open.id, companyName: uniq("Trial Tower "),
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
      title: "D", contactName: "C", stageId: t.open.id, companyName: uniq("Building "),
    });
  }

  it("is REQUIRED for an OPEN target, and refused BEFORE any write", async () => {
    const t = await fixture();
    const lead = await openLead(t);
    const second = await testPrisma.stage.create({
      data: { companyId: t.companyId, teamId: t.team.id, name: "Qualified", type: "OPEN", order: 2 },
    });

    await expect(moveLeadStage(testPrisma, t.suMember, lead.id, second.id))
      .rejects.toThrow(NextActivityRequiredError);

    // NOTHING MOVED. The throw is above the transaction, so there is no half-done state: no stage
    // change, no STAGE_CHANGE activity, no task.
    expect((await testPrisma.lead.findUniqueOrThrow({ where: { id: lead.id } })).stageId).toBe(t.open.id);
    expect(await testPrisma.activity.count({ where: { leadId: lead.id, kind: "STAGE_CHANGE" } })).toBe(0);
    expect(await testPrisma.task.count({ where: { leadId: lead.id } })).toBe(0);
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
      title: "D", contactName: "C", stageId: a.open.id, companyName: uniq("Building "),
    });

    // Another team's admin naming a real lead id gets the unchanged 404 — the missing activity
    // never becomes a 400 that confirms the lead exists.
    await expect(moveLeadStage(testPrisma, b.suAdmin, lead.id, b.open.id))
      .rejects.toThrow(NotFoundError);
  });
});
