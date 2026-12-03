import { describe, it, expect, beforeEach, afterAll } from "vitest";
import type { OkrObjective, Team, User } from "@prisma/client";
import { testPrisma, resetDb } from "@/test/db";
import { makeCompany, makeTeam, makeUser, su, uniq, buildingKey } from "@/test/fixtures";
import { ForbiddenError, NotFoundError, type SessionUser } from "@/lib/auth/guards";
import { monthsIn, quarterBounds, type FiscalQuarter } from "@/lib/fiscal-quarter";
import { bakuToday } from "@/lib/baku-time";
import type { PartnerTotals } from "@/lib/okr/company-partner-totals";
import {
  QuarterClosedError, boardHasMoney, closeQuarter, createKeyResult, createObjective,
  deleteKeyResult, deleteObjective, getOkrBoard, listMetrics, setManualActual, updateKeyResult,
  updateObjective, type OkrBoardKeyResultNoMoney,
} from "./okrs";

// ---------------------------------------------------------------------------------------------
// THIS FILE IS AN AUTHORIZATION TEST SUITE FIRST AND A CRUD SUITE SECOND.
//
// Two properties are load-bearing and both are asserted AT RUNTIME, not only in the types:
//
//   1. A caller without `view_money_analytics` gets NO money key result and NO `money` KEY. The
//      types enforce the second half with Omit<>, but a type cannot stop a `{ ...kr }` spread from
//      putting the key back, and the DTO is serialised to a client bundle where only the runtime
//      shape survives. So the assertions are `"money" in row === false`, on the real object.
//
//   2. A hidden money row must not be back-solvable from the objective score. The score a MEMBER
//      receives is recomputed over the visible rows; the test asserts it equals the VISIBLE-only
//      weighted mean and specifically NOT the admin's full-weight score (with weights chosen so
//      the two are different numbers — equal ones would pass either way).
// ---------------------------------------------------------------------------------------------

// A quarter in the past with a fixed `now` inside it, so nothing here depends on the wall clock.
const FQ: FiscalQuarter = { fy: 2025, q: 1 };
// Baku 15 Oct 2025 — the middle month of FY2025 Q1 (Sep–Nov).
const NOW = new Date("2025-10-15T08:00:00.000Z");

function caught(fn: () => Promise<unknown>): Promise<unknown> {
  return fn().then(() => undefined, (e) => e);
}

type World = {
  companyId: string;
  team: Team;
  admin: User; member: User; other: User; onboarding: User; partner: User;
  S: Record<"admin" | "member" | "other" | "onboarding" | "partner" | "otherCoAdmin", SessionUser>;
  otherCompanyId: string;
  objective: OkrObjective;
  foreignObjective: OkrObjective;
};

/** A live building, optionally with a go-live stamp and a contracted monthly fee. */
async function makeAccount(
  team: Team, manager: User,
  opts: { seededAt?: Date | null; fee?: number | null; status?: "ACTIVE" | "DEMO" } = {},
) {
  const name = uniq("Tower ");
  return testPrisma.account.create({
    data: {
      companyId: team.companyId, teamId: team.id, accountManagerId: manager.id,
      name, buildingKey: buildingKey(name),
      status: opts.status ?? "ACTIVE",
      onboardingSeededAt: opts.seededAt ?? null,
      monthlyServiceFee: opts.fee ?? null,
    },
  });
}

async function world(): Promise<World> {
  const company = await makeCompany();
  const team = await makeTeam({ companyId: company.id, name: "Team A" });
  const admin = await makeUser("COMPANY_ADMIN", team);
  const member = await makeUser("MEMBER", team);
  const other = await makeUser("MEMBER", team);
  const onboarding = await makeUser("ONBOARDING", team);
  const anchor = await makeAccount(team, admin);
  const partner = await makeUser("PARTNER_VIEWER", team, { accountId: anchor.id });

  // A SECOND COMPANY, with its own admin and its own objective. Every cross-company assertion
  // below drives a real foreign row rather than a made-up cuid, because a 404 for a nonexistent id
  // proves nothing about a 404 for one that exists in the wrong tenant.
  const otherCompany = await makeCompany();
  const otherTeam = await makeTeam({ companyId: otherCompany.id, name: "Team Z" });
  const otherCoAdmin = await makeUser("COMPANY_ADMIN", otherTeam);
  const S = {
    admin: su(admin), member: su(member), other: su(other),
    onboarding: su(onboarding), partner: su(partner), otherCoAdmin: su(otherCoAdmin),
  };
  const objective = await createObjective(testPrisma, S.admin, {
    fiscalYear: FQ.fy, quarter: FQ.q, name: "Grow the platform",
  });
  const foreignObjective = await createObjective(testPrisma, S.otherCoAdmin, {
    fiscalYear: FQ.fy, quarter: FQ.q, name: "Somebody else's quarter",
  });
  return {
    companyId: company.id, team, admin, member, other, onboarding, partner, S,
    otherCompanyId: otherCompany.id, objective, foreignObjective,
  };
}

let w: World;
beforeEach(async () => { await resetDb(); w = await world(); });
afterAll(async () => { await resetDb(); await testPrisma.$disconnect(); });

/** The standard pair: one visible COUNT key result and one MONEY one, with unequal weights. */
async function twoKeyResults(weights = { count: 60, money: 40 }) {
  const visible = await createKeyResult(testPrisma, w.S.admin, {
    objectiveId: w.objective.id, name: "New buildings", metric: "BUILDINGS_ONBOARDED",
    target: 10, weight: weights.count,
  });
  const money = await createKeyResult(testPrisma, w.S.admin, {
    objectiveId: w.objective.id, name: "MRR", metric: "MRR", target: 1000, weight: weights.money,
    // EXPLICIT baseline 0. MRR is a LEVEL metric, so createKeyResult would otherwise seed the
    // baseline with the live value — and a baseline equal to the target makes attainment
    // unmeasurable (pacing returns null for a zero denominator), which would quietly drop the
    // money row out of the score and make the partial-score assertions pass for the wrong reason.
    baseline: 0,
  });
  return { visible, money };
}

// =============================== THE MONEY FILTER =============================================

