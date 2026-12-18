import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from "vitest";
import { testPrisma, resetDb } from "@/test/db";
import { withMoney } from "@/test/narrow-money";
import { getDashboardStats, hasFinance } from "./dashboard";
import { getOpenWork } from "./work";
import { togglePlanEntry } from "./plan-entries";
import { getReport } from "./reports";
import { listCompanySettlements } from "./settlements";
import { promoteProspect } from "./prospects";
import { listLeadCards } from "./leads";
import { inclusiveEnd, resolveWonWindow } from "@/lib/reports/period";
import { fetchPartnerStats } from "@/lib/partner-api/client";
import { makePartnerStats } from "@/test/partner-stats-fixture";
import { makeTeam, makeUser, su, uniq, buildingKey, confirmedPartnerLink } from "@/test/fixtures";
import type { Team, User } from "@prisma/client";

// The dashboard's "partners" section is now a LIVE fan-out (via getCompanyAnalytics) instead of
// reads against the persisted PartnerAppUser/PartnerPayment mock tables — mock the external
// client so these tests stay hermetic, matching company-analytics.test.ts's pattern.
vi.mock("@/lib/partner-api/client", () => ({ fetchPartnerStats: vi.fn() }));

const range = { from: new Date("2026-07-01T00:00:00Z"), to: new Date("2026-07-31T23:59:59Z") };
const KEY_SECRET = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
const SHARED_API_KEY = "test-shared-partner-api-key";

// "Configured" now means only a partner NAME — the account goes live off the shared
// PARTNER_API_KEY env var (set in beforeEach below); there is no per-account key entry anymore.
async function makeAccount(team: Team, manager: User, name: string, partnerKey?: string) {
  return testPrisma.account.create({
    data: {
      companyId: team.companyId, teamId: team.id, buildingKey: buildingKey(`${name}-${uniq()}`),
      // A supplied key means a CONFIRMED link: the dashboard reads the partner fan-out, and a
      // pending link contributes nothing to it by design.
      name, accountManagerId: manager.id, ...(partnerKey ? confirmedPartnerLink(partnerKey) : {}),
    },
  });
}
async function makeStages(team: Team) {
  const base = { companyId: team.companyId, teamId: team.id };
  const open = await testPrisma.stage.create({ data: { ...base, name: "New", order: 0, type: "OPEN" } });
  const won = await testPrisma.stage.create({ data: { ...base, name: "Won", order: 1, type: "WON" } });
  return { open, won };
}
async function makeLead(team: Team, owner: User, stageId: string, title: string, extra: { wonAt?: Date } = {}) {
  return testPrisma.lead.create({
    data: {
      companyId: team.companyId, teamId: team.id, buildingKey: buildingKey(`${title}-${uniq()}`),
      title, contactName: "C", stageId, ownerId: owner.id, ...extra,
    },
  });
}
// A team admin with an account helper bound to their team.
async function adminSetup() {
  const team = await makeTeam();
  const admin = await makeUser("COMPANY_ADMIN", team);
  return { team, admin, user: su(admin), mk: (name: string, key?: string) => makeAccount(team, admin, name, key) };
}

