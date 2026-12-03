import { describe, it, expect, beforeEach, afterAll } from "vitest";
import type { PrismaClient } from "@prisma/client";
import { testPrisma, resetDb } from "@/test/db";
import { quarterBounds, type FiscalQuarter } from "@/lib/fiscal-quarter";
import { bakuStart } from "@/lib/period-presets";
import { bakuToday } from "@/lib/baku-time";
import { makeTeam, makeUser, uniq, buildingKey } from "@/test/fixtures";
import type { PartnerTotals } from "./company-partner-totals";
import {
  MANUAL_METRIC,
  OKR_METRICS,
  OKR_METRIC_LIST,
  getMetric,
  isKeyResultMetric,
  isKnownMetric,
  type MetricContext,
} from "./metrics";

// FY 2026 Q2 = Dec 2026 – Feb 2027 (the owner's fiscal calendar), i.e. the quarter containing
// today. Bounds are Baku midnights, half-open.
const FQ: FiscalQuarter = { fy: 2026, q: 2 };
const Q = quarterBounds(FQ);
const MONTH = { start: bakuStart(2026, 11), end: bakuStart(2026, 12) };

const NO_PARTNER: PartnerTotals = {
  loggedInUsers: 0,
  activeUsers: 0,
  paymentsAmount: 0,
  skippedAccounts: 0,
  contributedAccounts: 0,
};

// The Baku dates a window would be sent upstream as, so a window assertion reads as the request
// the partner API would actually receive rather than as two instants.
const windowKey = (w: { start: Date; end: Date }) =>
  `${bakuToday(w.start)}..${bakuToday(new Date(w.end.getTime() - 1))}`;

function ctx(
  companyId: string,
  opts: {
    db?: PrismaClient;
    totals?: PartnerTotals;
    onPartner?: (window: { start: Date; end: Date }) => void;
  } = {},
): MetricContext {
  return {
    db: opts.db ?? testPrisma,
    companyId,
    quarter: FQ,
    windowStart: Q.start,
    windowEnd: Q.end,
    monthStart: MONTH.start,
    monthEnd: MONTH.end,
    partnerTotals: async (window) => {
      opts.onPartner?.(window);
      return opts.totals ?? NO_PARTNER;
    },
  };
}

const resolve = (key: string, c: MetricContext) => OKR_METRICS[key].resolve(c);

type AccData = {
  status?: "DEMO" | "ACTIVE" | "AT_RISK" | "CHURNED";
  onboardingSeededAt?: Date | null;
  monthlyServiceFee?: number | null;
};

async function makeAccount(managerId: string, name: string, data: AccData = {}) {
  const m = await testPrisma.user.findUniqueOrThrow({ where: { id: managerId } });
  const status = data.status ?? "ACTIVE";
  return testPrisma.account.create({
    data: {
      companyId: m.companyId!,
      teamId: m.teamId!,
      buildingKey: buildingKey(`${name}-${uniq()}`),
      name,
      accountManagerId: managerId,
      status,
      // A CHECK constraint requires both trial dates on a DEMO row.
      ...(status === "DEMO"
        ? { trialStartsAt: new Date("2026-12-01"), trialEndsAt: new Date("2027-01-15") }
        : {}),
      onboardingSeededAt: data.onboardingSeededAt ?? null,
      monthlyServiceFee: data.monthlyServiceFee ?? null,
    },
  });
}