describe("money filtering", () => {
  it("gives a MEMBER no money key result and no `money` key on the rows that survive", async () => {
    await twoKeyResults();
    const board = await getOkrBoard(testPrisma, w.S.member, FQ, { now: NOW });

    expect(board.moneyVisible).toBe(false);
    expect(boardHasMoney(board)).toBe(false);
    const rows = board.objectives[0].keyResults;
    expect(rows).toHaveLength(1);
    expect(rows[0].name).toBe("New buildings");
    // RUNTIME, not just the type: the key must be genuinely absent, never `false` or `null`.
    for (const row of rows) {
      expect("money" in row).toBe(false);
      expect(Object.keys(row)).not.toContain("money");
      expect(JSON.parse(JSON.stringify(row))).not.toHaveProperty("money");
    }
    // And the money ROW is gone entirely, not present with a nulled actual (a present row still
    // discloses the target, which is itself the figure).
    expect(rows.map((r) => r.metric)).not.toContain("MRR");
    expect(JSON.stringify(board)).not.toContain("MRR");
  });

  it("gives an admin both rows, with the money flag intact", async () => {
    await twoKeyResults();
    const board = await getOkrBoard(testPrisma, w.S.admin, FQ, { now: NOW });
    expect(boardHasMoney(board)).toBe(true);
    if (!boardHasMoney(board)) throw new Error("unreachable");
    const rows = board.objectives[0].keyResults;
    expect(rows).toHaveLength(2);
    expect(rows.map((r) => r.money)).toEqual([false, true]);
  });

  it("omits money metrics from the catalogue for a MEMBER but not for an admin", async () => {
    const forMember = listMetrics(w.S.member).map((m) => m.key);
    const forAdmin = listMetrics(w.S.admin).map((m) => m.key);
    expect(forMember).toContain("BUILDINGS_ONBOARDED");
    expect(forMember).not.toContain("MRR");
    expect(forMember.every((k) => !listMetrics(w.S.admin).find((m) => m.key === k)?.money)).toBe(true);
    expect(forAdmin).toContain("MRR");
  });

  it("recomputes the objective score over the VISIBLE rows, never the full-weight one", async () => {
    // Two live buildings went live in the quarter -> BUILDINGS_ONBOARDED actual 2 of target 10.
    const { start } = quarterBounds(FQ);
    const inQuarter = new Date(start.getTime() + 5 * 86_400_000);
    await makeAccount(w.team, w.admin, { seededAt: inQuarter, fee: 500 });
    await makeAccount(w.team, w.admin, { seededAt: inQuarter, fee: 500 });
    // MRR is a LEVEL over live accounts' contracted fee: 500 + 500 = 1000 (the anchor has none),
    // so the money row is at target while the visible row is at 0.2. Deliberately far apart.
    await twoKeyResults({ count: 60, money: 40 });

    const adminBoard = await getOkrBoard(testPrisma, w.S.admin, FQ, { now: NOW });
    const memberBoard = await getOkrBoard(testPrisma, w.S.member, FQ, { now: NOW });
    if (!boardHasMoney(adminBoard)) throw new Error("unreachable");

    const rows = adminBoard.objectives[0].keyResults;
    expect(rows[0].actual).toBe(2);
    expect(rows[1].actual).toBe(1000);
    // Admin: (60*0.2 + 40*1) / 100
    expect(adminBoard.objectives[0].score).toBeCloseTo((60 * 0.2 + 40 * 1) / 100, 10);
    // MEMBER: the visible row alone, 60*0.2/60 = 0.2. NOT the admin's 0.52 — otherwise
    //   a_hidden = (score*Σw_all − Σ w_i a_i) / Σw_hidden
    // solves for the hidden money attainment, and target × attainment is the amount.
    expect(memberBoard.objectives[0].score).toBeCloseTo(0.2, 10);
    expect(memberBoard.objectives[0].score).not.toBeCloseTo(adminBoard.objectives[0].score!, 3);
    // The board-level score follows the objective scores, so it differs the same way.
    expect(memberBoard.score).toBeCloseTo(0.2, 10);
  });

  it("reports weightsSum over ALL rows for both callers, so a member sees no phantom warning", async () => {
    await twoKeyResults({ count: 60, money: 40 }); // sums to 100
    const admin = await getOkrBoard(testPrisma, w.S.admin, FQ, { now: NOW });
    const member = await getOkrBoard(testPrisma, w.S.member, FQ, { now: NOW });
    expect(admin.objectives[0].weightsSum).toBe(100);
    expect(member.objectives[0].weightsSum).toBe(100);
    expect(member.objectives[0].weightsWarning).toBe(false);
    // The member's visible weights sum to 60; the configuration figure must not be recomputed
    // from them or the member would see a warning on a correctly configured board.
    expect(member.objectives[0].keyResults.reduce((a, r) => a + r.weight, 0)).toBe(60);
  });

  it("flags weights that do not total 100", async () => {
    await twoKeyResults({ count: 30, money: 40 });
    const board = await getOkrBoard(testPrisma, w.S.admin, FQ, { now: NOW });
    expect(board.objectives[0].weightsSum).toBe(70);
    expect(board.objectives[0].weightsWarning).toBe(true);

    // An objective with no key results at all is not "misweighted", it is unconfigured.
    const empty = await createObjective(testPrisma, w.S.admin, {
      fiscalYear: FQ.fy, quarter: FQ.q, name: "Nothing yet",
    });
    const after = await getOkrBoard(testPrisma, w.S.admin, FQ, { now: NOW });
    const row = after.objectives.find((o) => o.id === empty.id)!;
    expect(row.weightsSum).toBe(0);
    expect(row.weightsWarning).toBe(false);
  });
});

// ================================= WHO MAY READ IT ============================================

