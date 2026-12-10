import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from "vitest";
import { testPrisma, resetDb } from "@/test/db";
import { withMoney, paymentRowsOf } from "@/test/narrow-money";
import { getReport, toCsv, reportHasMoney } from "./reports";
import { fetchPartnerStats } from "@/lib/partner-api/client";
import { InvalidApiKeyError, UnknownPartnerError, PartnerApiUnavailableError } from "@/lib/partner-api/errors";
import { makePartnerStats, makePartnerPayment } from "@/test/partner-stats-fixture";
import { dbWithPhantomPartnerKey } from "@/test/duplicate-partner-db";
import { makeTeam, makeUser, su, uniq, buildingKey, confirmedPartnerLink } from "@/test/fixtures";

// Reports are a LIVE read of the external Partner API (paginated payments), so the client is
// mocked here — a real network call would make these tests flaky and slow. The DB is still used
// for accounts / settlements / dashboard KPIs.
vi.mock("@/lib/partner-api/client", () => ({ fetchPartnerStats: vi.fn() }));

// Half-open Baku July: [Jul 1 00:00 +04, Aug 1 00:00 +04), as resolvePeriod now produces.
const range = { from: new Date("2026-06-30T20:00:00Z"), to: new Date("2026-07-31T20:00:00Z") };
const KEY_SECRET = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
const SHARED_API_KEY = "test-shared-partner-api-key";

// "Configured" now means only a partner NAME — the account goes live off the shared
// PARTNER_API_KEY env var (set in beforeEach below); there is no per-account key entry anymore.
// Accounts need a teamId + buildingKey; both follow the manager so the row is consistent with the
// team wiring. `partnerKey` omitted = a not-linked account; supplied = a CONFIRMED link, which
// is what these fan-outs are about (a PENDING link is skipped as not_configured — see
// ./partner-link-approval.test.ts).
async function makeAccount(managerId: string, name: string, partnerKey?: string) {
  const m = await testPrisma.user.findUniqueOrThrow({ where: { id: managerId } });
  return testPrisma.account.create({
    data: {
      companyId: m.companyId!, teamId: m.teamId!, buildingKey: buildingKey(`${name}-${uniq()}`),
      name, accountManagerId: managerId,
      ...(partnerKey ? confirmedPartnerLink(partnerKey) : {}),
    },
  });
}

async function mkAdmin() {
  const team = await makeTeam();
  const u = await makeUser("COMPANY_ADMIN", team);
  return { team, u, user: su(u) };
}

async function setup(slug: string, opts?: { configured?: boolean; partnerKey?: string }) {
  const { team, u, user } = await mkAdmin();
  const acc = await makeAccount(u.id, "Partner, Inc", opts?.configured ? (opts.partnerKey ?? `${slug}-p1`) : undefined);
  return { c: { id: team.companyId }, u, acc, user };
}

