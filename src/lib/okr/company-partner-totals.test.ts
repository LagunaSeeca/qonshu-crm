import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from "vitest";
import { testPrisma, resetDb } from "@/test/db";
import { bakuStart } from "@/lib/period-presets";
import { fetchPartnerStats } from "@/lib/partner-api/client";
import { PartnerApiUnavailableError, InvalidApiKeyError } from "@/lib/partner-api/errors";
import { makePartnerStats } from "@/test/partner-stats-fixture";
import { dbWithPhantomPartnerKey } from "@/test/duplicate-partner-db";
import { makeTeam, makeUser, uniq, buildingKey, confirmedPartnerLink } from "@/test/fixtures";
import { computeCompanyPartnerTotals, partnerWindowKey } from "./company-partner-totals";

// Same reason as company-analytics.test.ts: this is a live fan-out, so the external client is
// mocked — a real network call would make these slow and flaky.
vi.mock("@/lib/partner-api/client", () => ({ fetchPartnerStats: vi.fn() }));

const SHARED_API_KEY = "test-shared-partner-api-key";
const KEY_SECRET = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

// A Baku calendar month, half-open — the window the service passes in.
const bakuMonth = (year: number, month1: number) => ({
  start: bakuStart(year, month1 - 1),
  end: bakuStart(year, month1),
});

async function makeAccount(managerId: string, name: string, partnerKey?: string) {
  const m = await testPrisma.user.findUniqueOrThrow({ where: { id: managerId } });
  return testPrisma.account.create({
    data: {
      companyId: m.companyId!,
      teamId: m.teamId!,
      buildingKey: buildingKey(`${name}-${uniq()}`),
      name,
      accountManagerId: managerId,
      ...(partnerKey ? confirmedPartnerLink(partnerKey) : {}),
    },
  });
}