describe("capability gates", () => {
  it("refuses a PARTNER_VIEWER and an ONBOARDING user outright", async () => {
    await twoKeyResults();
    for (const who of ["partner", "onboarding"] as const) {
      expect(await caught(() => getOkrBoard(testPrisma, w.S[who], FQ, { now: NOW })))
        .toBeInstanceOf(ForbiddenError);
      // `async` so the synchronous throw becomes a rejection `caught` can see.
      expect(await caught(async () => listMetrics(w.S[who]))).toBeInstanceOf(ForbiddenError);
      // And every write, not just the read.
      expect(await caught(() => createObjective(testPrisma, w.S[who], {
        fiscalYear: FQ.fy, quarter: FQ.q, name: "mine now",
      }))).toBeInstanceOf(ForbiddenError);
      expect(await caught(() => closeQuarter(testPrisma, w.S[who], FQ))).toBeInstanceOf(ForbiddenError);
    }
    // Nothing was created by the refused calls.
    expect(await testPrisma.okrObjective.count({ where: { companyId: w.companyId } })).toBe(1);
  });

  it("lets a MEMBER read but never write, and says so on the board", async () => {
    const board = await getOkrBoard(testPrisma, w.S.member, FQ, { now: NOW });
    expect(board.canManage).toBe(false);
    const admins = await getOkrBoard(testPrisma, w.S.admin, FQ, { now: NOW });
    expect(admins.canManage).toBe(true);

    expect(await caught(() => createObjective(testPrisma, w.S.member, {
      fiscalYear: FQ.fy, quarter: FQ.q, name: "member's own",
    }))).toBeInstanceOf(ForbiddenError);
    expect(await caught(() => updateObjective(testPrisma, w.S.member, w.objective.id, { name: "x" })))
      .toBeInstanceOf(ForbiddenError);
    expect(await caught(() => deleteObjective(testPrisma, w.S.member, w.objective.id)))
      .toBeInstanceOf(ForbiddenError);
    expect((await testPrisma.okrObjective.findUnique({ where: { id: w.objective.id } }))?.name)
      .toBe("Grow the platform");
  });

  // THE GATE IS ASSERTED BEFORE THE ID IS READ, so an unauthorized caller gets 403 for a FOREIGN
  // id too — it must not be able to probe existence by comparing 403 against 404.
  it("refuses an unauthorized caller a foreign id with 403, not 404", async () => {
    expect(await caught(() => updateObjective(testPrisma, w.S.member, w.foreignObjective.id, { name: "x" })))
      .toBeInstanceOf(ForbiddenError);
    expect(await caught(() => updateObjective(testPrisma, w.S.partner, w.foreignObjective.id, { name: "x" })))
      .toBeInstanceOf(ForbiddenError);
  });
});

// ============================= COMPANY-WIDE, NOT PERSONAL =====================================

describe("a MEMBER reads COMPANY-WIDE actuals", () => {
  it("counts every team's buildings, not the member's own book", async () => {
    const { start } = quarterBounds(FQ);
    const inQuarter = new Date(start.getTime() + 3 * 86_400_000);
    // A second team, so the figures span more than the reader's own team as well as more than
    // their own book. An OKR is one company figure: "28 of my 40" is not what "sign 40" means.
    const teamB = await makeTeam({ companyId: w.companyId, name: "Team B" });
    const memberB = await makeUser("MEMBER", teamB);
    await makeAccount(w.team, w.member, { seededAt: inQuarter });  // the reader's own
    await makeAccount(w.team, w.other, { seededAt: inQuarter });   // a team-mate's
    await makeAccount(teamB, memberB, { seededAt: inQuarter });    // another team's
    // Outside the quarter, and one that never went live (null stamp): neither counts.
    await makeAccount(w.team, w.member, { seededAt: new Date(start.getTime() - 86_400_000) });
    await makeAccount(w.team, w.member); // never went live: onboardingSeededAt null

    await createKeyResult(testPrisma, w.S.admin, {
      objectiveId: w.objective.id, name: "New buildings", metric: "BUILDINGS_ONBOARDED",
      target: 10, weight: 100,
    });
    const member = await getOkrBoard(testPrisma, w.S.member, FQ, { now: NOW });
    const admin = await getOkrBoard(testPrisma, w.S.admin, FQ, { now: NOW });
    expect(member.objectives[0].keyResults[0].actual).toBe(3);
    // Byte-for-byte the same figure the admin sees: the money filter is the ONLY difference
    // between the two boards.
    expect(admin.objectives[0].keyResults[0].actual).toBe(3);
  });

  it("sees nothing of another company's objectives", async () => {
    await createKeyResult(testPrisma, w.S.otherCoAdmin, {
      objectiveId: w.foreignObjective.id, name: "Theirs", metric: "ACTIVE_BUILDINGS",
      target: 5, weight: 100,
    });
    const board = await getOkrBoard(testPrisma, w.S.member, FQ, { now: NOW });
    expect(board.objectives.map((o) => o.id)).toEqual([w.objective.id]);
  });
});

// ============================== CROSS-COMPANY IDS ARE 404 =====================================

describe("a cross-company id is NOT FOUND, never forbidden", () => {
  it("applies to every write, driving a REAL foreign row", async () => {
    const foreignKr = await createKeyResult(testPrisma, w.S.otherCoAdmin, {
      objectiveId: w.foreignObjective.id, name: "Theirs", metric: "ACTIVE_BUILDINGS",
      target: 5, weight: 100,
    });
    // Each caller below holds manage_okrs in its OWN company, so a 403 here would be the wrong
    // answer twice over: it is not a permission problem, and it would confirm the row exists.
    const cases: [string, () => Promise<unknown>][] = [
      ["updateObjective", () => updateObjective(testPrisma, w.S.admin, w.foreignObjective.id, { name: "mine" })],
      ["updateObjective(position)", () => updateObjective(testPrisma, w.S.admin, w.foreignObjective.id, { position: 0 })],
      ["deleteObjective", () => deleteObjective(testPrisma, w.S.admin, w.foreignObjective.id)],
      ["createKeyResult", () => createKeyResult(testPrisma, w.S.admin, {
        objectiveId: w.foreignObjective.id, name: "sneak", metric: "ACTIVE_BUILDINGS", target: 1,
      })],
      ["updateKeyResult", () => updateKeyResult(testPrisma, w.S.admin, foreignKr.id, { name: "mine" })],
      ["deleteKeyResult", () => deleteKeyResult(testPrisma, w.S.admin, foreignKr.id)],
      ["setManualActual", () => setManualActual(testPrisma, w.S.admin, foreignKr.id, 99)],
    ];
    for (const [label, fn] of cases) {
      const e = await caught(fn);
      expect(e, label).toBeInstanceOf(NotFoundError);
      expect(e, label).not.toBeInstanceOf(ForbiddenError);
    }
    // Refused AND unchanged: a call that throws after writing has still crossed the boundary.
    const after = await testPrisma.okrKeyResult.findUnique({ where: { id: foreignKr.id } });
    expect(after?.name).toBe("Theirs");
    expect(after?.manualActual).toBeNull();
    expect(await testPrisma.okrObjective.count({ where: { id: w.foreignObjective.id } })).toBe(1);
  });

  it("is a 404 for an id that does not exist anywhere, too", async () => {
    expect(await caught(() => updateObjective(testPrisma, w.S.admin, "nope", { name: "x" })))
      .toBeInstanceOf(NotFoundError);
    expect(await caught(() => deleteKeyResult(testPrisma, w.S.admin, "nope")))
      .toBeInstanceOf(NotFoundError);
  });
});