describe("reports (live partner API)", () => {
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

  it("ALL scope lists partner rows; CSV escapes commas and includes the payment-detail section", async () => {
    const { user } = await setup("r1", { configured: true, partnerKey: "r1-p1" });
    vi.mocked(fetchPartnerStats).mockResolvedValue(
      makePartnerStats({
        partner: "r1-p1",
        total_payments_count: 2,
        total_payments_amount: 300,
        payments: [
          makePartnerPayment({ id: "pay-1", user_name: "Alice", amount: 100, method: "CARD", category: "APARTMENT" }),
          makePartnerPayment({ id: "pay-2", user_name: "Bob", amount: 200, method: "CASH", category: "PARKING" }),
        ],
        payments_page: 1,
        payments_page_count: 1,
        payments_total_count: 2,
      }),
    );

    const r = withMoney(await getReport(testPrisma, user, { range, label: "July 2026" }), reportHasMoney, "report");
    expect(r.scope).toBe("ALL");
    expect(r.partnerRows.length).toBe(1);
    expect(r.partnerRows[0].paymentsCount).toBe(2);
    expect(r.partnerRows[0].paymentsAmount).toBe(300);
    expect(paymentRowsOf(r).length).toBe(2);
    expect(r.accountStatuses[0].status).toBe("ok");

    const csv = toCsv(r);
    // Open/overdue are CURRENT state, so the CSV must not present them as period figures.
    expect(csv).toContain("Open tasks (as of today),");
    expect(csv).toContain("Overdue tasks (as of today),");
    expect(csv).not.toContain("links");
    expect(csv).toContain("Building,Payments,Payments Amount,Collected,Transferred,Owed");
    expect(csv).toContain('"Partner, Inc"');
    expect(csv).toContain("Building,Payment ID,User ID,User Name,Date,Amount,Method,Category");
    expect(csv).toContain("pay-1");
    expect(csv).toContain("Alice");

    // ===== EVERY CALL'S BOUNDS, NOT "AT LEAST ONE CALL'S" ======================================
    //
    // This used to be `toHaveBeenCalledWith(objectContaining({ dateFrom, dateTo }))`, which passes
    // if ANY call matched. getReport fans out TWICE over the same accounts — once for the report's
    // own analytics (via getCompanyAnalytics) and once for the settlement roll-up (via
    // listCompanySettlements) — and the two converted `range.to` differently: the report's call
    // was right, so the matcher went green while the settlements call sat beside it asking the
    // upstream for 1 July–1 AUGUST. One extra day of card payments inflated July's Collected and
    // Owed and was counted again in August.
    //
    // Asserting over the WHOLE call list is what makes that unrepresentable: a future seam that
    // hands an exclusive `to` to an inclusive-`to` consumer fails here.
    const calls = vi.mocked(fetchPartnerStats).mock.calls;
    expect(calls.length).toBeGreaterThanOrEqual(2); // report analytics + settlement roll-up
    for (const [args] of calls) {
      expect({ dateFrom: args.dateFrom, dateTo: args.dateTo }).toEqual({
        dateFrom: "2026-07-01",
        dateTo: "2026-07-31",
      });
      expect(args.partner).toBe("r1-p1");
    }
  });

  it("a MEMBER's report carries no payment rows and no payer identity in JSON or CSV, but keeps aggregates", async () => {
    const team = await makeTeam();
    const memberRow = await makeUser("MEMBER", team);
    await makeAccount(memberRow.id, "Partner, Inc", "rmem-p1");
    const payments = [
      makePartnerPayment({ id: "pay-A", user_id: "uid-alice", user_name: "Alice Leaky", amount: 100, method: "CARD" }),
      makePartnerPayment({ id: "pay-B", user_id: "uid-bob", user_name: "Bob Leaky", amount: 200, method: "CARD" }),
      makePartnerPayment({ id: "pay-C", user_id: "uid-alice", user_name: "Alice Leaky", amount: 50, method: "CARD" }),
    ];
    vi.mocked(fetchPartnerStats).mockResolvedValue(
      makePartnerStats({
        partner: "rmem-p1", total_payments_count: 3, total_payments_amount: 350, logged_in_users: 7,
        payments, payments_total_count: 3,
      }),
    );

    const member = await getReport(testPrisma, su(memberRow), { range, label: "July 2026" });
    expect("payments" in member).toBe(false);
    // A MEMBER does not hold view_money_analytics: money keys are ABSENT (never 0, which would
    // render as "₼0"). Usage aggregates such as activeAppUsers are still served.
    expect("paymentsCount" in member.partnerRows[0]).toBe(false);
    expect("paymentsAmount" in member.partnerRows[0]).toBe(false);
    expect(member.kpis.partners.activeAppUsers).toBe(7);
    expect("uniquePayingUsers" in member.kpis.partners).toBe(false);

    const json = JSON.stringify(member);
    const csv = toCsv(member);
    for (const leak of ["Alice Leaky", "Bob Leaky", "uid-alice", "uid-bob", "pay-A", "pay-B"]) {
      expect(json, `json leaks ${leak}`).not.toContain(leak);
      expect(csv, `csv leaks ${leak}`).not.toContain(leak);
    }
    expect(csv).not.toContain("Payment ID");
    expect(csv).not.toContain("Unique paying users");

    // Cash is settlement data, which view_settlements withholds from a MEMBER: the keys are
    // absent from the rows and the KPIs (never 0, which would read as a real balance), and the
    // export drops the columns rather than printing blanks.
    expect("collected" in member.partnerRows[0]).toBe(false);
    expect("finance" in member.kpis).toBe(false);
    expect(csv).not.toContain("Collected");
    expect(csv).not.toContain("Owed");
  });

  // The regression this guards: a MEMBER does not get `paymentsByAccount` (it carries payer
  // identity), so the report used to fall through to its own per-account pager — TWO full
  // fan-outs per render for the role that runs /reports most, which at ~30 linked accounts was
  // already over the function timeout. The per-account figures and the `partial` flag now come
  // off the SAME fan-out via analytics.partners / accountStatuses / partialByAccount.
  it("a MEMBER's report pages each account ZERO times: no payment fan-out at all", async () => {
    const team = await makeTeam();
    const memberRow = await makeUser("MEMBER", team);
    const acc = await makeAccount(memberRow.id, "Truncated Bldg", "rmem1-p1");
    vi.mocked(fetchPartnerStats).mockImplementation(async ({ page }) => {
      if (page === 2) throw new PartnerApiUnavailableError(); // a later page drops => partial
      return makePartnerStats({
        partner: "rmem1-p1",
        total_payments_count: 2,
        total_payments_amount: 500,
        payments_page: page ?? 1,
        payments_page_count: 2,
        payments_total_count: 2,
        payments: [makePartnerPayment({ id: "pay-hidden", user_id: "uid-hidden", user_name: "Hidden Payer" })],
      });
    });

    const member = await getReport(testPrisma, su(memberRow), { range, label: "July 2026" });

    // ONE fan-out: each payment page fetched once, not twice.
    const pagedCalls = vi
      .mocked(fetchPartnerStats)
      .mock.calls.map((c) => c[0] as { page?: number; pageSize?: number })
      .filter((a) => a.page !== undefined && a.pageSize === 500);
    // CHANGED ON PURPOSE: a MEMBER has no `view_money_analytics`, so their report carries no
    // payment data at all — which means the payment PAGING is skipped outright rather than fetched
    // and then stripped. Zero paged calls is the point: it is the cheapest possible path for the
    // role that uses the dashboard most. An admin's fan-out is asserted separately below.
    expect(pagedCalls).toHaveLength(0);

    // CHANGED ON PURPOSE: `partial` meant "a later PAYMENT page dropped, so the payment figures
    // are incomplete". A MEMBER now fetches no payment pages at all, so nothing of theirs is
    // truncated and "ok" is the honest answer — their usage figures come from the page-1 summary,
    // which covers the whole range. Reporting `partial` here would warn them about data they were
    // never shown. The admin path, which does page, still surfaces partial (asserted below).
    const st = member.accountStatuses.find((s) => s.accountId === acc.id)!;
    expect(st.status).toBe("ok");
    // Aggregates still come from the page-1 summary, which covers the full range.
    expect("paymentsCount" in member.partnerRows[0]).toBe(false);
    expect("paymentsAmount" in member.partnerRows[0]).toBe(false);
    // And nothing identity-bearing rode along on the new path.
    expect("payments" in member).toBe(false);
    const json = JSON.stringify(member);
    for (const leak of ["Hidden Payer", "uid-hidden", "pay-hidden"]) {
      expect(json, `json leaks ${leak}`).not.toContain(leak);
    }
  });

  it("admins and super admins still get payment rows", async () => {
    const { user } = await setup("radm", { configured: true, partnerKey: "radm-p1" });
    vi.mocked(fetchPartnerStats).mockResolvedValue(
      makePartnerStats({ partner: "radm-p1", payments: [makePartnerPayment({ id: "pay-X" })], payments_total_count: 1 }),
    );
    const r = withMoney(await getReport(testPrisma, user, { range, label: "July 2026" }), reportHasMoney, "report");
    expect(paymentRowsOf(r).map((p) => p.id)).toEqual(["pay-X"]);
    expect(toCsv(r)).toContain("pay-X");
  });

  it("pages through all payment pages and flattens them, using summary totals for the aggregate", async () => {
    const { user } = await setup("rpage", { configured: true, partnerKey: "rpage-p1" });
    vi.mocked(fetchPartnerStats).mockImplementation(async ({ page }) =>
      makePartnerStats({
        partner: "rpage-p1",
        total_payments_count: 3,
        total_payments_amount: 600,
        payments_page: page ?? 1,
        payments_page_count: 3,
        payments_total_count: 3,
        payments: [makePartnerPayment({ id: `p-${page}`, amount: 200 })],
      }),
    );

    const r = withMoney(await getReport(testPrisma, user, { range, label: "July 2026" }), reportHasMoney, "report");

    // Isolate the calls that page the payment ROWS (pageSize 500) from the settlement roll-up's
    // aggregate-only pageSize-1 probe. This asserts the pages COVERED rather than the raw call
    // count, because the subject here is that every page of a multi-page partner is walked — not
    // how many consumers walk it. (Only one does now: getReport reuses getCompanyAnalytics'
    // `paymentsByAccount` instead of paging a second time.)
    const pagedCalls = vi
      .mocked(fetchPartnerStats)
      .mock.calls.map((c) => c[0] as { page?: number; pageSize?: number })
      .filter((a) => a.page !== undefined && a.pageSize === 500);
    expect([...new Set(pagedCalls.map((a) => a.page))].sort()).toEqual([1, 2, 3]);
    // flattened detail = one row per page
    expect(paymentRowsOf(r).map((p) => p.id).sort()).toEqual(["p-1", "p-2", "p-3"]);
    // aggregate comes from the summary totals (not the page count)
    expect(r.partnerRows[0].paymentsCount).toBe(3);
    expect(r.partnerRows[0].paymentsAmount).toBe(600);
    expect(r.accountStatuses[0].status).toBe("ok");
  });

  it("flags an account partial when a later page fails but keeps the aggregate + other pages", async () => {
    const { user } = await setup("rpart", { configured: true, partnerKey: "rpart-p1" });
    vi.mocked(fetchPartnerStats).mockImplementation(async ({ page }) => {
      if (page === 2) throw new PartnerApiUnavailableError();
      return makePartnerStats({
        partner: "rpart-p1",
        total_payments_count: 2,
        total_payments_amount: 250,
        payments_page: page ?? 1,
        payments_page_count: 2,
        payments_total_count: 2,
        payments: [makePartnerPayment({ id: `p-${page}` })],
      });
    });

    const r = withMoney(await getReport(testPrisma, user, { range, label: "July 2026" }), reportHasMoney, "report");
    expect(r.accountStatuses[0].status).toBe("partial");
    expect(r.accountStatuses[0].reason).toBe("partial");
    // aggregate still authoritative; only page 1's detail survived
    expect(r.partnerRows[0].paymentsCount).toBe(2);
    expect(r.partnerRows[0].paymentsAmount).toBe(250);
    expect(paymentRowsOf(r).map((p) => p.id)).toEqual(["p-1"]);
    expect(toCsv(r)).toContain("Skipped buildings");
  });

  it("skips unconfigured accounts and isolates per-error reasons; one bad account never fails the export", async () => {
    const { u, user } = await mkAdmin();
    const mk = (name: string, partnerKey?: string) => makeAccount(u.id, name, partnerKey);
    const ok = await mk("OK", "rmix-ok");
    const badKey = await mk("Bad Key", "rmix-badkey");
    const unknown = await mk("Unknown", "rmix-unknown");
    const down = await mk("Down", "rmix-down");
    const boom = await mk("Boom", "rmix-boom");
    const notConfigured = await mk("Not Linked");

    vi.mocked(fetchPartnerStats).mockImplementation(async ({ partner }) => {
      if (partner === "rmix-ok") return makePartnerStats({ partner, total_payments_count: 1, total_payments_amount: 99 });
      if (partner === "rmix-badkey") throw new InvalidApiKeyError();
      if (partner === "rmix-unknown") throw new UnknownPartnerError();
      if (partner === "rmix-down") throw new PartnerApiUnavailableError();
      if (partner === "rmix-boom") throw new Error("zod validation blew up");
      throw new Error(`unexpected partner key: ${partner}`);
    });

    const r = withMoney(await getReport(testPrisma, user, { range, label: "July 2026" }), reportHasMoney, "report");

    // every account is still a row (shape preserved), errored/unconfigured show 0 payments
    expect(r.partnerRows.length).toBe(6);
    const reason = (id: string) => r.accountStatuses.find((s) => s.accountId === id)!.reason;
    expect(reason(badKey.id)).toBe("invalid_key");
    expect(reason(unknown.id)).toBe("unknown_partner");
    expect(reason(down.id)).toBe("unavailable");
    expect(reason(boom.id)).toBe("error");
    expect(reason(notConfigured.id)).toBe("not_configured");
    expect(r.accountStatuses.find((s) => s.accountId === ok.id)!.status).toBe("ok");
    const okRow = r.partnerRows.find((row) => row.accountId === ok.id)!;
    expect(okRow.paymentsAmount).toBe(99);
    // not-configured accounts never hit the network
    expect(fetchPartnerStats).not.toHaveBeenCalledWith(expect.objectContaining({ partner: undefined }));
  });

  // Defence in depth for a duplicate that predates @@unique([externalPartnerKey]): two accounts on
  // one complex would double both the aggregate row and the flattened payment detail, since
  // paymentsCount/paymentsAmount are plain sums. The constraint makes a real duplicate row
  // uninsertable now, so the second claim is injected at the query boundary — see
  // src/test/duplicate-partner-db.ts. Same dedup approach as company-analytics.ts / overview.ts.
  it("counts a partner ONCE when two accounts hold the same externalPartnerKey", async () => {
    const slug = `r-dupe-${Date.now()}-${Math.random()}`;
    const { u, user } = await mkAdmin();
    const partnerKey = `${slug}-shared`;
    await makeAccount(u.id, "Account A", partnerKey);
    const b = await makeAccount(u.id, "Account B");
    const db = dbWithPhantomPartnerKey(b.id, partnerKey);

    vi.mocked(fetchPartnerStats).mockImplementation(async ({ partner, page }) =>
      makePartnerStats({
        partner,
        total_payments_count: 2,
        total_payments_amount: 100,
        payments_page: page ?? 1,
        payments_page_count: 1,
        payments_total_count: 2,
        payments: [makePartnerPayment({ id: `pay-${partner}` })],
      }),
    );

    const r = withMoney(await getReport(db, user, { range, label: "July 2026" }), reportHasMoney, "report");

    // Only one ACCOUNT is ever fetched, not two, AND its single page of payment rows is fetched
    // exactly ONCE for the whole report: getReport no longer runs a fan-out of its own, it reads
    // the payments out of the `paymentsByAccount` map that getCompanyAnalytics already built. So
    // one call — not the two the duplicated fan-out used to make, and not the four an undeduped
    // pair of accounts would make.
    const pagedCalls = vi
      .mocked(fetchPartnerStats)
      .mock.calls.map((call) => call[0] as { page?: number; pageSize?: number })
      .filter((a) => a.page !== undefined && a.pageSize === 500);
    expect(pagedCalls).toHaveLength(1);

    // Every account is still a row (shape preserved) — the loser shows 0, not hidden, and the
    // totals across both rows reflect ONE partner's figures, not two.
    expect(r.partnerRows).toHaveLength(2);
    expect(r.partnerRows.reduce((sum, row) => sum + row.paymentsAmount, 0)).toBe(100);
    expect(r.partnerRows.reduce((sum, row) => sum + row.paymentsCount, 0)).toBe(2);
    expect(paymentRowsOf(r)).toHaveLength(1);

    // The loser is reported rather than silently dropped, so the CSV export stays honest.
    const dupeStatus = r.accountStatuses.find((s) => s.reason === "duplicate_partner");
    expect(dupeStatus).toBeDefined();
    expect(r.accountStatuses.filter((s) => s.status === "ok")).toHaveLength(1);

    const csv = toCsv(r);
    expect(csv).toContain("Skipped buildings");
    expect(csv).toContain(`${dupeStatus!.accountName},duplicate partner`);
  });

  it("PARTNER scope rejects another tenant's account", async () => {
    const A = await setup("r2", { configured: true });
    const B = await setup("r3", { configured: true });
    await expect(
      getReport(testPrisma, B.user, { range, label: "x", accountId: A.acc.id }),
    ).rejects.toThrow();
  });

  it("ALL scope only reports accounts in the caller's scope (own team; never a sibling team's)", async () => {
    const { team, u, user } = await mkAdmin();
    const sibling = await makeTeam({ companyId: team.companyId });
    const siblingAdmin = await makeUser("COMPANY_ADMIN", sibling);
    const mine = await makeAccount(u.id, "Mine", "rscope-mine");
    const foreign = await makeAccount(siblingAdmin.id, "Foreign", "rscope-foreign");
    vi.mocked(fetchPartnerStats).mockImplementation(async ({ partner }) =>
      makePartnerStats({ partner, total_payments_count: 1, total_payments_amount: 5 }),
    );

    const r = await getReport(testPrisma, user, { range, label: "x" });
    const ids = r.accountStatuses.map((s) => s.accountId);
    expect(ids).toContain(mine.id);
    expect(ids).not.toContain(foreign.id);
    expect(fetchPartnerStats).not.toHaveBeenCalledWith(expect.objectContaining({ partner: "rscope-foreign" }));
  });
});