describe("dashboard stats", () => {
  let savedSecret: string | undefined;
  let savedApiKey: string | undefined;

  beforeEach(async () => {
    await resetDb();
    savedSecret = process.env.PARTNER_API_KEY_SECRET;
    savedApiKey = process.env.PARTNER_API_KEY;
    process.env.PARTNER_API_KEY_SECRET = KEY_SECRET;
    process.env.PARTNER_API_KEY = SHARED_API_KEY;
    vi.mocked(fetchPartnerStats).mockReset();
  });
  afterEach(() => {
    if (savedSecret === undefined) delete process.env.PARTNER_API_KEY_SECRET;
    else process.env.PARTNER_API_KEY_SECRET = savedSecret;
    if (savedApiKey === undefined) delete process.env.PARTNER_API_KEY;
    else process.env.PARTNER_API_KEY = savedApiKey;
  });
  afterAll(() => testPrisma.$disconnect());

  it("plannedBuildings: done / overdue / waiting by dueDate within the period, scoped to the viewer", async () => {
    const { team, admin, user } = await adminSetup();
    const member = await makeUser("MEMBER", team);
    const day = 864e5;
    const r = { from: new Date(Date.now() - 10 * day), to: new Date(Date.now() + 10 * day) };
    const mkP = (ownerId: string, dueDate: Date | null, promoted = false) => {
      const name = `P-${uniq()}`;
      return testPrisma.prospect.create({
        data: {
          companyId: team.companyId, teamId: team.id, ownerId, area: "Bayil", areaKey: "bayil",
          buildingName: name, buildingKey: buildingKey(name), dueDate,
        },
      }).then(async (p) => {
        if (promoted) {
          const { open } = await makeStages(team);
          const lead = await makeLead(team, admin, open.id, name);
          await testPrisma.prospect.update({ where: { id: p.id }, data: { promotedLeadId: lead.id, promotedAt: new Date() } });
        }
        return p;
      });
    };
    await mkP(admin.id, new Date(Date.now() - 2 * day), true);          // done
    await mkP(admin.id, new Date(Date.now() - 3 * day));                // overdue
    await mkP(admin.id, new Date(Date.now() - 4 * day));                // overdue
    await mkP(admin.id, new Date(Date.now() + 2 * day));                // waiting
    await mkP(admin.id, new Date(Date.now() - 30 * day));               // outside period
    await mkP(admin.id, new Date(Date.now() + 30 * day));               // outside period
    await mkP(admin.id, null);                                          // no due date
    await mkP(member.id, new Date(Date.now() + 3 * day));               // a colleague's: not in admin's own scope

    const s = await getDashboardStats(testPrisma, user, r);
    expect(s.plannedBuildings.done).toBe(1);
    expect(s.plannedBuildings.overdue).toBe(2);
    expect(s.plannedBuildings.total).toBe(s.plannedBuildings.done + s.plannedBuildings.overdue + s.plannedBuildings.waiting);
    const m = await getDashboardStats(testPrisma, su(member), r);
    expect(m.plannedBuildings).toEqual({ total: 1, done: 0, overdue: 0, waiting: 1 });
  });

  it("counts open leads and meetings; isolates tenants", async () => {
    const { team, admin, user } = await adminSetup();
    const { open } = await makeStages(team);
    await makeLead(team, admin, open.id, "D");
    const lead = await makeLead(team, admin, open.id, "D2");
    await testPrisma.activity.create({ data: { companyId: team.companyId, leadId: lead.id, kind: "MEETING", body: "met", occurredAt: new Date("2026-07-10T10:00:00Z") } });
    await testPrisma.task.create({ data: { companyId: team.companyId, leadId: lead.id, title: "t", done: false, dueDate: new Date("2026-07-02T00:00:00Z") } });

    const s = await getDashboardStats(testPrisma, user, range);
    expect(s.sales.openLeads).toBe(2);
    expect(s.activity.meetingsDone).toBe(1);
    expect(s.activity.openTasks).toBe(1);
    expect(s.activity.overdueTasks).toBe(1);

    // other tenant sees nothing
    const other = await adminSetup();
    const s2 = await getDashboardStats(testPrisma, other.user, range);
    expect(s2.sales.openLeads).toBe(0);
    expect(s2.activity.meetingsDone).toBe(0);

    // no partner-configured accounts on either tenant -> the live fan-out never hit the network
    expect(fetchPartnerStats).not.toHaveBeenCalled();
  });

  // PLAN ENTRIES ARE UNIONED INTO open/overdue. If they were omitted, My Work (work.ts getMyWork,
  // which DOES list them) would show open items the dashboard refuses to count and the two screens
  // could never be reconciled.
  it("unions plan entries into openTasks/overdueTasks, scoped, and counts a done MEETING entry", async () => {
    const { team, admin, user } = await adminSetup();
    const { open } = await makeStages(team);
    const lead = await makeLead(team, admin, open.id, "D");
    const base = { companyId: team.companyId, teamId: team.id, ownerId: admin.id };
    await testPrisma.task.create({ data: { companyId: team.companyId, leadId: lead.id, title: "lead task", dueDate: new Date("2026-07-02T00:00:00Z") } });
    // Dated in the PAST -> open AND overdue. Overdue is `dueDate < now`, not `< range.to`.
    await testPrisma.planEntry.create({ data: { ...base, title: "overdue plan", dueDate: new Date("2026-07-03T00:00:00Z") } });
    // Open but not overdue: no due date at all.
    await testPrisma.planEntry.create({ data: { ...base, title: "undated plan" } });
    // Ticked: neither.
    await testPrisma.planEntry.create({ data: { ...base, title: "done plan", done: true, dueDate: new Date("2026-07-03T00:00:00Z") } });
    // A MEETING-kind entry that is ticked done writes NO Activity (it has no parent to hang one
    // off) — which is exactly why it has to be counted HERE, from the entry itself, or a
    // free-standing planner meeting is invisible to the figure. It was completed inside the period.
    await testPrisma.planEntry.create({ data: { ...base, title: "done meeting plan", kind: "MEETING", done: true, completedAt: new Date("2026-07-04T00:00:00Z") } });

    const s1 = await getDashboardStats(testPrisma, user, range);
    expect(s1.activity.openTasks).toBe(3);      // 1 lead task + 2 open plan entries
    expect(s1.activity.overdueTasks).toBe(2);   // 1 lead task + 1 dated open plan entry
    expect(s1.activity.meetingsDone).toBe(1);   // the done MEETING plan entry

    // Another tenant counts none of it.
    const other = await adminSetup();
    const s2 = await getDashboardStats(testPrisma, other.user, range);
    expect(s2.activity.openTasks).toBe(0);
    expect(s2.activity.overdueTasks).toBe(0);
  });

  it("a MEMBER's plan entries are counted for them and not for a teammate", async () => {
    const { team, admin, user } = await adminSetup();
    const m1 = await makeUser("MEMBER", team);
    const m2 = await makeUser("MEMBER", team);
    const base = { companyId: team.companyId, teamId: team.id };
    await testPrisma.planEntry.create({ data: { ...base, ownerId: m1.id, title: "m1 plan" } });
    await testPrisma.planEntry.create({ data: { ...base, ownerId: m2.id, title: "m2 plan" } });

    expect((await getDashboardStats(testPrisma, su(m1), range)).activity.openTasks).toBe(1);
    expect((await getDashboardStats(testPrisma, su(m2), range)).activity.openTasks).toBe(1);
    // The team admin sees the team: both. (admin is unused otherwise; the helper creates it.)
    expect(admin.teamId).toBe(team.id);
    expect((await getDashboardStats(testPrisma, user, range)).activity.openTasks).toBe(2);
  });

  describe("openLeadsByStage", () => {
    const mkStage = (team: Team, name: string, order: number, type: "OPEN" | "WON" | "LOST" = "OPEN") =>
      testPrisma.stage.create({ data: { companyId: team.companyId, teamId: team.id, name, order, type } });
    const stageIdOf = (href: string) => new URL(href, "http://x").searchParams.get("stageId")!;

    it("lists every OPEN stage in board order, empty ones included, under the tenant's own names", async () => {
      const { team, admin, user } = await adminSetup();
      const member = await makeUser("MEMBER", team);
      // Created out of order, so insertion order cannot pass for board order.
      const won = await mkStage(team, "Signed", 3, "WON");
      const last = await mkStage(team, "Haggling", 2);
      const first = await mkStage(team, "Fresh", 0);
      const empty = await mkStage(team, "Rang them", 1);
      await mkStage(team, "Gone", 4, "LOST");
      // Never in a tile: the org template, and a sibling team's pipeline.
      await testPrisma.stage.create({ data: { companyId: team.companyId, teamId: null, name: "Template", order: 0, type: "OPEN" } });
      await mkStage(await makeTeam({ companyId: team.companyId }), "Sibling", 0);
      await makeLead(team, admin, first.id, "a1");
      await makeLead(team, member, first.id, "m1");
      await makeLead(team, admin, last.id, "a2");
      await makeLead(team, admin, won.id, "w", { wonAt: new Date("2026-07-05T00:00:00Z") });

      const a = await getDashboardStats(testPrisma, user, range);
      expect(a.sales.openLeadsByStage).toEqual([
        { stageId: first.id, name: "Fresh", count: 2, href: `${a.links.openLeads}&stageId=${first.id}` },
        { stageId: empty.id, name: "Rang them", count: 0, href: `${a.links.openLeads}&stageId=${empty.id}` },
        { stageId: last.id, name: "Haggling", count: 1, href: `${a.links.openLeads}&stageId=${last.id}` },
      ]);
      expect(a.sales.openLeads).toBe(3);

      // A MEMBER: same stages, own leads only, and the link keeps `mine=1`.
      const m = await getDashboardStats(testPrisma, su(member), range);
      expect(m.sales.openLeadsByStage.map((s) => s.count)).toEqual([1, 0, 0]);
      expect(m.sales.openLeadsByStage[0].href).toBe(`/crm/list?status=open&mine=1&stageId=${first.id}`);
      const opened = await listLeadCards(testPrisma, su(member), { status: "open", mine: true, stageId: stageIdOf(m.sales.openLeadsByStage[0].href) });
      expect(opened).toHaveLength(1);
    });

    it("a SUPER ADMIN over several teams gets each team's stages, labelled by team, summing to the total", async () => {
      const { team, admin } = await adminSetup();
      const sib = await makeTeam({ companyId: team.companyId });
      const sibAdmin = await makeUser("COMPANY_ADMIN", sib);
      const a = await mkStage(team, "New", 0);
      const b = await mkStage(sib, "New", 0);
      await makeLead(team, admin, a.id, "1");
      await makeLead(sib, sibAdmin, b.id, "2");
      await makeLead(sib, sibAdmin, b.id, "3");
      const s = await getDashboardStats(testPrisma, { ...su(await makeUser("SUPER_ADMIN")), companyId: team.companyId }, range);
      const by = new Map(s.sales.openLeadsByStage.map((x) => [x.stageId, x]));
      expect(by.get(a.id)).toMatchObject({ name: `${team.name} · New`, count: 1 });
      expect(by.get(b.id)).toMatchObject({ name: `${sib.name} · New`, count: 2 });
      expect(s.sales.openLeadsByStage.reduce((n, x) => n + x.count, 0)).toBe(s.sales.openLeads);
    });
  });

  // The same period must read the same on all three surfaces, with each kind of building present.
  it("Collected/Transferred/Owed agree across the dashboard, the report and the Settlements page", async () => {
    const { team, admin, user, mk } = await adminSetup();
    const mkWith = async (name: string, key: string, data: object, transfer: number) => {
      const a = await mk(name, key);
      await testPrisma.account.update({ where: { id: a.id }, data });
      await testPrisma.settlementEntry.create({
        data: { companyId: team.companyId, accountId: a.id, type: "TRANSFER", amount: transfer, method: "CASH", occurredAt: new Date("2026-07-10T00:00:00Z"), createdById: admin.id },
      });
      return a;
    };
    await mkWith("Collecting", "k-yes", {}, 40);
    await mkWith("Offline", "k-off", { takesOnlinePayments: false }, 30);
    await mk("Self", "k-self").then((a) => testPrisma.account.update({ where: { id: a.id }, data: { collectionMode: "SELF" } }));
    const self = await testPrisma.account.findFirstOrThrow({ where: { name: "Self" } });
    const card: Record<string, number> = { "k-yes": 100, "k-off": 7, "k-self": 500 };
    vi.mocked(fetchPartnerStats).mockImplementation(async (o) =>
      makePartnerStats({ amount_by_card: card[o.partner] }));

    const page = await listCompanySettlements(testPrisma, user, inclusiveEnd(range), { collectingOnly: true });
    const dash = withMoney(await getDashboardStats(testPrisma, user, range), hasFinance, "dashboard");
    const full = await getReport(testPrisma, user, { range, label: "July" });
    const report = withMoney(full.kpis, hasFinance, "report KPIs");
    const want = { collected: 100, transferred: 40, owed: 60 };
    expect(page.totals).toMatchObject(want);
    expect(dash.finance).toMatchObject(want);
    expect(report.finance).toMatchObject(want);
    // ...without losing the self-collecting base, which the `collectingOnly` option would zero.
    expect(dash.finance.selfCollected).toBe(500);
    const row = full.partnerRows.find((r) => r.accountId === self.id)!;
    expect(row.collected).toBe(500);
  });

  it("wonInPeriod counts on wonAt, not updatedAt: editing an old won lead does not re-count it", async () => {
    const { team, admin, user } = await adminSetup();
    const { won } = await makeStages(team);
    await makeLead(team, admin, won.id, "won in range", { wonAt: new Date("2026-07-15T00:00:00Z") });
    const old = await makeLead(team, admin, won.id, "won long ago", { wonAt: new Date("2026-01-10T00:00:00Z") });
    await makeLead(team, admin, won.id, "won later", { wonAt: new Date("2026-09-01T00:00:00Z") });
    await makeLead(team, admin, won.id, "legacy, no wonAt");
    // An edit bumps @updatedAt to the test-run date; the old logic would have keyed on that.
    await testPrisma.lead.update({ where: { id: old.id }, data: { contactName: "edited" } });

    const s = await getDashboardStats(testPrisma, user, range);
    expect(s.sales.wonInPeriod).toBe(1);
  });

  it("wonInPeriod ignores a lead with wonAt in range that is no longer in a WON stage", async () => {
    const { team, admin, user } = await adminSetup();
    const { open } = await makeStages(team);
    await makeLead(team, admin, open.id, "reopened", { wonAt: new Date("2026-07-15T00:00:00Z") });
    const s = await getDashboardStats(testPrisma, user, range);
    expect(s.sales.wonInPeriod).toBe(0);
  });

  it("member sees only their own leads/accounts; team admin the team; never a sibling team", async () => {
    const { team, user: adminUser } = await adminSetup();
    const member = await makeUser("MEMBER", team);
    const mate = await makeUser("MEMBER", team);
    const { open, won } = await makeStages(team);
    await makeLead(team, member, open.id, "mine");
    await makeLead(team, mate, open.id, "mates");
    await makeLead(team, member, won.id, "mine won", { wonAt: new Date("2026-07-05T00:00:00Z") });
    await makeLead(team, mate, won.id, "mates won", { wonAt: new Date("2026-07-06T00:00:00Z") });
    const myAcc = await makeAccount(team, member, "MyAcc");
    const mateAcc = await makeAccount(team, mate, "MateAcc");
    const inRange = new Date("2026-07-10T10:00:00Z");
    const c = team.companyId;
    await testPrisma.accountActivity.create({ data: { companyId: c, accountId: myAcc.id, kind: "MEETING", body: "m", occurredAt: inRange } });
    await testPrisma.accountActivity.create({ data: { companyId: c, accountId: mateAcc.id, kind: "MEETING", body: "m", occurredAt: inRange } });
    await testPrisma.accountTask.create({ data: { companyId: c, accountId: myAcc.id, title: "t" } });
    await testPrisma.accountTask.create({ data: { companyId: c, accountId: mateAcc.id, title: "t" } });
    // a sibling team's data in the same company
    const sib = await makeTeam({ companyId: c });
    const sibAdmin = await makeUser("COMPANY_ADMIN", sib);
    const sibStages = await makeStages(sib);
    await makeLead(sib, sibAdmin, sibStages.open.id, "sibling lead");
    await makeAccount(sib, sibAdmin, "SibAcc");

    const m = await getDashboardStats(testPrisma, su(member), range);
    expect(m.sales).toMatchObject({ openLeads: 1, wonInPeriod: 1 });
    expect(m.partners.accounts).toBe(1);
    expect(m.activity.meetingsDone).toBe(1);
    expect(m.activity.openTasks).toBe(1);

    const a = await getDashboardStats(testPrisma, adminUser, range);
    expect(a.sales).toMatchObject({ openLeads: 2, wonInPeriod: 2 });
    expect(a.partners.accounts).toBe(2);
    expect(a.activity.meetingsDone).toBe(2);
    expect(a.activity.openTasks).toBe(2);
  });

  it("aggregates live partner totals (engaged users, payments amount) across configured accounts, skipping unconfigured ones", async () => {
    const slug = `dash-agg-${Date.now()}-${Math.random()}`;
    const { user, mk } = await adminSetup();
    await mk("Partner One", `${slug}-p1`);
    await mk("Partner Two", `${slug}-p2`);
    await mk("Not Linked"); // no partner key

    vi.mocked(fetchPartnerStats).mockImplementation(async ({ partner }) => {
      if (partner === `${slug}-p1`) {
        return makePartnerStats({ partner, total_users: 5, active_users: 4, logged_in_users: 3, engaged_users: 1, total_payments_amount: 20 });
      }
      if (partner === `${slug}-p2`) {
        return makePartnerStats({ partner, total_users: 2, active_users: 2, logged_in_users: 1, engaged_users: 1, total_payments_amount: 15 });
      }
      throw new Error(`unexpected partner key: ${partner}`);
    });

    const s = withMoney(await getDashboardStats(testPrisma, user, range), hasFinance, "dashboard stats");
    expect(s.partners.engagedUsers).toBe(2);
    expect(s.partners.paymentsAmount).toBe(35);
    expect(s.partners.appUsers).toBe(7);
    expect(s.partners.activeAppUsers).toBe(4); // logged_in_users (3+1), not active_users (4+2)
    // "accounts" stays a plain in-scope Account count (all 3, configured or not) — it's
    // CRM data, not partner-app data, so it isn't sourced from the live fan-out.
    expect(s.partners.accounts).toBe(3);
    expect(fetchPartnerStats).toHaveBeenCalledWith(expect.objectContaining({ partner: `${slug}-p1` }));
  });

  it("sums live app-install counts (iOS/Android split) for the selected range across configured accounts", async () => {
    const slug = `dash-installs-${Date.now()}-${Math.random()}`;
    const { user, mk } = await adminSetup();
    await mk("Acc", `${slug}-p1`);

    vi.mocked(fetchPartnerStats).mockResolvedValue(
      makePartnerStats({ partner: `${slug}-p1`, total_installations: 3, ios_installations: 2, android_installations: 1 }),
    );

    const s = await getDashboardStats(testPrisma, user, range);
    expect(s.partners.appInstalls).toBe(3);
    expect(s.partners.installsIos).toBe(2);
    expect(s.partners.installsAndroid).toBe(1);
  });

  it("isolates one account's failure from the rest instead of failing the whole dashboard", async () => {
    const slug = `dash-fail-${Date.now()}-${Math.random()}`;
    const { user, mk } = await adminSetup();
    await mk("OK", `${slug}-ok`);
    await mk("Broken", `${slug}-broken`);

    vi.mocked(fetchPartnerStats).mockImplementation(async ({ partner }) => {
      if (partner === `${slug}-ok`) return makePartnerStats({ partner, total_payments_amount: 42 });
      throw new Error("boom");
    });

    const s = withMoney(await getDashboardStats(testPrisma, user, range), hasFinance, "dashboard stats");
    expect(s.partners.paymentsAmount).toBe(42);
  });

  // ============================================================================================
  // THE TWO FAN-OUTS MUST NAME THE SAME CALENDAR DAYS, AND THEY MUST BE THE PERIOD'S OWN.
  //
  // getDashboardStats fans out twice over the same accounts: getCompanyAnalytics for the partner
  // KPIs, and listCompanySettlements for the three cash figures. They take OPPOSITE conventions --
  // `range.to` is the EXCLUSIVE next Baku midnight, a SettlementPeriod's `to` is INCLUSIVE and is
  // turned into a calendar date by `isoDate` -- so passing the range through unconverted made the
  // settlements call ask for ONE EXTRA DAY: July's Collected swallowed 1 August's card payments,
  // inflating Owed, and the same money was counted again in August.
  //
  // Asserted over EVERY call rather than "at least one matching call", which is what let this
  // through in reports.test.ts: the correct analytics call satisfied the matcher while the wrong
  // settlements call sat beside it unexamined.
  // ============================================================================================
  it("sends the period's own Baku days to EVERY partner fan-out, never one extra", async () => {
    const { user, mk } = await adminSetup();
    await mk("Inclusive", "incl-p1");
    vi.mocked(fetchPartnerStats).mockResolvedValue(makePartnerStats({ partner: "incl-p1" }));
    // Half-open Baku July 2026, exactly as resolvePeriod({ type: "MONTH" }) returns it.
    const bakuJuly = { from: new Date("2026-06-30T20:00:00Z"), to: new Date("2026-07-31T20:00:00Z") };

    await getDashboardStats(testPrisma, user, bakuJuly);

    const calls = vi.mocked(fetchPartnerStats).mock.calls;
    expect(calls.length).toBeGreaterThanOrEqual(2); // analytics + settlement roll-up
    for (const [args] of calls) {
      expect({ dateFrom: args.dateFrom, dateTo: args.dateTo }).toEqual({
        dateFrom: "2026-07-01",
        dateTo: "2026-07-31",
      });
    }
  });

  // ============================================================================================
  // THE "Won this period" TILE AND THE PAGE IT OPENS MUST AGREE.
  //
  // `wonInPeriod` counts `wonAt` in `[from, to)`. The link was `/crm/list?status=won&<scope>` with
  // no date filter, and listLeadCards had none to offer — so a tile reading 3 opened a list of
  // every lead the team had EVER won. This test follows the link the tile actually carries and
  // counts the rows at the other end.
  // ============================================================================================
  it('the "Won this period" link opens exactly the rows the tile counted', async () => {
    const { team, admin, user } = await adminSetup();
    const { won } = await makeStages(team);
    // Half-open Baku July 2026, as resolvePeriod({ type: "MONTH" }) returns it.
    const bakuJuly = { from: new Date("2026-06-30T20:00:00Z"), to: new Date("2026-07-31T20:00:00Z") };
    await makeLead(team, admin, won.id, "in-first", { wonAt: new Date("2026-07-05T09:00:00Z") });
    await makeLead(team, admin, won.id, "in-last-ms", { wonAt: new Date(bakuJuly.to.getTime() - 1) });
    await makeLead(team, admin, won.id, "one-ms-before", { wonAt: new Date(bakuJuly.from.getTime() - 1) });
    // Exactly at the EXCLUSIVE end: next period's, for the tile and the list alike.
    await makeLead(team, admin, won.id, "at-the-end", { wonAt: bakuJuly.to });

    const s = await getDashboardStats(testPrisma, user, bakuJuly);
    expect(s.sales.wonInPeriod).toBe(2);

    const q = new URLSearchParams(s.links.won.split("?")[1]);
    expect(q.get("status")).toBe("won");
    // INCLUSIVE Baku calendar days, the vocabulary resolvePeriod's CUSTOM branch takes back.
    expect(q.get("wonFrom")).toBe("2026-07-01");
    expect(q.get("wonTo")).toBe("2026-07-31");

    const window = resolveWonWindow(q.get("wonFrom") ?? undefined, q.get("wonTo") ?? undefined);
    expect(window).toEqual(bakuJuly); // the link round-trips to the SAME instants
    const listed = await listLeadCards(testPrisma, user, {
      status: "won",
      teamId: q.get("teamId") ?? undefined,
      wonFrom: window!.from,
      wonTo: window!.to,
    });
    expect(listed.length).toBe(s.sales.wonInPeriod);

    // And the filter is what makes them agree: drop it and the destination over-reports, which is
    // the bug this test exists to keep out.
    const unfiltered = await listLeadCards(testPrisma, user, { status: "won", teamId: q.get("teamId") ?? undefined });
    expect(unfiltered.length).toBe(4);
  });

  // ============================================================================================
  // BUG A -- OVERDUE IS MEASURED AGAINST `now`, NEVER AGAINST THE PERIOD END.
  //
  // The old test was `dueDate < range.to`. With the period selector on a month, `range.to` is the
  // END of that month, so a task due next week was reported OVERDUE and a past period reported
  // almost none of the real backlog. Open and overdue describe CURRENT STATE and must not move
  // when the period selector moves.
  // ============================================================================================
  describe("open/overdue are current state, not a window", () => {
    // Three wildly different windows. The open/overdue pair must be IDENTICAL in all three.
    const PAST = { from: new Date("2026-01-01T00:00:00Z"), to: new Date("2026-02-01T00:00:00Z") };
    const WIDE = { from: new Date("2020-01-01T00:00:00Z"), to: new Date("2030-01-01T00:00:00Z") };
    const FUTURE = { from: new Date("2029-01-01T00:00:00Z"), to: new Date("2029-02-01T00:00:00Z") };

    async function fixture() {
      const { team, admin, user } = await adminSetup();
      const { open } = await makeStages(team);
      const lead = await makeLead(team, admin, open.id, "L");
      const c = team.companyId;
      const base = { companyId: c, teamId: team.id, ownerId: admin.id };
      // PAST -> overdue.
      await testPrisma.task.create({ data: { companyId: c, leadId: lead.id, title: "late", dueDate: new Date("2026-07-02T00:00:00Z") } });
      // LATER TODAY (one hour out) -> open, NOT overdue. The old `< range.to` test called this
      // overdue for any period ending after today, which is the single most visible symptom.
      await testPrisma.task.create({ data: { companyId: c, leadId: lead.id, title: "in an hour", dueDate: new Date(Date.now() + 36e5) } });
      // Well in the FUTURE -> open, not overdue.
      await testPrisma.planEntry.create({ data: { ...base, title: "next year", dueDate: new Date("2029-06-01T00:00:00Z") } });
      // Undated -> open, never overdue (`dueDate: { lt: now }` excludes nulls).
      await testPrisma.planEntry.create({ data: { ...base, title: "undated" } });
      return user;
    }

    it("counts the same open/overdue whichever period is selected", async () => {
      const user = await fixture();
      const [past, wide, future] = await Promise.all([
        getDashboardStats(testPrisma, user, PAST),
        getDashboardStats(testPrisma, user, WIDE),
        getDashboardStats(testPrisma, user, FUTURE),
      ]);
      // 4 open rows, exactly 1 of them actually in the past.
      for (const s of [past, wide, future]) {
        expect(s.activity.openTasks).toBe(4);
        expect(s.activity.overdueTasks).toBe(1);
      }
    });

    it("a task due later TODAY is open but not overdue", async () => {
      const user = await fixture();
      const s = await getDashboardStats(testPrisma, user, WIDE);
      // The hour-from-now task and the next-year entry are both open and neither is late.
      expect(s.activity.overdueTasks).toBe(1);
      const late = (await getOpenWork(testPrisma, user, "team")).filter(
        (t) => t.dueDate && t.dueDate < new Date(),
      );
      expect(late.map((t) => t.title)).toEqual(["late"]);
    });
  });

  // ============================================================================================
  // BUG B -- THE TILE AND THE LIST ARE ONE QUERY. If these ever disagree, the dashboard is lying
  // about a page the user can open and count by hand.
  // ============================================================================================
  describe("openTasks equals getOpenWork's row count", () => {
    async function populated() {
      const team = await makeTeam();
      // DISTINCT NAMES, deliberately: makeUser defaults every user to "Test User", which would
      // make the assigneeName assertions below pass no matter which person was resolved.
      const admin = await makeUser("COMPANY_ADMIN", team, { name: "Admin Ada" });
      const me = await makeUser("MEMBER", team, { name: "Member Mo" });
      const mate = await makeUser("MEMBER", team, { name: "Mate Max" });
      const { open } = await makeStages(team);
      const c = team.companyId;
      const myLead = await makeLead(team, me, open.id, "mine");
      const mateLead = await makeLead(team, mate, open.id, "mates");
      const myAcc = await makeAccount(team, me, "MyAcc");
      const plan = { companyId: c, teamId: team.id };
      await testPrisma.task.create({ data: { companyId: c, leadId: myLead.id, title: "unassigned on mine" } });
      // DELEGATED AWAY on my own lead: the dashboard used to count this for ME even though /work
      // (correctly) does not list it.
      await testPrisma.task.create({ data: { companyId: c, leadId: myLead.id, title: "delegated to mate", assigneeId: mate.id } });
      await testPrisma.task.create({ data: { companyId: c, leadId: mateLead.id, title: "mates own" } });
      await testPrisma.accountTask.create({ data: { companyId: c, accountId: myAcc.id, title: "acct task" } });
      await testPrisma.planEntry.create({ data: { ...plan, ownerId: me.id, title: "my plan" } });
      // MY OWN PLAN ENTRY, DELEGATED AWAY. The dashboard used to count PlanEntry from the SCOPE
      // ALONE (no ownership arms), so for a member this landed in "Open tasks" while /work -- which
      // applies "assigned to me, or unassigned on something I own" -- correctly left it out.
      await testPrisma.planEntry.create({ data: { ...plan, ownerId: me.id, title: "my plan, delegated", assigneeId: mate.id } });
      // AN ADMIN'S OWN ENTRY, ASSIGNED TO ME. A MEMBER'S PlanEntry scope is `ownerId: me`
      // (leadScopeWhere), so this is OUT OF SCOPE for the member and must stay out: widening to
      // reach it is precisely the fail-open shape scope.ts warns about. The point here is that the
      // TILE AND THE LIST AGREE about excluding it -- which they do, because they are one query.
      await testPrisma.planEntry.create({ data: { ...plan, ownerId: admin.id, title: "admin assigned to me", assigneeId: me.id } });
      return { team, admin, me, mate };
    }

    async function assertAgrees(user: Parameters<typeof getOpenWork>[1], who: "me" | "team") {
      const [stats, rows] = await Promise.all([
        getDashboardStats(testPrisma, user, range),
        getOpenWork(testPrisma, user, who),
      ]);
      expect(stats.activity.openTasks).toBe(rows.length);
      return rows;
    }

    it("agrees for a MEMBER, and the member's number excludes a colleague's rows", async () => {
      const { me, mate } = await populated();
      const rows = await assertAgrees(su(me), "me");
      expect(rows.map((r) => r.title).sort()).toEqual(
        ["acct task", "my plan", "unassigned on mine"],
      );
      // THE LEAK TEST: never a colleague's own row, never one of mine delegated to them, and never
      // one outside my scope even though it names me as the assignee.
      for (const excluded of ["mates own", "delegated to mate", "my plan, delegated", "admin assigned to me"]) {
        expect(rows.map((r) => r.title)).not.toContain(excluded);
      }
      // The mate's own numbers reconcile too, and hold only what is theirs. Note what is NOT
      // there: "delegated to mate" sits on a lead the mate cannot see, so the assignment alone
      // does not surface it (the title-level leak documented in work.ts). It belongs to nobody's
      // "me" view and shows up only in the admin's team view below -- and, crucially, the tile
      // agrees with the list in every one of those cases.
      const mateRows = await assertAgrees(su(mate), "me");
      expect(mateRows.map((r) => r.title).sort()).toEqual(["mates own"]);
    });

    it("agrees for a TEAM ADMIN, whose tiles count the whole team", async () => {
      const { admin } = await populated();
      const rows = await assertAgrees(su(admin), "team");
      // Every open row in the team, regardless of who owns or holds it — including the two that
      // no individual's "me" view shows.
      expect(rows.length).toBe(7);
    });

    it("agrees for a SUPER ADMIN given a company context, across both teams", async () => {
      const { team } = await populated();
      // A second team in the SAME company, with one open row of its own.
      const sib = await makeTeam({ companyId: team.companyId });
      const sibAdmin = await makeUser("COMPANY_ADMIN", sib);
      await testPrisma.planEntry.create({
        data: { companyId: sib.companyId, teamId: sib.id, ownerId: sibAdmin.id, title: "sib plan" },
      });
      const sa = await makeUser("SUPER_ADMIN");
      // A SUPER_ADMIN has companyId null in the model; scope reads require an explicit company.
      const user = { ...su(sa), companyId: team.companyId };
      const rows = await assertAgrees(user, "team");
      expect(rows.length).toBe(8);
      expect(rows.map((r) => r.title)).toContain("sib plan");
    });

    it("assigneeName is the assignee, falling back to the parent record's owner when unassigned", async () => {
      const { admin } = await populated();
      const rows = await getOpenWork(testPrisma, su(admin), "team");
      const byTitle = new Map(rows.map((r) => [r.title, r.assigneeName]));
      // --- FALLBACK: no assignee, so the parent record's owner, one per parent type. ---
      expect(byTitle.get("unassigned on mine")).toBe("Member Mo");      // the LEAD's owner
      expect(byTitle.get("acct task")).toBe("Member Mo");               // the ACCOUNT's manager
      expect(byTitle.get("my plan")).toBe("Member Mo");                 // the PlanEntry's owner
      // --- ASSIGNEE WINS over the owner, again across the parent types. ---
      expect(byTitle.get("delegated to mate")).toBe("Mate Max");        // lead owned by Member Mo
      expect(byTitle.get("my plan, delegated")).toBe("Mate Max");       // entry owned by Member Mo
      expect(byTitle.get("admin assigned to me")).toBe("Member Mo");    // entry owned by Admin Ada
      // Never null or empty.
      expect(rows.every((r) => typeof r.assigneeName === "string" && r.assigneeName.length > 0)).toBe(true);
    });

    it("resolves every assignee name in ONE user query, not one per row", async () => {
      const { admin } = await populated();
      const spy = vi.spyOn(testPrisma.user, "findMany");
      try {
        await getOpenWork(testPrisma, su(admin), "team");
        // Three delegated rows across three tables -> still a single batched lookup.
        expect(spy).toHaveBeenCalledTimes(1);
      } finally {
        spy.mockRestore();
      }
    });
  });

  // ============================================================================================
  // BUG C -- FOUR MEETING SOURCES, EACH COUNTED EXACTLY ONCE.
  // ============================================================================================
  describe("meetingsDone", () => {
    const inRange = new Date("2026-07-10T10:00:00Z");
    const outOfRange = new Date("2026-08-10T10:00:00Z");

    it("counts all four sources, once each, and only inside the period", async () => {
      const { team, admin, user } = await adminSetup();
      const { open } = await makeStages(team);
      const lead = await makeLead(team, admin, open.id, "L");
      const acc = await makeAccount(team, admin, "A");
      const c = team.companyId;
      const plan = { companyId: c, teamId: team.id, ownerId: admin.id };

      // 1. Activity on a LEAD.
      await testPrisma.activity.create({ data: { companyId: c, leadId: lead.id, kind: "MEETING", body: "lead meeting", occurredAt: inRange } });
      await testPrisma.activity.create({ data: { companyId: c, leadId: lead.id, kind: "MEETING", body: "out of period", occurredAt: outOfRange } });
      await testPrisma.activity.create({ data: { companyId: c, leadId: lead.id, kind: "CALL", body: "not a meeting", occurredAt: inRange } });
      // 2. AccountActivity on an ACCOUNT.
      await testPrisma.accountActivity.create({ data: { companyId: c, accountId: acc.id, kind: "MEETING", body: "acct meeting", occurredAt: inRange } });
      await testPrisma.accountActivity.create({ data: { companyId: c, accountId: acc.id, kind: "MEETING", body: "out", occurredAt: outOfRange } });
      // 3. Free-standing PlanEntry MEETING, done: counted by `completedAt`, whatever its dueDate says.
      await testPrisma.planEntry.create({ data: { ...plan, title: "plan meeting", kind: "MEETING", done: true, dueDate: outOfRange, completedAt: inRange } });
      await testPrisma.planEntry.create({ data: { ...plan, title: "still open", kind: "MEETING", done: false, dueDate: inRange } });
      await testPrisma.planEntry.create({ data: { ...plan, title: "done task not meeting", kind: "TASK", done: true, dueDate: inRange, completedAt: inRange } });
      await testPrisma.planEntry.create({ data: { ...plan, title: "done, no date", kind: "MEETING", done: true } });
      await testPrisma.planEntry.create({ data: { ...plan, title: "due in period, done after it", kind: "MEETING", done: true, dueDate: inRange, completedAt: outOfRange } });
      // 4. Building-register VISIT.
      const prospect = await testPrisma.prospect.create({
        data: { ...plan, area: "Bayil", areaKey: "bayil", buildingName: `B-${uniq()}`, buildingKey: buildingKey(`B-${uniq()}`) },
      });
      await testPrisma.prospectAttempt.create({ data: { companyId: c, prospectId: prospect.id, authorId: admin.id, channel: "VISIT", outcome: "REACHED", occurredAt: inRange } });
      await testPrisma.prospectAttempt.create({ data: { companyId: c, prospectId: prospect.id, authorId: admin.id, channel: "CALL", outcome: "NO_ANSWER", occurredAt: inRange } });
      await testPrisma.prospectAttempt.create({ data: { companyId: c, prospectId: prospect.id, authorId: admin.id, channel: "VISIT", outcome: "REACHED", occurredAt: outOfRange } });

      const s = await getDashboardStats(testPrisma, user, range);
      // Exactly one from each of the four sources.
      expect(s.activity.meetingsDone).toBe(4);
    });

    // Through the real tick: planned for July, ticked today, so it is today's meeting and not July's.
    it("a planner meeting counts when it was ticked, not when it was due, and un-ticking uncounts it", async () => {
      const { team, admin, user } = await adminSetup();
      const e = await testPrisma.planEntry.create({
        data: { companyId: team.companyId, teamId: team.id, ownerId: admin.id, title: "Monday meeting", kind: "MEETING", dueDate: inRange },
      });
      const today = { from: new Date(Date.now() - 36e5), to: new Date(Date.now() + 36e5) };
      const held = async (r: typeof range) => (await getDashboardStats(testPrisma, user, r)).activity.meetingsDone;
      await togglePlanEntry(testPrisma, user, e.id, true);
      expect([await held(range), await held(today)]).toEqual([0, 1]);
      await togglePlanEntry(testPrisma, user, e.id, false);
      expect([await held(range), await held(today)]).toEqual([0, 0]);
    });

    // THE ONE PLACE A DUPLICATE WAS PLAUSIBLE. promoteProspect (prospects.ts STEP 4b) copies every
    // ProspectAttempt into the promoted lead's Activity log, carrying `occurredAt` across — so a
    // promoted building's visits really do exist in BOTH tables. They are still counted once only
    // because activityFromAttempt maps a VISIT to kind NOTE (ActivityKind has no VISIT member).
    // If that mapping ever becomes MEETING, this sum double-counts and this test fails.
    it("a promoted prospect's visit counts once — promoteProspect drives the copy", async () => {
      const { team, admin, user } = await adminSetup();
      const c = team.companyId;
      // promoteProspect lands the lead in the team's lowest-order OPEN stage flagged
      // `requiresContact`, so the fixture has to provide one.
      await testPrisma.stage.create({
        data: { companyId: c, teamId: team.id, name: "Contacted", order: 0, type: "OPEN", requiresContact: true },
      });
      const name = `P-${uniq()}`;
      const prospect = await testPrisma.prospect.create({
        data: {
          companyId: c, teamId: team.id, ownerId: admin.id,
          area: "Bayil", areaKey: "bayil", buildingName: name, buildingKey: buildingKey(name),
          // Promotion refuses a building with no contact details, so the register row carries them.
          contactName: "C", phone: "+994500000000",
        },
      });
      await testPrisma.prospectAttempt.create({
        data: { companyId: c, prospectId: prospect.id, authorId: admin.id, channel: "VISIT", outcome: "REACHED", occurredAt: inRange },
      });

      // THE REAL CALL. The previous version of this test HAND-WROTE the copied activity with
      // `kind: "NOTE"` and then claimed it would fail if the mapping became MEETING — it would
      // not have, because the test itself was the thing writing NOTE. Driving promoteProspect
      // means activityFromAttempt's VISIT -> NOTE mapping (prospects.ts) is what the assertion
      // below actually depends on: flip it to MEETING and `meetingsDone` becomes 2.
      const { leadId } = await promoteProspect(testPrisma, user, prospect.id, {
        kind: "CALL", title: "follow up", dueAt: new Date("2026-07-20T09:00:00Z"),
      });

      // The copy exists, carries the attempt's instant, and is NOT a MEETING.
      const copies = await testPrisma.activity.findMany({ where: { leadId }, select: { kind: true, occurredAt: true } });
      expect(copies).toEqual([{ kind: "NOTE", occurredAt: inRange }]);

      const s = await getDashboardStats(testPrisma, user, range);
      // The ProspectAttempt VISIT, counted once — not twice with its own Activity copy.
      expect(s.activity.meetingsDone).toBe(1);
    });

    it("excludes a record timestamped exactly at the exclusive period end", async () => {
      const { team, admin, user } = await adminSetup();
      const { open } = await makeStages(team);
      const lead = await makeLead(team, admin, open.id, "L");
      // `range.to` is the EXCLUSIVE end of the period (the next Baku midnight). A meeting at that
      // exact instant belongs to the NEXT period, not this one.
      const edge = { from: new Date("2026-07-01T00:00:00Z"), to: new Date("2026-08-01T00:00:00Z") };
      await testPrisma.activity.create({ data: { companyId: team.companyId, leadId: lead.id, kind: "MEETING", body: "at the boundary", occurredAt: edge.to } });
      await testPrisma.activity.create({ data: { companyId: team.companyId, leadId: lead.id, kind: "MEETING", body: "one ms earlier", occurredAt: new Date(edge.to.getTime() - 1) } });
      expect((await getDashboardStats(testPrisma, user, edge)).activity.meetingsDone).toBe(1);
    });
  });

  // ============================================================================================
  // BUG D -- the "Partner accounts" tile is LIVE buildings, not every row ever created.
  // ============================================================================================
  it("counts ACTIVE + AT_RISK as partner accounts, keeping the full total as a hint", async () => {
    const { team, admin, user } = await adminSetup();
    for (const status of ["ACTIVE", "ACTIVE", "AT_RISK", "DEMO", "CHURNED"] as const) {
      const a = await makeAccount(team, admin, `Acc-${status}-${uniq()}`);
      await testPrisma.account.update({
        where: { id: a.id },
        // DEMO carries a CHECK constraint requiring a coherent trial window
        // (Account_demo_trial_dates_check), so a DEMO row cannot be written without one.
        data: status === "DEMO"
          ? { status, trialStartsAt: new Date("2026-07-01T00:00:00Z"), trialEndsAt: new Date("2026-07-31T00:00:00Z") }
          : { status },
      });
    }
    const s = await getDashboardStats(testPrisma, user, range);
    // AT_RISK is a health flag on a paying customer, not a termination: it is live. DEMO never
    // went live and CHURNED no longer is. Same definition as the ACTIVE_BUILDINGS OKR metric.
    expect(s.partners.accounts).toBe(3);
    expect(s.partners.activeAccounts).toBe(2);
    expect(s.partners.allAccounts).toBe(5);
  });

  // ============================================================================================
  // TILE LINKS -- computed server-side, so each tile opens a page whose rows equal its number.
  // ============================================================================================
  describe("tile links", () => {
    // `range` here is deliberately NOT a Baku-aligned month (it ends 2026-07-31T23:59:59Z, i.e.
    // 03:59 Baku on 1 August), so the inclusive last Baku DAY of it really is 1 August. These
    // expectations therefore also pin that the conversion is done in BAKU and off the EXCLUSIVE
    // end, not by printing `range.to`'s UTC date.
    const WON_PERIOD = "wonFrom=2026-07-01&wonTo=2026-08-01";

    it("a MEMBER's links pin the list to their own rows and /work to their own work", async () => {
      const { team } = await adminSetup();
      const member = await makeUser("MEMBER", team);
      const s = await getDashboardStats(testPrisma, su(member), range);
      expect(s.links).toEqual({
        openLeads: "/crm/list?status=open&mine=1",
        won: `/crm/list?status=won&mine=1&${WON_PERIOD}`,
        tasks: `/work?view=tasks&range=all&status=open&person=${member.id}`,
      });
    });

    it("a TEAM ADMIN's links carry their team, and the tasks tile opens the TEAM view", async () => {
      const { team, user } = await adminSetup();
      const s = await getDashboardStats(testPrisma, user, range);
      expect(s.links).toEqual({
        openLeads: `/crm/list?status=open&teamId=${team.id}`,
        won: `/crm/list?status=won&teamId=${team.id}&${WON_PERIOD}`,
        tasks: "/work?view=tasks&range=all&status=open",
      });
      // Never `mine=1` for an admin: the tiles count the team, so the list must not be narrowed.
      expect(s.links.openLeads).not.toContain("mine=1");
    });

    it("a SUPER ADMIN's links carry all teams", async () => {
      const { team } = await adminSetup();
      const sa = await makeUser("SUPER_ADMIN");
      const s = await getDashboardStats(testPrisma, { ...su(sa), companyId: team.companyId }, range);
      expect(s.links).toEqual({
        openLeads: "/crm/list?status=open&teamId=all",
        won: `/crm/list?status=won&teamId=all&${WON_PERIOD}`,
        tasks: "/work?view=tasks&range=all&status=open",
      });
    });
  });
});