// ================================ THE METRIC COLUMN ===========================================

describe("metric validation", () => {
  it("rejects an unknown metric string on create and on update", async () => {
    for (const bad of ["NOT_A_METRIC", "buildings_onboarded", "", "   ", "__proto__", "toString"]) {
      const e = await caught(() => createKeyResult(testPrisma, w.S.admin, {
        objectiveId: w.objective.id, name: "bad", metric: bad, target: 1,
      }));
      expect(e, bad).toBeInstanceOf(RangeError);
    }
    const kr = await createKeyResult(testPrisma, w.S.admin, {
      objectiveId: w.objective.id, name: "ok", metric: "ACTIVE_BUILDINGS", target: 5,
    });
    expect(await caught(() => updateKeyResult(testPrisma, w.S.admin, kr.id, { metric: "NOPE" })))
      .toBeInstanceOf(RangeError);
    expect((await testPrisma.okrKeyResult.findUnique({ where: { id: kr.id } }))?.metric)
      .toBe("ACTIVE_BUILDINGS");
    expect(await testPrisma.okrKeyResult.count({ where: { name: "bad" } })).toBe(0);
  });

  it("accepts the manual sentinel in any case and STORES the canonical MANUAL", async () => {
    for (const sent of ["manual", "MANUAL", "Manual", " manual "]) {
      const kr = await createKeyResult(testPrisma, w.S.admin, {
        objectiveId: w.objective.id, name: `by hand ${sent}`, metric: sent,
        target: 50, unit: "PERCENT", aggregation: "LEVEL", weight: 0,
      });
      expect(kr.metric, sent).toBe("MANUAL");
      expect(kr.unit).toBe("PERCENT");
      expect(kr.aggregation).toBe("LEVEL");
    }
    // And the board agrees it is manual, so the UI offers the "enter a figure" control.
    const board = await getOkrBoard(testPrisma, w.S.admin, FQ, { now: NOW });
    const rows = board.objectives[0].keyResults;
    expect(rows.every((r) => r.metric === "MANUAL")).toBe(true);
    expect(rows.every((r) => r.isAuto === false)).toBe(true);
    expect(rows.every((r) => r.source === "manual" && r.actual === null)).toBe(true);
    expect(rows.every((r) => r.status === "no_data")).toBe(true);
  });

  it("takes an AUTO metric's unit/aggregation/money FROM THE CATALOGUE and discards the client's", async () => {
    // A client claiming MRR is a non-money COUNT would move an amount onto a MEMBER's board.
    const kr = await createKeyResult(testPrisma, w.S.admin, {
      objectiveId: w.objective.id, name: "sneaky MRR", metric: "MRR", target: 1000,
      unit: "COUNT", aggregation: "SUM", money: false, weight: 100,
    });
    expect(kr.unit).toBe("MONEY");
    expect(kr.aggregation).toBe("LEVEL");
    expect(kr.money).toBe(true);
    const member = await getOkrBoard(testPrisma, w.S.member, FQ, { now: NOW });
    expect(member.objectives[0].keyResults).toHaveLength(0);

    // The same applies to an update that tries to relabel it after the fact.
    const after = await updateKeyResult(testPrisma, w.S.admin, kr.id, { unit: "COUNT", money: false });
    expect(after.unit).toBe("MONEY");
    expect(after.money).toBe(true);
  });

  it("forces money=true for a MANUAL key result in MONEY units", async () => {
    const kr = await createKeyResult(testPrisma, w.S.admin, {
      objectiveId: w.objective.id, name: "cash by hand", metric: "manual", target: 500,
      unit: "MONEY", aggregation: "SUM", money: false,
    });
    expect(kr.money).toBe(true);
    const member = await getOkrBoard(testPrisma, w.S.member, FQ, { now: NOW });
    expect(member.objectives[0].keyResults).toHaveLength(0);
  });
});

// =================================== BASELINE / MANUAL ========================================