describe("okr metric catalogue", () => {
  beforeEach(() => resetDb());
  afterAll(() => testPrisma.$disconnect());

  it("is frozen, and every entry's key matches its slot", () => {
    expect(Object.isFrozen(OKR_METRICS)).toBe(true);
    for (const [key, def] of Object.entries(OKR_METRICS)) {
      expect(def.key).toBe(key);
      expect(Object.isFrozen(def)).toBe(true);
    }
    expect(OKR_METRIC_LIST.map((d) => d.key)).toEqual([
      "BUILDINGS_ONBOARDED",
      "ACTIVE_BUILDINGS",
      "MRR",
      "APP_LOGGED_IN_USERS",
      "APP_ACTIVE_USERS",
      "PAYMENT_TURNOVER",
    ]);
    // Only the two money figures are money, and both are the ones the service must strip.
    expect(OKR_METRIC_LIST.filter((d) => d.money).map((d) => d.key)).toEqual(["MRR", "PAYMENT_TURNOVER"]);
  });

  it("isKnownMetric rejects junk, and MANUAL is not a catalogue metric", () => {
    expect(isKnownMetric("MRR")).toBe(true);
    expect(isKnownMetric("mrr")).toBe(false);
    expect(isKnownMetric("NOT_A_METRIC")).toBe(false);
    expect(isKnownMetric("")).toBe(false);
    expect(isKnownMetric(null)).toBe(false);
    expect(isKnownMetric(undefined)).toBe(false);
    expect(isKnownMetric(42)).toBe(false);
    // Not a prototype hit: a bare `in`/property read would say true for these.
    expect(isKnownMetric("toString")).toBe(false);
    expect(isKnownMetric("constructor")).toBe(false);
    // MANUAL has no resolver; it is legal in the column but not in the catalogue.
    expect(isKnownMetric(MANUAL_METRIC)).toBe(false);
    expect(isKeyResultMetric(MANUAL_METRIC)).toBe(true);
    expect(isKeyResultMetric("MRR")).toBe(true);
    expect(isKeyResultMetric("NOT_A_METRIC")).toBe(false);
    expect(getMetric("NOT_A_METRIC")).toBeNull();
    expect(getMetric(MANUAL_METRIC)).toBeNull();
    expect(getMetric("MRR")?.aggregation).toBe("LEVEL");
  });

  it("BUILDINGS_ONBOARDED counts GO-LIVE stamps inside the half-open quarter, not createdAt", async () => {
    const team = await makeTeam();
    const m = await makeUser("MEMBER", team);
    // Inside: first instant of the quarter and the last millisecond before it ends.
    await makeAccount(m.id, "In First", { onboardingSeededAt: Q.start });
    await makeAccount(m.id, "In Last", { onboardingSeededAt: new Date(Q.end.getTime() - 1) });
    // Outside: one ms before the start, and exactly the end (half-open — belongs to Q3).
    await makeAccount(m.id, "Before", { onboardingSeededAt: new Date(Q.start.getTime() - 1) });
    await makeAccount(m.id, "After", { onboardingSeededAt: Q.end });
    // Went live in the quarter and has since CHURNED: it still went live in the quarter.
    await makeAccount(m.id, "Churned", { status: "CHURNED", onboardingSeededAt: Q.start });
    // NEVER WENT LIVE: a DEMO trial with a null stamp. Its createdAt is now (inside the quarter),
    // so counting createdAt instead would wrongly include it — this row is the regression guard.
    await makeAccount(m.id, "Demo", { status: "DEMO", onboardingSeededAt: null });

    expect(await resolve("BUILDINGS_ONBOARDED", ctx(team.companyId))).toBe(3);
  });

  it("BUILDINGS_ONBOARDED is company-scoped and 0 — not null — when nothing went live", async () => {
    const teamA = await makeTeam();
    const teamB = await makeTeam();
    const a = await makeUser("MEMBER", teamA);
    const b = await makeUser("MEMBER", teamB);
    await makeAccount(a.id, "Mine", { onboardingSeededAt: Q.start });
    await makeAccount(b.id, "Theirs", { onboardingSeededAt: Q.start });

    expect(await resolve("BUILDINGS_ONBOARDED", ctx(teamA.companyId))).toBe(1);

    // A company with no accounts at all: ZERO, deliberately. It is a count of events in a window,
    // and "no building went live" is a true, measurable zero — not missing data.
    const empty = await makeTeam();
    expect(await resolve("BUILDINGS_ONBOARDED", ctx(empty.companyId))).toBe(0);
  });

  it("ACTIVE_BUILDINGS counts ACTIVE + AT_RISK only, as a level", async () => {
    const team = await makeTeam();
    const m = await makeUser("MEMBER", team);
    await makeAccount(m.id, "Active 1", { status: "ACTIVE" });
    await makeAccount(m.id, "Active 2", { status: "ACTIVE" });
    await makeAccount(m.id, "At risk", { status: "AT_RISK" });
    await makeAccount(m.id, "Demo", { status: "DEMO" });
    await makeAccount(m.id, "Churned", { status: "CHURNED" });

    expect(await resolve("ACTIVE_BUILDINGS", ctx(team.companyId))).toBe(3);
    // Same reasoning as above: a true zero, not null.
    const empty = await makeTeam();
    expect(await resolve("ACTIVE_BUILDINGS", ctx(empty.companyId))).toBe(0);
  });

  it("MRR sums CONTRACTED monthlyServiceFee over live accounts and returns a plain number", async () => {
    const team = await makeTeam();
    const m = await makeUser("MEMBER", team);
    await makeAccount(m.id, "A", { status: "ACTIVE", monthlyServiceFee: 1200.5 });
    await makeAccount(m.id, "B", { status: "AT_RISK", monthlyServiceFee: 300.25 });
    await makeAccount(m.id, "No rate", { status: "ACTIVE", monthlyServiceFee: null });
    await makeAccount(m.id, "Demo", { status: "DEMO", monthlyServiceFee: 9999 });
    await makeAccount(m.id, "Churned", { status: "CHURNED", monthlyServiceFee: 5555 });

    const mrr = await resolve("MRR", ctx(team.companyId));
    expect(mrr).toBe(1500.75);
    expect(typeof mrr).toBe("number"); // converted at this boundary, never a Decimal
  });

  it("MRR is NULL when no live building has an agreed rate", async () => {
    const team = await makeTeam();
    const m = await makeUser("MEMBER", team);
    // Live buildings, but none with a rate on record: NULL = "no agreed rate anywhere", which is a
    // different claim from "the company has contracted ₼0" and must not render as a ₼0 tile.
    await makeAccount(m.id, "A", { status: "ACTIVE", monthlyServiceFee: null });
    await makeAccount(m.id, "B", { status: "AT_RISK", monthlyServiceFee: null });
    expect(await resolve("MRR", ctx(team.companyId))).toBeNull();

    // And for a company with no accounts at all.
    const empty = await makeTeam();
    expect(await resolve("MRR", ctx(empty.companyId))).toBeNull();
  });

  it("partner-sourced metrics read the lazy totals, and only the ones that need them", async () => {
    const team = await makeTeam();
    const totals: PartnerTotals = {
      loggedInUsers: 4200,
      activeUsers: 1800,
      paymentsAmount: 95_000.5,
      skippedAccounts: 1,
      contributedAccounts: 3,
    };
    const c = ctx(team.companyId, { totals });
    expect(await resolve("APP_LOGGED_IN_USERS", c)).toBe(4200);
    expect(await resolve("APP_ACTIVE_USERS", c)).toBe(1800);
    // A PARTIAL answer is still returned, as a floor; skippedAccounts is what the UI flags.
    expect(await resolve("PAYMENT_TURNOVER", c)).toBe(95_000.5);

    // The DB-only metrics must not trigger the upstream fan-out.
    const windows: string[] = [];
    const counting = ctx(team.companyId, { totals, onPartner: (w) => windows.push(windowKey(w)) });
    await resolve("BUILDINGS_ONBOARDED", counting);
    await resolve("ACTIVE_BUILDINGS", counting);
    await resolve("MRR", counting);
    expect(windows).toEqual([]);
    await resolve("APP_ACTIVE_USERS", counting);
    expect(windows).toHaveLength(1);
  });

  // ── WHICH WINDOW EACH PARTNER METRIC ASKS FOR. This is the assertion that was missing: the
  // catalogue's `aggregation` says what a target MEANS, and the window says what the ACTUAL means,
  // and nothing was checking that the two agree. PAYMENT_TURNOVER is MONTHLY_RATE — a per-month
  // target — and was being answered with the quarter window, so a ₼200,000-a-month target was
  // scored against up to three months of turnover.
  it("asks for the CURRENT MONTH for the MONTHLY_RATE metric and the QUARTER for the LEVEL ones", async () => {
    const team = await makeTeam();
    const asked: Record<string, string[]> = {};
    const requestedBy = async (key: string) => {
      const seen: string[] = [];
      await resolve(key, ctx(team.companyId, { onPartner: (w) => seen.push(windowKey(w)) }));
      asked[key] = seen;
      return seen;
    };

    const month = windowKey(MONTH);
    const quarter = windowKey(Q);
    // The two are genuinely different windows — otherwise this test would pass either way. FY2026
    // Q2 is Dec–Feb and its first month is December, which is exactly the pair the old cache key
    // collapsed into one entry.
    expect(month).toBe("2026-12-01..2026-12-31");
    expect(quarter).toBe("2026-12-01..2027-02-28");

    expect(await requestedBy("PAYMENT_TURNOVER")).toEqual([month]);
    expect(await requestedBy("APP_LOGGED_IN_USERS")).toEqual([quarter]);
    expect(await requestedBy("APP_ACTIVE_USERS")).toEqual([quarter]);
    // And no partner metric asks for anything else, nor asks twice.
    for (const seen of Object.values(asked)) expect(seen).toHaveLength(1);
  });

  it("partner-sourced metrics are NULL — not 0 — when no account contributed at all", async () => {
    const team = await makeTeam();
    // Nobody linked, or every upstream call failed: unknown, not zero. Showing 0 here would read
    // as a company that lost all its app users overnight.
    const dead = ctx(team.companyId, {
      totals: { ...NO_PARTNER, skippedAccounts: 2 },
    });
    expect(await resolve("APP_LOGGED_IN_USERS", dead)).toBeNull();
    expect(await resolve("APP_ACTIVE_USERS", dead)).toBeNull();
    expect(await resolve("PAYMENT_TURNOVER", dead)).toBeNull();

    // But a genuine zero from a building that DID answer is a real 0.
    const quiet = ctx(team.companyId, { totals: { ...NO_PARTNER, contributedAccounts: 1 } });
    expect(await resolve("APP_LOGGED_IN_USERS", quiet)).toBe(0);
    expect(await resolve("PAYMENT_TURNOVER", quiet)).toBe(0);
  });
});
