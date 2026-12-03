// COMPANY-WIDE partner totals for the OKR metric layer. Server-only.
//
// ──────────────────────────────────────────────────────────────────────────────────────────────
// THIS FILE IS AN INTENTIONAL ROW-SCOPE BYPASS. READ BEFORE CHANGING ANYTHING.
//
// Every other partner read in this codebase goes through a scope-aware reader — `listAccounts` /
// `getAccount`, both built on `accountScopeWhere` — so a MEMBER only ever fans out over the
// accounts they manage and a PARTNER_VIEWER only over their own. `src/lib/tenant/company-analytics.ts`
// does exactly that, and must keep doing it: it returns per-account ROWS with account names.
//
// An OKR figure cannot work that way. A key result is a COMPANY commitment ("30,000 app logins
// this quarter"); if it were computed through the caller's row scope, the sales manager and their
// admin would open the same board and read two different numbers for the same goal, and the board
// would get *smaller* the fewer accounts you are allowed to see. So this helper takes a bare
// `companyId` — no SessionUser, no scope — and reads EVERY partner-linked account in that company.
//
// WHAT MAKES THAT SAFE IS THE RETURN TYPE, AND ONLY THE RETURN TYPE. It returns four summed
// scalars and two counts. No account ids, no account names, no partner names, no per-account rows,
// no payment rows, no resident/unit/payer identity — nothing that could tell a caller WHICH
// building contributed what. A member who can see one building learns the company's total and
// learns nothing about the other buildings beyond that they exist.
//
// THEREFORE: NEVER widen this to return rows, a per-account map, a breakdown, a "top partner", a
// min/max, or an account count that is not already derivable. Each of those turns an aggregate
// into an oracle over accounts the caller may not see. A caller that needs per-account detail must
// use `company-analytics.ts` and inherit its row scope. If a new figure is ever added here, it
// must be a company-wide SUM.
//
// This file enforces NO capability of its own — `view_money_analytics` gating for
// `paymentsAmount` lives in the OKR service (src/lib/tenant/okrs.ts), above the cache. The cache
// below is deliberately keyed on companyId + the requested WINDOW and NOTHING about the caller, so the money
// filter must happen AFTER the cache, never inside it.
// ──────────────────────────────────────────────────────────────────────────────────────────────
//
// Shape of the work: a live fan-out, same as company-analytics.ts — one summary request per
// partner-configured account, in parallel, nothing persisted. Credential resolution and partner
// de-duplication follow that file's rules deliberately (see the comments at each step); it is
// re-implemented here rather than extracted, so that file's behaviour is untouched.

import type { Account, PrismaClient } from "@prisma/client";
import { unstable_cache } from "next/cache";
import { bakuToday } from "@/lib/baku-time";
import { fetchPartnerStats } from "@/lib/partner-api/client";
import { resolvePartnerCredentials, type PartnerCredentials } from "@/lib/partner-api/credentials";

/** Aggregates only. See the header: this type is the security boundary. */
export type PartnerTotals = {
  /** Σ logged_in_users — installs that have logged in at least once. */
  loggedInUsers: number;
  /** Σ active_users — the API's own activity figure, NOT logged_in_users (see note below). */
  activeUsers: number;
  /** Σ total_payments_amount for the requested window. MONEY: the service gates it. */
  paymentsAmount: number;
  /**
   * How many PARTNER-LINKED accounts did NOT contribute: an unconfirmed (pending) link,
   * unresolvable credentials, a duplicate partner name, or an upstream failure. Non-zero means
   * every figure above is a FLOOR, and the UI must say the number is incomplete rather than render
   * a quietly low total.
   *
   * An account with NO partner key at all is not counted: it is not a partner building, so it is
   * not an incompleteness in a partner figure.
   */
  skippedAccounts: number;
  /**
   * How many accounts DID contribute. Needed so a caller can tell "nobody is linked / everything
   * failed" (→ no data, null) from a real zero. A count, like `skippedAccounts`: no identity.
   */
  contributedAccounts: number;
};

