import { describe, it, expect, beforeEach, afterAll } from "vitest";
import { testPrisma, resetDb } from "@/test/db";
import { makeCompany, makeTeam, makeUser, su } from "@/test/fixtures";
import { ForbiddenError, NotFoundError, type SessionUser } from "@/lib/auth/guards";
import type { FiscalQuarter } from "@/lib/fiscal-quarter";
import type { PartnerTotals } from "@/lib/okr/company-partner-totals";
import { chooseDeliverables, createDeliverable, updateDeliverable, type DeliverableInput } from "./deliverables";
import { closeQuarter, createKeyResult, createObjective, freezeEndedQuarter, getOkrBoard, QuarterClosedError } from "./okrs";

const FQ: FiscalQuarter = { fy: 2026, q: 2 }; // 1 Dec 2026 – 28 Feb 2027
const MID = new Date("2027-01-15T08:00:00Z");
const AFTER = new Date("2027-02-28T20:05:00Z"); // 00:05 on 1 March in Baku

const totals = (loggedInUsers: number): PartnerTotals =>
  ({ loggedInUsers, activeUsers: 0, paymentsAmount: 0, skippedAccounts: 0, contributedAccounts: 1 });
const manual = (over: Partial<DeliverableInput> = {}): DeliverableInput =>
  ({ objective: "Build partner network", name: "Services", metric: "MANUAL", target: 4, baseline: 2, manualActual: 3, ...over });
const installs: DeliverableInput =
  { objective: "Increase user base", name: "Installs", metric: "APP_LOGGED_IN_USERS", target: 4500, baseline: 2500 };

let admin: SessionUser, member: SessionUser, stranger: SessionUser, companyId: string;
beforeEach(async () => {
  await resetDb();
  const company = await makeCompany();
  companyId = company.id;
  const team = await makeTeam({ companyId, name: "A" });
  admin = su(await makeUser("COMPANY_ADMIN", team));
  member = su(await makeUser("MEMBER", team));
  const other = await makeTeam({ companyId: (await makeCompany()).id, name: "B" });
  stranger = su(await makeUser("COMPANY_ADMIN", other));
});
afterAll(() => testPrisma.$disconnect());

const board = (live = 3000, now = MID, user = admin) =>
  getOkrBoard(testPrisma, user, FQ, { now, partnerTotals: async () => totals(live) });