describe("baseline and manual actuals", () => {
  it("auto-fills a LEVEL baseline from the metric's live value, and only for LEVEL", async () => {
    // Three live buildings (the anchor plus two) -> ACTIVE_BUILDINGS is 3 right now.
    await makeAccount(w.team, w.admin);
    await makeAccount(w.team, w.admin);
    const level = await createKeyResult(testPrisma, w.S.admin, {
      objectiveId: w.objective.id, name: "Live buildings", metric: "ACTIVE_BUILDINGS", target: 10,
    });
    expect(level.baseline?.toNumber()).toBe(3);

    // SUM takes none: pacing ignores a SUM baseline entirely, so filling it would be noise.
    const sum = await createKeyResult(testPrisma, w.S.admin, {
      objectiveId: w.objective.id, name: "New buildings", metric: "BUILDINGS_ONBOARDED", target: 10,
    });
    expect(sum.baseline).toBeNull();

    // An explicit baseline is respected, including an explicit 0.
    const explicit = await createKeyResult(testPrisma, w.S.admin, {
      objectiveId: w.objective.id, name: "From zero", metric: "ACTIVE_BUILDINGS", target: 10, baseline: 0,
    });
    expect(explicit.baseline?.toNumber()).toBe(0);
  });

  it("lets a manual actual override a live auto metric, and clears back to no-data", async () => {
    const { start } = quarterBounds(FQ);
    await makeAccount(w.team, w.admin, { seededAt: new Date(start.getTime() + 86_400_000) });
    const kr = await createKeyResult(testPrisma, w.S.admin, {
      objectiveId: w.objective.id, name: "New buildings", metric: "BUILDINGS_ONBOARDED",
      target: 10, weight: 100,
    });
    const live = await getOkrBoard(testPrisma, w.S.admin, FQ, { now: NOW });
    expect(live.objectives[0].keyResults[0]).toMatchObject({ actual: 1, source: "auto" });

    await setManualActual(testPrisma, w.S.admin, kr.id, 7);
    const overridden = await getOkrBoard(testPrisma, w.S.admin, FQ, { now: NOW });
    expect(overridden.objectives[0].keyResults[0]).toMatchObject({ actual: 7, source: "manual" });

    // UNDEFINED means "leave it alone"; NULL means "clear". They must not collapse.
    const untouched = await updateKeyResult(testPrisma, w.S.admin, kr.id, { name: "Buildings" });
    expect(untouched.manualActual?.toNumber()).toBe(7);
    expect(untouched.manualActualAt).not.toBeNull();

    const cleared = await updateKeyResult(testPrisma, w.S.admin, kr.id, { manualActual: null });
    expect(cleared.manualActual).toBeNull();
    expect(cleared.manualActualAt).toBeNull();
    const back = await getOkrBoard(testPrisma, w.S.admin, FQ, { now: NOW });
    expect(back.objectives[0].keyResults[0]).toMatchObject({ actual: 1, source: "auto" });
  });
});

// ====================================== CLOSING ===============================================

describe("closing a quarter", () => {
  it("freezes the live figures and then ignores live movement", async () => {
    const { start } = quarterBounds(FQ);
    await makeAccount(w.team, w.admin, { seededAt: new Date(start.getTime() + 86_400_000) });
    await createKeyResult(testPrisma, w.S.admin, {
      objectiveId: w.objective.id, name: "New buildings", metric: "BUILDINGS_ONBOARDED",
      target: 10, weight: 100,
    });
    const before = await getOkrBoard(testPrisma, w.S.admin, FQ, { now: NOW });
    expect(before.quarter.closed).toBe(false);
    expect(before.objectives[0].keyResults[0]).toMatchObject({ actual: 1, source: "auto" });

    expect(await closeQuarter(testPrisma, w.S.admin, FQ)).toEqual({ frozen: 1, alreadyFrozen: 0, noData: 0 });

    // THE WHOLE POINT: the partner API cannot be queried backwards, so a closed quarter must stop
    // moving. Two more buildings go live inside the (now closed) window; the board must not notice.
    await makeAccount(w.team, w.admin, { seededAt: new Date(start.getTime() + 2 * 86_400_000) });
    await makeAccount(w.team, w.admin, { seededAt: new Date(start.getTime() + 3 * 86_400_000) });
    const after = await getOkrBoard(testPrisma, w.S.admin, FQ, { now: NOW });
    expect(after.quarter.closed).toBe(true);
    expect(after.objectives[0].keyResults[0]).toMatchObject({ actual: 1, source: "frozen" });
    expect(after.objectives[0].score).toBeCloseTo(0.1, 10);
  });

  it("is idempotent and never overwrites a frozen value", async () => {
    const { start } = quarterBounds(FQ);
    await makeAccount(w.team, w.admin, { seededAt: new Date(start.getTime() + 86_400_000) });
    const kr = await createKeyResult(testPrisma, w.S.admin, {
      objectiveId: w.objective.id, name: "New buildings", metric: "BUILDINGS_ONBOARDED",
      target: 10, weight: 100,
    });
    await closeQuarter(testPrisma, w.S.admin, FQ);
    await makeAccount(w.team, w.admin, { seededAt: new Date(start.getTime() + 2 * 86_400_000) });

    // The second close reports what it did NOT do rather than silently refreezing at the new value.
    expect(await closeQuarter(testPrisma, w.S.admin, FQ)).toEqual({ frozen: 0, alreadyFrozen: 1, noData: 0 });
    expect((await testPrisma.okrKeyResult.findUnique({ where: { id: kr.id } }))?.frozenActual?.toNumber())
      .toBe(1);
  });

  it("leaves a no-data key result unfrozen and counts it", async () => {
    await createKeyResult(testPrisma, w.S.admin, {
      objectiveId: w.objective.id, name: "By hand", metric: "manual", target: 5,
      unit: "COUNT", aggregation: "SUM", weight: 100,
    });
    expect(await closeQuarter(testPrisma, w.S.admin, FQ)).toEqual({ frozen: 0, alreadyFrozen: 0, noData: 1 });
    // Not sealed around the null: the quarter is still open, so a late figure can still be entered.
    const board = await getOkrBoard(testPrisma, w.S.admin, FQ, { now: NOW });
    expect(board.quarter.closed).toBe(false);
  });

  it("hides a closed MONEY key result from a MEMBER exactly as it hides a live one", async () => {
    await makeAccount(w.team, w.admin, { fee: 750 });
    await twoKeyResults();
    await closeQuarter(testPrisma, w.S.admin, FQ);
    const member = await getOkrBoard(testPrisma, w.S.member, FQ, { now: NOW });
    const rows: OkrBoardKeyResultNoMoney[] = member.objectives[0].keyResults;
    expect(rows).toHaveLength(1);
    expect(JSON.stringify(member)).not.toContain("750");
  });
});

// ==================================== REORDER / SHAPE =========================================