const CACHE_SECONDS = 300;

// WHY NOT `toISOString().slice(0, 10)` — A REAL BUG, NOT A STYLE NOTE.
//
// company-analytics.ts formats its bounds that way, and for a Baku month boundary it is wrong: a
// Baku month starts at 20:00Z on the LAST DAY OF THE PREVIOUS MONTH, so the first instant of Baku
// December 2026 is 2026-11-30T20:00:00Z and `slice(0, 10)` sends `date_from=2026-11-30` — a day of
// the previous month pulled into the window. The upstream takes PLAIN BAKU CALENDAR DATES, so they
// must be formatted on the Baku wall clock, which is exactly what `bakuToday` does.
const bakuDate = (instant: Date) => bakuToday(instant);

/**
 * Cache / memo key for a window: the INCLUSIVE Baku calendar dates actually requested,
 * "YYYY-MM-DD..YYYY-MM-DD".
 *
 * IT MUST BE THE WHOLE WINDOW, NOT ITS FIRST MONTH. The predecessor of this function keyed on the
 * Baku month of `window.start` alone, which was correct only while every caller asked for exactly
 * one month. The OKR service now asks for two different windows on one board — the quarter (for
 * the LEVEL metrics) and the current month (for the MONTHLY_RATE one) — and a quarter starting in
 * December keyed identically to December alone, so whichever fan-out ran first served BOTH
 * figures. A per-month target would then have been answered with a quarter's turnover, or the
 * reverse. Deriving the key from the same two dates the request carries (`dateFrom`/`dateTo`
 * below) makes a collision mean "the same upstream request", which is the only thing a cache key
 * may mean.
 */
export function partnerWindowKey(window: { start: Date; end: Date }): string {
  return `${bakuDate(window.start)}..${bakuDate(new Date(window.end.getTime() - 1))}`;
}

/**
 * UNCACHED fan-out. Exported for tests and for any non-request context (unstable_cache throws
 * without an incremental cache); application code should call `getCompanyPartnerTotals`.
 *
 * `window` is HALF-OPEN [start, end) — a Baku calendar month OR the fiscal quarter, whichever the
 * metric asking for it is measured over (see metrics.ts). The upstream `date_to` is an INCLUSIVE
 * calendar date, so the end is converted as the last Baku day inside the window.
 */