describe("deliverables", () => {
  it("groups rows under one objective whatever the case or spacing, and reads start, current and target", async () => {
    await createDeliverable(testPrisma, admin, FQ, manual());
    await createDeliverable(testPrisma, admin, FQ, manual({ objective: "  build  PARTNER network ", name: "Portfolio", target: 8 }));
    await createDeliverable(testPrisma, admin, FQ, installs);
    const b = await board();
    expect(b.objectives.map((o) => [o.name, o.keyResults.length])).toEqual([["Build partner network", 2], ["Increase user base", 1]]);
    expect(b.objectives[1].keyResults[0]).toMatchObject({ baseline: 2500, actual: 3000, target: 4500, source: "auto" });
    expect(b.objectives[1].keyResults[0].attainment).toBeCloseTo(0.25);
    expect(b.objectives[0].keyResults[0]).toMatchObject({ baseline: 2, actual: 3, target: 4, aggregation: "LEVEL" });
  });

  it("scores rows without weights equally and does not warn about them", async () => {
    await createDeliverable(testPrisma, admin, FQ, manual()); // 50%
    await createDeliverable(testPrisma, admin, FQ, manual({ name: "Done", manualActual: 4 })); // 100%
    const [o] = (await board()).objectives;
    expect(o.score).toBeCloseTo(0.75);
    expect(o.weightsWarning).toBe(false);
  });

  it("moves a row to another objective and removes the one left empty", async () => {
    const row = await createDeliverable(testPrisma, admin, FQ, manual());
    await updateDeliverable(testPrisma, admin, row.id, manual({ objective: "User activity", manualActual: null }));
    const b = await board();
    expect(b.objectives.map((o) => o.name)).toEqual(["User activity"]);
    expect(b.objectives[0].keyResults[0].actual).toBeNull();
  });

  it("drops the typed figure when a row becomes automatic, so the live one shows", async () => {
    const row = await createDeliverable(testPrisma, admin, FQ, manual());
    await updateDeliverable(testPrisma, admin, row.id, installs);
    expect((await board()).objectives[0].keyResults[0]).toMatchObject({ actual: 3000, source: "auto" });
  });

  it("lets a member read but not write, and hides another company's rows", async () => {
    const row = await createDeliverable(testPrisma, admin, FQ, manual());
    expect((await board(0, MID, member)).objectives).toHaveLength(1);
    await expect(createDeliverable(testPrisma, member, FQ, manual())).rejects.toThrow(ForbiddenError);
    await expect(updateDeliverable(testPrisma, member, row.id, manual())).rejects.toThrow(ForbiddenError);
    await expect(chooseDeliverables(testPrisma, member, FQ, [row.id])).rejects.toThrow(ForbiddenError);
    await expect(updateDeliverable(testPrisma, stranger, row.id, manual())).rejects.toThrow(NotFoundError);
    await expect(chooseDeliverables(testPrisma, stranger, FQ, [row.id])).rejects.toThrow(NotFoundError);
  });

  it("marks exactly the chosen key results, in that quarter only, even once it is closed", async () => {
    const chosen = async () => (await testPrisma.okrKeyResult.findMany({ where: { featured: true }, orderBy: { name: "asc" } })).map((k) => k.name);
    const o = await createObjective(testPrisma, admin, { fiscalYear: FQ.fy, quarter: FQ.q, name: "Grow" });
    const plain = await createKeyResult(testPrisma, admin, { objectiveId: o.id, name: "Plain", metric: "MANUAL", unit: "COUNT", aggregation: "LEVEL", target: 4 });
    const added = await createDeliverable(testPrisma, admin, FQ, manual({ name: "Added" }));
    await createDeliverable(testPrisma, admin, { fy: 2026, q: 3 }, manual({ name: "Next quarter" }));
    expect(await chosen()).toEqual(["Added", "Next quarter"]);
    await chooseDeliverables(testPrisma, admin, FQ, [plain.id]);
    expect(await chosen()).toEqual(["Next quarter", "Plain"]);
    await expect(chooseDeliverables(testPrisma, admin, FQ, [added.id, "gone"])).rejects.toThrow(NotFoundError);
    expect(await chosen()).toEqual(["Next quarter", "Plain"]);
    await testPrisma.okrKeyResult.update({ where: { id: plain.id }, data: { manualActual: 4 } });
    await closeQuarter(testPrisma, admin, FQ);
    await chooseDeliverables(testPrisma, admin, FQ, []);
    expect(await chosen()).toEqual(["Next quarter"]);
  });

  it("leaves no empty objective behind a refused metric", async () => {
    await expect(createDeliverable(testPrisma, admin, FQ, manual({ metric: "NOPE" }))).rejects.toThrow(RangeError);
    expect(await testPrisma.okrObjective.count()).toBe(0);
  });

  it("refuses changes to a closed quarter", async () => {
    const row = await createDeliverable(testPrisma, admin, FQ, manual());
    await closeQuarter(testPrisma, admin, FQ);
    await expect(updateDeliverable(testPrisma, admin, row.id, manual({ objective: "Other" }))).rejects.toThrow(QuarterClosedError);
    await expect(createDeliverable(testPrisma, admin, FQ, manual())).rejects.toThrow(QuarterClosedError);
  });
});

describe("freezeEndedQuarter", () => {
  const freeze = (now: Date, live: number) =>
    freezeEndedQuarter(testPrisma, now, { partnerTotals: () => async () => totals(live) });

  it("keeps the automatic figure from the night the quarter ended, and only that one", async () => {
    await createDeliverable(testPrisma, admin, FQ, installs);
    const typed = await createDeliverable(testPrisma, admin, FQ, manual());
    expect(await freeze(MID, 3000)).toEqual({ frozen: 0, noData: 0 }); // quarter still running
    expect(await freeze(AFTER, 4400)).toEqual({ frozen: 1, noData: 0 });
    expect(await freeze(new Date(AFTER.getTime() + 86_400_000), 9999)).toEqual({ frozen: 0, noData: 0 });
    const b = await board(9999, new Date("2027-08-01T08:00:00Z"));
    expect(b.objectives[0].keyResults[0]).toMatchObject({ actual: 4400, source: "frozen" });
    // The typed row can still get its final number.
    await updateDeliverable(testPrisma, admin, typed.id, manual({ manualActual: 4 }));
    expect((await board(9999, AFTER)).objectives[1].keyResults[0].actual).toBe(4);
  });

  it("never seals a figure weeks after the quarter", async () => {
    await createDeliverable(testPrisma, admin, FQ, installs);
    expect(await freeze(new Date("2027-03-20T20:05:00Z"), 7000)).toEqual({ frozen: 0, noData: 0 });
  });
});