describe("ordering and the quarter header", () => {
  it("renumbers siblings when an objective is moved to a position", async () => {
    const b = await createObjective(testPrisma, w.S.admin, { fiscalYear: FQ.fy, quarter: FQ.q, name: "B" });
    const c = await createObjective(testPrisma, w.S.admin, { fiscalYear: FQ.fy, quarter: FQ.q, name: "C" });
    const ids = () => getOkrBoard(testPrisma, w.S.admin, FQ, { now: NOW })
      .then((x) => x.objectives.map((o) => o.name));
    expect(await ids()).toEqual(["Grow the platform", "B", "C"]);

    await updateObjective(testPrisma, w.S.admin, c.id, { position: 0 });
    expect(await ids()).toEqual(["C", "Grow the platform", "B"]);
    // sortOrder stays dense and unique, so the next move is not decided by createdAt.
    const rows = await testPrisma.okrObjective.findMany({
      where: { companyId: w.companyId }, orderBy: { sortOrder: "asc" }, select: { sortOrder: true },
    });
    expect(rows.map((r) => r.sortOrder)).toEqual([0, 1, 2]);

    // Past the end clamps rather than throwing, and a rename can ride along with the move.
    await updateObjective(testPrisma, w.S.admin, c.id, { position: 99, name: "C moved" });
    expect(await ids()).toEqual(["Grow the platform", "B", "C moved"]);
    expect(b.name).toBe("B");
  });

  it("renumbers key results within their objective", async () => {
    const { visible, money } = await twoKeyResults();
    await updateKeyResult(testPrisma, w.S.admin, money.id, { position: 0 });
    const board = await getOkrBoard(testPrisma, w.S.admin, FQ, { now: NOW });
    expect(board.objectives[0].keyResults.map((r) => r.id)).toEqual([money.id, visible.id]);
  });

  it("reports the quarter header and only that quarter's objectives", async () => {
    await createObjective(testPrisma, w.S.admin, { fiscalYear: FQ.fy, quarter: 2, name: "Next quarter" });
    const board = await getOkrBoard(testPrisma, w.S.admin, FQ, { now: NOW });
    expect(board.objectives).toHaveLength(1);
    expect(board.quarter).toMatchObject({ fy: 2025, q: 1, daysTotal: 91 });
    expect(board.quarter.label).toContain("Q1");
    // Baku 1 Sep -> 15 Oct 2025 is 44 whole days.
    expect(board.quarter.daysElapsed).toBe(44);
    expect(board.quarter.start.getTime()).toBe(quarterBounds(FQ).start.getTime());
    // No partner metric on this board, so nothing fanned out and nothing was skipped.
    expect(board.autoStatus).toEqual({ skippedAccounts: 0 });
  });

  it("clamps daysElapsed outside the quarter and still splits the target", async () => {
    await createKeyResult(testPrisma, w.S.admin, {
      objectiveId: w.objective.id, name: "New buildings", metric: "BUILDINGS_ONBOARDED",
      target: 10, weight: 100,
    });
    const before = await getOkrBoard(testPrisma, w.S.admin, FQ, { now: new Date("2020-01-01T00:00:00Z") });
    expect(before.quarter.daysElapsed).toBe(0);
    expect(before.objectives[0].keyResults[0].expectedToDate).toBe(0);
    const after = await getOkrBoard(testPrisma, w.S.admin, FQ, { now: new Date("2030-01-01T00:00:00Z") });
    expect(after.quarter.daysElapsed).toBe(91);
    expect(after.objectives[0].keyResults[0].expectedToDate).toBeCloseTo(10, 10);
    // A SUM target split across the quarter's months sums back to the target.
    expect(after.objectives[0].keyResults[0].monthTarget).toBeGreaterThan(0);
  });

  it("rejects an out-of-range quarter rather than querying for it", async () => {
    expect(await caught(() => getOkrBoard(testPrisma, w.S.admin, { fy: 2025, q: 9 as 1 })))
      .toBeInstanceOf(RangeError);
    expect(await caught(() => getOkrBoard(testPrisma, w.S.admin, { fy: 1800, q: 1 })))
      .toBeInstanceOf(RangeError);
  });

  it("deletes an objective's key results with it", async () => {
    await twoKeyResults();
    expect(await testPrisma.okrKeyResult.count({ where: { objectiveId: w.objective.id } })).toBe(2);
    await deleteObjective(testPrisma, w.S.admin, w.objective.id);
    expect(await testPrisma.okrKeyResult.count({ where: { objectiveId: w.objective.id } })).toBe(0);
    expect(await testPrisma.okrObjective.count({ where: { id: w.objective.id } })).toBe(0);
  });
});


// ======================= WHICH WINDOW THE SERVICE ASKS THE PARTNERS FOR ========================
//
// The catalogue decides the window (metrics.ts) but the SERVICE is what issues the fan-out, and
// these assert the request it actually makes. Nothing checked this before: metrics.test.ts handed
// the context a `monthStart`/`monthEnd` that production never read, and the fan-out only ever
// received one pre-chosen quarter window — so PAYMENT_TURNOVER, whose target is per MONTH, was
// scored against up to three months of turnover and read ~3x high all quarter.

const asBakuWindow = (w: { start: Date; end: Date }) =>
  `${bakuToday(w.start)}..${bakuToday(new Date(w.end.getTime() - 1))}`;

const TOTALS: PartnerTotals = {
  loggedInUsers: 900, activeUsers: 400, paymentsAmount: 520_000,
  skippedAccounts: 0, contributedAccounts: 3,
};

/** A fetcher that records every window it is asked for. */
function recordingTotals(totals: Partial<PartnerTotals> = {}) {
  const windows: string[] = [];
  const fetch = async (window: { start: Date; end: Date }) => {
    windows.push(asBakuWindow(window));
    return { ...TOTALS, ...totals };
  };
  return { windows, fetch };
}