describe("okr company partner totals (company-scoped fan-out)", () => {
  let savedSecret: string | undefined;
  let savedApiKey: string | undefined;

  beforeEach(async () => {
    await resetDb();
    savedSecret = process.env.PARTNER_API_KEY_SECRET;
    savedApiKey = process.env.PARTNER_API_KEY;
    process.env.PARTNER_API_KEY_SECRET = KEY_SECRET;
    process.env.PARTNER_API_KEY = SHARED_API_KEY;
    process.env.PARTNER_API_BASE_URL = "https://partner.test";
    vi.mocked(fetchPartnerStats).mockReset();
  });
  afterEach(() => {
    if (savedSecret === undefined) delete process.env.PARTNER_API_KEY_SECRET;
    else process.env.PARTNER_API_KEY_SECRET = savedSecret;
    if (savedApiKey === undefined) delete process.env.PARTNER_API_KEY;
    else process.env.PARTNER_API_KEY = savedApiKey;
  });
  afterAll(() => testPrisma.$disconnect());

  // ── THE BAKU DATE BOUNDARY. This is the bug this file exists to avoid: the first instant of Baku
  // September 2026 is 2026-08-31T20:00:00Z, so `toISOString().slice(0, 10)` would send
  // date_from=2026-08-31 — a day of the PREVIOUS month inside the window.
  it("formats Baku month bounds as Baku calendar dates, not UTC slices (1 Sep)", async () => {
    const team = await makeTeam();
    const m = await makeUser("MEMBER", team);
    await makeAccount(m.id, "Sep Acc", "sep-p1");
    vi.mocked(fetchPartnerStats).mockResolvedValue(makePartnerStats({}));

    const sep = bakuMonth(2026, 9);
    // Pin the trap itself, so the assertion below cannot be satisfied by the wrong formatting.
    expect(sep.start.toISOString().slice(0, 10)).toBe("2026-08-31");

    await computeCompanyPartnerTotals(testPrisma, team.companyId, sep);
    expect(fetchPartnerStats).toHaveBeenCalledWith(
      expect.objectContaining({ dateFrom: "2026-09-01", dateTo: "2026-09-30" }),
    );
  });

  it("formats Baku month bounds as Baku calendar dates, not UTC slices (1 Dec)", async () => {
    const team = await makeTeam();
    const m = await makeUser("MEMBER", team);
    await makeAccount(m.id, "Dec Acc", "dec-p1");
    vi.mocked(fetchPartnerStats).mockResolvedValue(makePartnerStats({}));

    const dec = bakuMonth(2026, 12);
    expect(dec.start.toISOString().slice(0, 10)).toBe("2026-11-30");

    await computeCompanyPartnerTotals(testPrisma, team.companyId, dec);
    expect(fetchPartnerStats).toHaveBeenCalledWith(
      expect.objectContaining({ dateFrom: "2026-12-01", dateTo: "2026-12-31" }),
    );
  });

  it("keys the cache on the WHOLE window as Baku dates, so two windows cannot collide", () => {
    // The key is the inclusive Baku date pair the request itself carries, so the first Baku day of
    // a month is already the new key (21:00Z on 30 Nov is 01:00 on 1 December in Baku).
    expect(partnerWindowKey(bakuMonth(2026, 12))).toBe("2026-12-01..2026-12-31");
    expect(partnerWindowKey(bakuMonth(2026, 9))).toBe("2026-09-01..2026-09-30");
    expect(partnerWindowKey({ start: new Date("2026-11-30T21:00:00Z"), end: bakuStart(2026, 12) }))
      .toBe("2026-12-01..2026-12-31");

    // THE REGRESSION. FY2026 Q2 is Dec–Feb and its first month is December; the old key was the
    // Baku month of `start` alone, so the quarter and December keyed identically and whichever
    // fan-out ran first answered BOTH — a per-month turnover target scored against three months.
    const quarter = { start: bakuStart(2026, 11), end: bakuStart(2027, 2) };
    expect(partnerWindowKey(quarter)).toBe("2026-12-01..2027-02-28");
    expect(partnerWindowKey(quarter)).not.toBe(partnerWindowKey(bakuMonth(2026, 12)));
  });

  it("sums every partner-linked account in the company, ignoring who is asking", async () => {
    const team = await makeTeam();
    const owner = await makeUser("MEMBER", team);
    const other = await makeUser("MEMBER", team);
    await makeAccount(owner.id, "A", "tot-a");
    await makeAccount(other.id, "B", "tot-b");
    // NOT LINKED AT ALL (no partner key): not loaded, and NOT counted as skipped. It is not a
    // partner building, so it is not an incompleteness in a partner figure — unlike a PENDING
    // link, which is a partner building the company cannot read yet (asserted below).
    await makeAccount(other.id, "C");
    vi.mocked(fetchPartnerStats).mockImplementation(async ({ partner }) =>
      makePartnerStats({
        partner,
        logged_in_users: partner === "tot-a" ? 10 : 5,
        active_users: partner === "tot-a" ? 4 : 3,
        total_payments_amount: partner === "tot-a" ? 1000 : 250,
      }),
    );

    const t = await computeCompanyPartnerTotals(testPrisma, team.companyId, bakuMonth(2026, 12));
    expect(t).toEqual({
      loggedInUsers: 15,
      activeUsers: 7,
      paymentsAmount: 1250,
      skippedAccounts: 0,
      contributedAccounts: 2,
    });
    // Summary only: no payment paging (the rows carry payer identity this module must not hold).
    expect(fetchPartnerStats).toHaveBeenCalledWith(expect.objectContaining({ page: 1, pageSize: 1 }));
  });

  it("returns aggregates ONLY — no account ids, names or partner names anywhere in the result", async () => {
    const team = await makeTeam();
    const m = await makeUser("MEMBER", team);
    const acc = await makeAccount(m.id, "Leaky Mansion", "leak-p1");
    vi.mocked(fetchPartnerStats).mockResolvedValue(
      makePartnerStats({ partner: "leak-p1", logged_in_users: 2, active_users: 1 }),
    );

    const t = await computeCompanyPartnerTotals(testPrisma, team.companyId, bakuMonth(2026, 12));
    expect(Object.keys(t).sort()).toEqual([
      "activeUsers",
      "contributedAccounts",
      "loggedInUsers",
      "paymentsAmount",
      "skippedAccounts",
    ]);
    const json = JSON.stringify(t);
    expect(json).not.toContain(acc.id);
    expect(json).not.toContain("Leaky Mansion");
    expect(json).not.toContain("leak-p1");
  });

  it("isolates one company from another", async () => {
    const teamA = await makeTeam();
    const teamB = await makeTeam();
    const a = await makeUser("MEMBER", teamA);
    const b = await makeUser("MEMBER", teamB);
    await makeAccount(a.id, "A1", "iso-a");
    await makeAccount(b.id, "B1", "iso-b");
    vi.mocked(fetchPartnerStats).mockImplementation(async ({ partner }) =>
      makePartnerStats({ partner, logged_in_users: partner === "iso-a" ? 7 : 99 }),
    );

    const t = await computeCompanyPartnerTotals(testPrisma, teamA.companyId, bakuMonth(2026, 12));
    expect(t.loggedInUsers).toBe(7);
    expect(t.contributedAccounts).toBe(1);
  });

  // Defence in depth for a duplicate predating @@unique([externalPartnerKey]): every figure is a
  // plain SUM, so one complex counted twice doubles the company's key result.
  it("counts a partner ONCE when two accounts hold the same externalPartnerKey", async () => {
    const team = await makeTeam();
    const m = await makeUser("MEMBER", team);
    await makeAccount(m.id, "First", "dupe-p1");
    const second = await makeAccount(m.id, "Second", "dupe-p2");
    vi.mocked(fetchPartnerStats).mockResolvedValue(
      makePartnerStats({ logged_in_users: 10, active_users: 4, total_payments_amount: 500 }),
    );

    const db = dbWithPhantomPartnerKey(second.id, "dupe-p1");
    const t = await computeCompanyPartnerTotals(db, team.companyId, bakuMonth(2026, 12));
    expect(fetchPartnerStats).toHaveBeenCalledTimes(1);
    expect(t).toEqual({
      loggedInUsers: 10,
      activeUsers: 4,
      paymentsAmount: 500,
      skippedAccounts: 1,
      contributedAccounts: 1,
    });
  });

  it("skips a pending (unconfirmed) partner link without calling the API", async () => {
    const team = await makeTeam();
    const m = await makeUser("MEMBER", team);
    // A key with NO partnerLinkConfirmedAt is a PENDING link: it grants nothing.
    await testPrisma.account.create({
      data: {
        companyId: team.companyId,
        teamId: team.id,
        buildingKey: buildingKey(`pending-${uniq()}`),
        name: "Pending",
        accountManagerId: m.id,
        externalPartnerKey: "pending-p1",
      },
    });

    const t = await computeCompanyPartnerTotals(testPrisma, team.companyId, bakuMonth(2026, 12));
    expect(fetchPartnerStats).not.toHaveBeenCalled();
    expect(t.skippedAccounts).toBe(1);
    expect(t.contributedAccounts).toBe(0);
  });

  it("counts a failing partner into skippedAccounts without failing the batch", async () => {
    const team = await makeTeam();
    const m = await makeUser("MEMBER", team);
    await makeAccount(m.id, "Good", "fail-ok");
    await makeAccount(m.id, "Down", "fail-down");
    await makeAccount(m.id, "BadKey", "fail-key");
    vi.mocked(fetchPartnerStats).mockImplementation(async ({ partner }) => {
      if (partner === "fail-down") throw new PartnerApiUnavailableError("boom");
      if (partner === "fail-key") throw new InvalidApiKeyError();
      return makePartnerStats({ partner, logged_in_users: 8, active_users: 3, total_payments_amount: 90 });
    });

    const t = await computeCompanyPartnerTotals(testPrisma, team.companyId, bakuMonth(2026, 12));
    // The healthy building still reports; the figure is a FLOOR and says so via skippedAccounts.
    expect(t).toEqual({
      loggedInUsers: 8,
      activeUsers: 3,
      paymentsAmount: 90,
      skippedAccounts: 2,
      contributedAccounts: 1,
    });
  });

  it("a company with no accounts contributes nothing and calls nothing", async () => {
    const team = await makeTeam();
    const t = await computeCompanyPartnerTotals(testPrisma, team.companyId, bakuMonth(2026, 12));
    expect(fetchPartnerStats).not.toHaveBeenCalled();
    // Zeros with contributedAccounts === 0 — which is what makes the metric layer return NULL
    // rather than render a company as having zero app users.
    expect(t).toEqual({
      loggedInUsers: 0,
      activeUsers: 0,
      paymentsAmount: 0,
      skippedAccounts: 0,
      contributedAccounts: 0,
    });
  });
});