export async function computeCompanyPartnerTotals(
  db: PrismaClient,
  companyId: string,
  window: { start: Date; end: Date },
): Promise<PartnerTotals> {
  // THE BYPASS ITSELF. No `accountScopeWhere`: companyId is the only filter, plus a non-null
  // partner key so unlinked accounts are not even loaded. Company isolation is still absolute —
  // this reads one tenant and never crosses companies.
  //
  // Status is NOT filtered: a building that paid or logged in during the window contributed to the
  // company's quarter even if it has since churned, and dropping it would silently shrink history.
  const accounts: Account[] = await db.account.findMany({
    where: { companyId, externalPartnerKey: { not: null } },
    // Deterministic order, so which of two accounts wins a duplicate-partner race is stable
    // (company-analytics.ts gets the same guarantee from listAccounts' ordering).
    orderBy: [{ updatedAt: "desc" }, { id: "asc" }],
  });

  const dateFrom = bakuDate(window.start);
  // Half-open end → inclusive last Baku day. 1ms back lands on the previous Baku day by
  // construction, because Baku has no DST (see period-presets.ts).
  const dateTo = bakuDate(new Date(window.end.getTime() - 1));

  // Credential resolution, up front and synchronously, exactly as company-analytics.ts does it: an
  // account with no resolvable key — and, critically, one whose partner link is still PENDING
  // confirmation — resolves to null in `resolvePartnerCredentials` and never touches the network.
  // A decrypt throw on a dormant per-account override key is isolated here too.
  //
  // PARTNER DE-DUPLICATION. The partner namespace is GLOBAL (one shared X-API-Key; `?partner=<name>`
  // addresses the same upstream complex for everyone), and every figure here is a plain SUM, so two
  // accounts holding one partner name would double every total on the board.
  // `@@unique([externalPartnerKey])` makes that uninsertable now; this is defence in depth for rows
  // that predate the constraint. First account wins; the rest are counted as skipped, never hidden.
  const resolved: PartnerCredentials[] = [];
  let skipped = 0;
  const claimed = new Set<string>();
  for (const a of accounts) {
    let creds: PartnerCredentials | null;
    try {
      creds = resolvePartnerCredentials(a);
    } catch {
      skipped += 1; // decrypt / config failure
      continue;
    }
    if (!creds || claimed.has(creds.partner)) {
      skipped += 1; // not configured / pending link / duplicate partner
      continue;
    }
    claimed.add(creds.partner);
    resolved.push(creds);
  }

  // SUMMARY DATA ONLY: `pageSize: 1` because the payment ROWS are never read. Every figure above
  // comes from the summary, which is range-wide rather than page-scoped, so paging would be pure
  // bandwidth — and the rows carry payer identity this module must never hold.
  //
  // allSettled, not all: ONE partner erroring (bad key, unknown partner, timeout, malformed body)
  // must not fail the whole board. Failures are counted into `skippedAccounts` and the rest of the
  // company still reports.
  const settled = await Promise.allSettled(
    resolved.map((creds) =>
      fetchPartnerStats({
        baseUrl: creds.baseUrl,
        apiKey: creds.apiKey,
        partner: creds.partner,
        dateFrom,
        dateTo,
        page: 1,
        pageSize: 1,
      }),
    ),
  );

  const totals: PartnerTotals = {
    loggedInUsers: 0,
    activeUsers: 0,
    paymentsAmount: 0,
    skippedAccounts: skipped,
    contributedAccounts: 0,
  };

  for (const res of settled) {
    if (res.status === "rejected") {
      // Deliberately not inspecting `res.reason`: the per-error reasons are a per-account detail,
      // and this module returns none. The count is the whole signal.
      totals.skippedAccounts += 1;
      continue;
    }
    const s = res.value;
    totals.contributedAccounts += 1;
    totals.loggedInUsers += s.logged_in_users;
    // NOTE, AND A DELIBERATE DIVERGENCE FROM company-analytics.ts, which maps its `activeUsers`
    // onto `logged_in_users`. The OKR catalogue has BOTH "App installs with login" and "Active app
    // users" as separate key results, so they cannot be the same number here; `activeUsers` is the
    // API's own `active_users` field.
    totals.activeUsers += s.active_users;
    totals.paymentsAmount += s.total_payments_amount;
  }

  return totals;
}

/**
 * Cached (300s) company partner totals, keyed on `companyId` + the REQUESTED WINDOW and nothing
 * else (see partnerWindowKey for why the window and not its first month).
 *
 * The key carries no caller identity on purpose: this runs BEFORE any money filtering, so two
 * people with different capabilities share one cache entry and the money gate is applied by the
 * service to the value it gets back. Keying on the caller would both fragment the cache and make
 * a capability part of a cache key, which is how a stale entry becomes a leak.
 *
 * Throws Next's "incrementalCache missing" invariant outside a request/render — call
 * `computeCompanyPartnerTotals` directly in scripts and tests.
 */
export function getCompanyPartnerTotals(
  db: PrismaClient,
  companyId: string,
  window: { start: Date; end: Date },
): Promise<PartnerTotals> {
  const cached = unstable_cache(
    () => computeCompanyPartnerTotals(db, companyId, window),
    ["okr-company-partner-totals", companyId, partnerWindowKey(window)],
    { revalidate: CACHE_SECONDS },
  );
  return cached();
}