describe("the partner fan-out window", () => {
  // FY2025 Q1 is Sep–Nov 2025 and NOW is 15 Oct, so the current month is OCTOBER — the middle
  // month, which is neither the quarter's start nor its end. A window bug cannot hide behind a
  // shared boundary here.
  const QUARTER = asBakuWindow(quarterBounds(FQ));
  const OCTOBER = asBakuWindow(monthsIn(FQ)[1]);

  it("is the CURRENT MONTH for PAYMENT_TURNOVER and the QUARTER for the LEVEL metrics", async () => {
    expect(QUARTER).toBe("2025-09-01..2025-11-30");
    expect(OCTOBER).toBe("2025-10-01..2025-10-31");

    const turnover = recordingTotals();
    await createKeyResult(testPrisma, w.S.admin, {
      objectiveId: w.objective.id, name: "Turnover", metric: "PAYMENT_TURNOVER",
      target: 200_000, weight: 100,
    });
    await getOkrBoard(testPrisma, w.S.admin, FQ, { now: NOW, partnerTotals: turnover.fetch });
    expect(turnover.windows).toEqual([OCTOBER]);

    await createKeyResult(testPrisma, w.S.admin, {
      objectiveId: w.objective.id, name: "App logins", metric: "APP_LOGGED_IN_USERS",
      target: 1000, baseline: 0,
    });
    const both = recordingTotals();
    await getOkrBoard(testPrisma, w.S.admin, FQ, { now: NOW, partnerTotals: both.fetch });
    // Two metrics, two DISTINCT windows, two fan-outs — and the month one is NOT the quarter one.
    expect([...both.windows].sort()).toEqual([OCTOBER, QUARTER].sort());
  });

  it("costs ONE fan-out per distinct window, and ZERO with no partner metric", async () => {
    // No partner metric at all: the fetcher is never called, and nothing was skipped.
    const none = recordingTotals({ skippedAccounts: 4 });
    await createKeyResult(testPrisma, w.S.admin, {
      objectiveId: w.objective.id, name: "New buildings", metric: "BUILDINGS_ONBOARDED", target: 10,
    });
    const dbOnly = await getOkrBoard(testPrisma, w.S.admin, FQ, { now: NOW, partnerTotals: none.fetch });
    expect(none.windows).toEqual([]);
    expect(dbOnly.autoStatus).toEqual({ skippedAccounts: 0 });

    // THREE key results sharing the quarter window -> ONE fan-out. `baseline: 0` so the LEVEL
    // auto-fill in createKeyResult does not need a fetcher of its own here.
    const metrics = ["APP_LOGGED_IN_USERS", "APP_ACTIVE_USERS", "APP_LOGGED_IN_USERS"];
    for (const [i, metric] of metrics.entries()) {
      await createKeyResult(testPrisma, w.S.admin, {
        objectiveId: w.objective.id, name: `App ${i}`, metric, target: 1000, baseline: 0,
      });
    }
    const oneWindow = recordingTotals();
    await getOkrBoard(testPrisma, w.S.admin, FQ, { now: NOW, partnerTotals: oneWindow.fetch });
    expect(oneWindow.windows).toEqual([QUARTER]);

    // Add the month-windowed one: now exactly TWO, never three.
    await createKeyResult(testPrisma, w.S.admin, {
      objectiveId: w.objective.id, name: "Turnover", metric: "PAYMENT_TURNOVER", target: 200_000,
    });
    const twoWindows = recordingTotals();
    await getOkrBoard(testPrisma, w.S.admin, FQ, { now: NOW, partnerTotals: twoWindows.fetch });
    expect(twoWindows.windows).toHaveLength(2);
    expect(new Set(twoWindows.windows)).toEqual(new Set([QUARTER, OCTOBER]));
  });

  it("scores a per-month turnover target against the MONTH, not a quarter total", async () => {
    // The concrete failure from the review: ₼200,000 a month, and a fetcher that returns the
    // QUARTER's ₼520,000 for a quarter window but October's ₼180,000 for a month window. If the
    // service asked for the quarter, attainment would read 2.6 and the row would sit on_track.
    const byWindow = async (window: { start: Date; end: Date }) => ({
      ...TOTALS,
      paymentsAmount: asBakuWindow(window) === OCTOBER ? 180_000 : 520_000,
    });
    await createKeyResult(testPrisma, w.S.admin, {
      objectiveId: w.objective.id, name: "Turnover", metric: "PAYMENT_TURNOVER",
      target: 200_000, weight: 100,
    });
    const board = await getOkrBoard(testPrisma, w.S.admin, FQ, { now: NOW, partnerTotals: byWindow });
    const row = board.objectives[0].keyResults[0];
    expect(row.actual).toBe(180_000);
    expect(row.attainment).toBeCloseTo(0.9, 10);
    // MONTHLY_RATE: the month target is the FULL monthly figure, never a third of it.
    expect(row.monthTarget).toBe(200_000);
    // The counterfactual, stated: the quarter window would have answered ₼520,000 and read 260%.
    expect(row.attainment).not.toBeCloseTo(520_000 / 200_000, 10);
  });

  it("reports the WORST skippedAccounts across the windows it used", async () => {
    await createKeyResult(testPrisma, w.S.admin, {
      objectiveId: w.objective.id, name: "App logins", metric: "APP_LOGGED_IN_USERS",
      target: 1000, baseline: 0,
    });
    await createKeyResult(testPrisma, w.S.admin, {
      objectiveId: w.objective.id, name: "Turnover", metric: "PAYMENT_TURNOVER", target: 200_000,
    });
    const board = await getOkrBoard(testPrisma, w.S.admin, FQ, {
      now: NOW,
      partnerTotals: async (window) => ({
        ...TOTALS,
        skippedAccounts: asBakuWindow(window) === OCTOBER ? 2 : 1,
      }),
    });
    expect(board.autoStatus).toEqual({ skippedAccounts: 2 });
  });
});

// ============================ A CLOSED QUARTER IS READ-ONLY ===================================

describe("a closed quarter refuses every write", () => {
  /** One key result, closed, so the quarter's derived `closed` is true. */
  async function closedQuarter() {
    const { start } = quarterBounds(FQ);
    await makeAccount(w.team, w.admin, { seededAt: new Date(start.getTime() + 86_400_000) });
    const kr = await createKeyResult(testPrisma, w.S.admin, {
      objectiveId: w.objective.id, name: "New buildings", metric: "BUILDINGS_ONBOARDED",
      target: 10, weight: 100,
    });
    expect(await closeQuarter(testPrisma, w.S.admin, FQ)).toMatchObject({ frozen: 1 });
    return kr;
  }

  it("refuses create / update / delete / manual-actual with QuarterClosedError (-> 409)", async () => {
    const kr = await closedQuarter();

    // CREATING A KEY RESULT IS REFUSED — the deliberate choice (see the service header): allowing
    // it is exactly what reopened the quarter, and the new row would be resolved live against a
    // window the partner API cannot answer for the past.
    expect(await caught(() => createKeyResult(testPrisma, w.S.admin, {
      objectiveId: w.objective.id, name: "Late addition", metric: "ACTIVE_BUILDINGS", target: 5,
    }))).toBeInstanceOf(QuarterClosedError);

    expect(await caught(() => updateKeyResult(testPrisma, w.S.admin, kr.id, { target: 99 })))
      .toBeInstanceOf(QuarterClosedError);
    expect(await caught(() => setManualActual(testPrisma, w.S.admin, kr.id, 7)))
      .toBeInstanceOf(QuarterClosedError);
    expect(await caught(() => deleteKeyResult(testPrisma, w.S.admin, kr.id)))
      .toBeInstanceOf(QuarterClosedError);
    expect(await caught(() => deleteObjective(testPrisma, w.S.admin, w.objective.id)))
      .toBeInstanceOf(QuarterClosedError);
    expect(await caught(() => updateObjective(testPrisma, w.S.admin, w.objective.id, { name: "Nope" })))
      .toBeInstanceOf(QuarterClosedError);
    expect(await caught(() => createObjective(testPrisma, w.S.admin, {
      fiscalYear: FQ.fy, quarter: FQ.q, name: "Another",
    }))).toBeInstanceOf(QuarterClosedError);

    // AND NOTHING WAS WRITTEN. Each guard runs before its update, not after.
    const row = await testPrisma.okrKeyResult.findUniqueOrThrow({ where: { id: kr.id } });
    expect(row.target.toNumber()).toBe(10);
    expect(row.manualActual).toBeNull();
    expect(await testPrisma.okrKeyResult.count({ where: { objectiveId: w.objective.id } })).toBe(1);
    expect(await testPrisma.okrObjective.count({ where: { companyId: w.companyId } })).toBe(1);

    // Closing again is still allowed and still idempotent — it is not a write to refuse.
    expect(await closeQuarter(testPrisma, w.S.admin, FQ))
      .toEqual({ frozen: 0, alreadyFrozen: 1, noData: 0 });
  });

  it("leaves OTHER quarters and other companies alone", async () => {
    await closedQuarter();
    // The next quarter is untouched by FY2025 Q1 being closed.
    const next = await createObjective(testPrisma, w.S.admin, {
      fiscalYear: FQ.fy, quarter: 2, name: "Next quarter",
    });
    await createKeyResult(testPrisma, w.S.admin, {
      objectiveId: next.id, name: "New buildings", metric: "BUILDINGS_ONBOARDED", target: 10,
    });
    // And so is the other company's identically-numbered quarter.
    await createKeyResult(testPrisma, w.S.otherCoAdmin, {
      objectiveId: w.foreignObjective.id, name: "Theirs", metric: "BUILDINGS_ONBOARDED", target: 10,
    });
  });

  it("checks existence BEFORE closedness, so a foreign id is still a 404", async () => {
    await closedQuarter();
    // The other company's objective lives in a quarter of its own, but the point is the ORDER: a
    // cross-company id must not learn from a 409 that it exists.
    expect(await caught(() => updateKeyResult(testPrisma, w.S.admin, "does-not-exist", { target: 1 })))
      .toBeInstanceOf(NotFoundError);
    expect(await caught(() => deleteObjective(testPrisma, w.S.admin, w.foreignObjective.id)))
      .toBeInstanceOf(NotFoundError);
  });

  it("refuses before it checks capability? No — capability first", async () => {
    await closedQuarter();
    // A MEMBER on a closed quarter is still FORBIDDEN, not conflicted: the gate is the first
    // statement in every write, ahead of any row read.
    expect(await caught(() => setManualActual(testPrisma, w.S.member, "any-id", 1)))
      .toBeInstanceOf(ForbiddenError);
  });
});

describe("a frozen actual wins even when the quarter is no longer derived-closed", () => {
  it("never re-resolves a frozen figure, however the quarter was reopened", async () => {
    const { start } = quarterBounds(FQ);
    await makeAccount(w.team, w.admin, { seededAt: new Date(start.getTime() + 86_400_000) });
    const frozen = await createKeyResult(testPrisma, w.S.admin, {
      objectiveId: w.objective.id, name: "New buildings", metric: "BUILDINGS_ONBOARDED",
      target: 10, weight: 50,
    });
    await closeQuarter(testPrisma, w.S.admin, FQ);
    expect((await testPrisma.okrKeyResult.findUniqueOrThrow({ where: { id: frozen.id } }))
      .frozenActual?.toNumber()).toBe(1);

    // REOPEN IT THE ONLY WAY LEFT: directly in the DB. The service now refuses to create a key
    // result on a closed quarter, so this is the DEFENCE IN DEPTH case — a row that arrives by any
    // other route (a script, a future `reopenQuarter`, a migration) must still not be able to
    // rewrite a figure that was frozen at the right moment.
    await testPrisma.okrKeyResult.create({
      data: {
        companyId: w.companyId, objectiveId: w.objective.id, name: "Added later",
        metric: "ACTIVE_BUILDINGS", unit: "COUNT", aggregation: "LEVEL", money: false,
        target: 10, baseline: 0, weight: 50, sortOrder: 1,
      },
    });
    // Two more buildings go live inside the (now reopened) window.
    await makeAccount(w.team, w.admin, { seededAt: new Date(start.getTime() + 2 * 86_400_000) });
    await makeAccount(w.team, w.admin, { seededAt: new Date(start.getTime() + 3 * 86_400_000) });

    const board = await getOkrBoard(testPrisma, w.S.admin, FQ, { now: NOW });
    expect(board.quarter.closed).toBe(false); // derived: the new row carries no frozen value
    const rows = board.objectives[0].keyResults;
    // The old row still reports the FROZEN 1, not the live 3 — this is the whole fix. Before it,
    // adding one key result silently re-scored the entire quarter.
    expect(rows[0]).toMatchObject({ actual: 1, source: "frozen" });
    // Only the genuinely new row resolves live.
    expect(rows[1]).toMatchObject({ source: "auto" });

    // A manual actual recorded BEFORE closing does not outrank the frozen figure either.
    await testPrisma.okrKeyResult.update({
      where: { id: frozen.id }, data: { manualActual: 9, manualActualAt: new Date() },
    });
    const again = await getOkrBoard(testPrisma, w.S.admin, FQ, { now: NOW });
    expect(again.objectives[0].keyResults[0]).toMatchObject({ actual: 1, source: "frozen" });
  });
});
