import type { PrismaClient, Account } from "@prisma/client";
import type { SessionUser } from "@/lib/auth/guards";
import { assertCan, can, NotFoundError } from "@/lib/auth/guards";
import { listAccounts, listAccountsForView, getAccount, getAccountForView } from "./accounts";
import { bakuToday } from "@/lib/baku-time";
import { inclusiveEndDate } from "@/lib/reports/period";
import { fetchAllPayments, countUniquePayers, type AllPayments } from "./partner-payments";
import { fetchPartnerStats } from "@/lib/partner-api/client";
import { resolvePartnerCredentials, type PartnerCredentials } from "@/lib/partner-api/credentials";
import {
  InvalidApiKeyError,
  UnknownPartnerError,
  PartnerApiUnavailableError,
} from "@/lib/partner-api/errors";

// Company-wide analytics as a LIVE fan-out. Nothing is persisted or read from local mock
// tables: for every partner-configured account we call the external Partner API once for the
// selected range and aggregate the per-account summaries in memory. One account failing (bad
// key, unknown partner, timeout, malformed body) is isolated and reported — never fatal.

// Fixed display order for the aggregate breakdowns. Methods mirror the API's per-method amount
// fields; categories are the five unit types the API reports — PROPERTY and OFFICE included
// alongside the residential three.
const METHOD_ORDER = ["CARD", "MANUAL", "CASH"] as const;
const CATEGORY_ORDER = ["APARTMENT", "PARKING", "PROPERTY", "OFFICE", "UTILITY"] as const;
type MethodKey = (typeof METHOD_ORDER)[number];
type CategoryKey = (typeof CATEGORY_ORDER)[number];

export type AccountSkipReason =
  | "not_configured"
  | "duplicate_partner"
  | "invalid_key"
  | "unknown_partner"
  | "unavailable"
  | "error";

export type AccountFetchStatus = {
  accountId: string;
  accountName: string;
  status: "ok" | "skipped";
  reason?: AccountSkipReason;
};

export type PartnerRow = {
  accountId: string;
  accountName: string;
  appUsers: number;
  installs: number;
  engagedUsers: number;
  paymentsCount: number;
  paymentsAmount: number;
};

// ---------------------------------------------------------------------------------------------
// THE TWO SHAPES THIS SERVICE RETURNS, AND WHY THE MONEY-FREE ONE IS A TYPE AND NOT A FLAG.
//
// A caller that holds `view_usage_analytics` but NOT `view_money_analytics` (today: MEMBER, the
// sales manager) gets a DTO with every money key genuinely ABSENT — not 0, not null. A 0 still
// leaks the shape and renders as "₼0", which a reader acts on, so the strip is enforced in the
// TYPE as well as at runtime: the money keys are named once, in Pick, and the money-free mirrors
// are derived with Omit, so a new money field cannot be added to one and forgotten in the other.
// Same pattern as src/lib/tenant/account-objects.ts (UnitMoney / NormalizedUnitNoMoney).
// ---------------------------------------------------------------------------------------------
type Totals = {
  accounts: number;
  appUsers: number;
  activeUsers: number;
  uniquePayingUsers: number;
  uniquePayingUsersPartial: boolean;
  engagedUsers: number;
  totalDebt: number;
  installs: number;
  iosInstalls: number;
  androidInstalls: number;
  loggedInUsers: number;
  activationRate: number;
  paymentsCount: number;
  paymentsAmount: number;
  utilityCount: number;
  utilityAmount: number;
};

// `uniquePayingUsers` IS MONEY HERE even though it is a head count: it is computed from the
// payment rows themselves (countUniquePayers over every CARD payment in the range), it is the
// only figure on this page that needs them, and "unique PAYING users" is a payment fact about the
// building. Dropping it is also what lets a money-free caller skip the payment paging entirely —
// see `summaryOnly` below.
export type CompanyTotalsMoney = Pick<
  Totals,
  | "totalDebt"
  | "paymentsCount"
  | "paymentsAmount"
  | "utilityCount"
  | "utilityAmount"
  | "uniquePayingUsers"
  | "uniquePayingUsersPartial"
>;
const MONEY_TOTAL_KEYS = [
  "totalDebt",
  "paymentsCount",
  "paymentsAmount",
  "utilityCount",
  "utilityAmount",
  "uniquePayingUsers",
  "uniquePayingUsersPartial",
] as const satisfies readonly (keyof CompanyTotalsMoney)[];

export type PartnerRowMoney = Pick<PartnerRow, "paymentsCount" | "paymentsAmount">;
const MONEY_PARTNER_KEYS = ["paymentsCount", "paymentsAmount"] as const satisfies readonly (keyof PartnerRowMoney)[];
export type PartnerRowNoMoney = Omit<PartnerRow, keyof PartnerRowMoney>;

// Per-ROW narrowing, for a consumer holding one row out of the `partners` array rather than the
// whole DTO (the array itself is narrowed by `hasMoney` below). A property test, not a cast:
// `paymentsAmount` is a PartnerRowMoney key, absent on the money-free row by construction.
export function partnerRowHasMoney(r: PartnerRow | PartnerRowNoMoney): r is PartnerRow {
  return "paymentsAmount" in r;
}

type MethodRow = { method: MethodKey; amount: number };
type CategoryRow = { category: CategoryKey; amount: number };

// Everything that is the same for both roles: which accounts contributed, which were skipped and
// why, and the two Maps a second consumer reuses instead of re-paging the upstream. None of it is
// a money figure.
type AnalyticsBase = {
  accountStatuses: AccountFetchStatus[];
  contributed: number;
  skipped: number;
  paymentsByAccount: Map<string, PromiseSettledResult<AllPayments>> | null;
  partialByAccount: Map<string, boolean>;
};

export type CompanyAnalyticsFull = AnalyticsBase & {
  totals: Totals;
  byMethod: MethodRow[];
  byCategory: CategoryRow[];
  partners: PartnerRow[];
};

// No `byMethod` / `byCategory` KEY AT ALL (both are pure amount breakdowns, so an empty array
// would be a money table that happens to be empty), and the partner rows lose their two amount
// columns.
export type CompanyAnalyticsNoMoney = AnalyticsBase & {
  totals: Omit<Totals, keyof CompanyTotalsMoney>;
  partners: PartnerRowNoMoney[];
};

export type CompanyAnalytics = CompanyAnalyticsFull | CompanyAnalyticsNoMoney;

// Runtime narrowing for the two consumers in this layer (dashboard.ts, reports.ts). A property
// test, not a cast: the key is absent on the money-free shape by construction.
export function hasMoney(a: CompanyAnalytics): a is CompanyAnalyticsFull {
  return "totalDebt" in a.totals;
}

// Map a per-account failure to a stable, secret-free reason for the status list. Covers the
// typed Partner API errors plus decrypt/zod-validation failures (the catch-all "error").
function skipReason(err: unknown): AccountSkipReason {
  if (err instanceof InvalidApiKeyError) return "invalid_key";
  if (err instanceof UnknownPartnerError) return "unknown_partner";
  if (err instanceof PartnerApiUnavailableError) return "unavailable";
  return "error";
}

// Page 1 only, in the AllPayments shape so one code path aggregates both roles. `pageSize: 1`
// because the rows are thrown away: the summary fields the usage figures come from are
// range-wide, not page-scoped, so asking for 500 rows we never read is pure bandwidth. `payments`
// is empty and `partial` is false BY CONSTRUCTION — nothing was paged, so nothing was truncated,
// and `partial` only ever described payment-ROW detail, which this caller has none of.
const SUMMARY_PAGE_SIZE = 1;
async function summaryOnly(params: {
  baseUrl?: string;
  apiKey: string;
  partner: string;
  dateFrom: string;
  dateTo: string;
}): Promise<AllPayments> {
  const summary = await fetchPartnerStats({ ...params, page: 1, pageSize: SUMMARY_PAGE_SIZE });
  return { summary, payments: [], partial: false };
}

export async function getCompanyAnalytics(
  db: PrismaClient,
  user: SessionUser,
  range: { from: Date; to: Date },
  // `includePayments` makes the fan-out's raw per-account results available to the caller via
  // `paymentsByAccount` INSTEAD OF the caller paging the same partner/range a second time. It is
  // opt-in because the rows carry payer identity (user_id / user_name): only a caller that gates
  // detail on `view_payment_detail` may ask for them (today: getReport). Nothing is persisted.
  //
  // `readScope` widens a COMPANY_ADMIN from their own team to every building (accountReadScopeWhere).
  // Passed by the surfaces that SHOW analytics: /analytics, its API and the dashboard's building and
  // usage tiles. Off by default, so the reports keep matching their team-scoped rows.
  opts?: { accountId?: string; includePayments?: boolean; readScope?: boolean },
): Promise<CompanyAnalytics> {
  // TWO GATES, AND THE SECOND ONE CHANGES THE RETURN TYPE.
  //
  // `view_usage_analytics` is the gate on the PAGE: app users, installs, activation, engagement,
  // per-account rows. Everyone but ONBOARDING holds it, so a denied caller is still only the
  // onboarding role (it is in neither action) — and view_financials is untouched elsewhere.
  //
  // `view_money_analytics` decides whether the MONEY half is assembled at all. A caller without
  // it gets CompanyAnalyticsNoMoney: no totalDebt, no payment count/amount, no utility, no
  // byMethod/byCategory, no per-partner amount, no distinct-payer count. Not zeroed — absent.
  //
  // Asserted FIRST, before any scope resolution or upstream fan-out: id-independent, so it is not a
  // 403/404 oracle, and a denied caller costs no network calls. This is also the gate the partner
  // portal and the dashboard inherit — getDashboardStats and getReport both route their partner
  // KPIs through this one function.
  assertCan(user, "view_usage_analytics");
  const withMoney = can(user, "view_money_analytics");
  // Scope resolution — same chokepoint rules as before: PARTNER_VIEWER is pinned to their own
  // account (a sentinel that matches nothing when unset → fail closed); admin/member may pass
  // an optional single-account filter, validated through getAccount so a foreign id 404s
  // upstream instead of silently widening to company-wide.
  // Every branch resolves through a scope-aware reader (listAccounts / getAccount, both built on
  // accountScopeWhere), so the fan-out below can only reach accounts the caller may see: a member
  // their managed accounts, a team admin their team (every team with `readScope`), a partner exactly
  // their own account.
  const list = opts?.readScope ? listAccountsForView : listAccounts;
  const getOne = opts?.readScope ? getAccountForView : getAccount;
  let accounts: Account[];
  if (user.role === "PARTNER_VIEWER") {
    accounts = await list(db, user); // pinned to user.accountId; empty when unset
  } else if (opts?.accountId) {
    const acc = await getOne(db, user, opts.accountId);
    if (!acc) throw new NotFoundError("account not in scope");
    accounts = [acc];
  } else {
    accounts = await list(db, user);
  }

  // The Partner API takes plain YYYY-MM-DD bounds.
  // Baku calendar days (a Baku day starts at 20:00Z the day before); `range.to` is half-open.
  const dateFrom = bakuToday(range.from);
  const dateTo = inclusiveEndDate(range.to);

  // Resolve credentials for every account up front, synchronously. An account with no partner
  // name (or no resolvable key — no env PARTNER_API_KEY and no per-account override) never
  // touches the network; it's reported as skipped so the page can explain why it's absent from
  // the totals. A decrypt failure on a (dormant) per-account override key is isolated the same
  // way, immediately, without attempting the call.
  const resolved: { account: Account; creds: PartnerCredentials }[] = [];
  const statuses: AccountFetchStatus[] = [];
  // Defensive dedup by partner name. The partner namespace is global (one shared X-API-Key, so
  // `?partner=<name>` is the same upstream complex for everyone), and every figure below is a
  // plain SUM over accounts — so two accounts pointing at one partner would silently double every
  // total on this page. `@@unique([externalPartnerKey])` now prevents that at the DB, so this is
  // defence in depth for rows predating the constraint. First account wins (listAccounts() hands
  // them over newest-updated first, with id breaking ties); the rest are reported, not hidden.
  const claimed = new Set<string>();
  for (const a of accounts) {
    let creds: PartnerCredentials | null;
    try {
      creds = resolvePartnerCredentials(a);
    } catch {
      statuses.push({ accountId: a.id, accountName: a.name, status: "skipped", reason: "error" });
      continue;
    }
    if (!creds) {
      statuses.push({ accountId: a.id, accountName: a.name, status: "skipped", reason: "not_configured" });
      continue;
    }
    if (claimed.has(creds.partner)) {
      statuses.push({ accountId: a.id, accountName: a.name, status: "skipped", reason: "duplicate_partner" });
      continue;
    }
    claimed.add(creds.partner);
    resolved.push({ account: a, creds });
  }

  // Fan out across every resolved account IN PARALLEL. allSettled keeps one account's rejection
  // (bad key / unknown partner / timeout / malformed body) from failing the batch, and preserves
  // order so settled[i] lines up with resolved[i].
  //
  // A MONEY-FREE CALLER PAGES NOTHING. fetchAllPayments chases up to MAX_PAGES (20) pages of
  // payment rows per account, and the ONLY figure on this page that needs those rows is
  // uniquePayingUsers — which is money and is therefore absent for this caller. Every usage
  // figure comes from the page-1 summary, which covers the full range. So a member's fan-out is
  // ONE request per account instead of up to twenty: strictly fewer upstream calls, never more.
  const settled = await Promise.allSettled(
    resolved.map(({ creds }) => {
      const params = {
        baseUrl: creds.baseUrl,
        apiKey: creds.apiKey,
        partner: creds.partner,
        dateFrom,
        dateTo,
      };
      return withMoney ? fetchAllPayments(params) : summaryOnly(params);
    }),
  );

  // Aggregators seeded to zero so an all-skipped company still yields a valid, empty page.
  const totals: Totals = {
    accounts: 0,
    appUsers: 0,
    activeUsers: 0,
    uniquePayingUsers: 0,
    uniquePayingUsersPartial: false, // true when payment paging was truncated, so the count is a floor
    engagedUsers: 0,
    totalDebt: 0,
    installs: 0,
    iosInstalls: 0,
    androidInstalls: 0,
    loggedInUsers: 0,
    activationRate: 0,
    paymentsCount: 0,
    paymentsAmount: 0,
    utilityCount: 0,
    utilityAmount: 0,
  };
  const methodAmounts: Record<MethodKey, number> = { CARD: 0, MANUAL: 0, CASH: 0 };
  const categoryAmounts: Record<CategoryKey, number> = {
    APARTMENT: 0,
    PARKING: 0,
    PROPERTY: 0,
    OFFICE: 0,
    UTILITY: 0,
  };
  const partners: PartnerRow[] = [];
  // Keyed by accountId and keeping the SETTLED result (rejections included) so a second consumer
  // reproduces this fan-out's outcome — successes, per-error reasons and `partial` alike —
  // without re-issuing a single upstream request. Null unless the caller asked for it.
  //
  // AND IT IS FORCED TO NULL FOR A MONEY-FREE CALLER, whatever they asked for. Its contract is
  // "only a caller that gates detail on view_payment_detail may ask for them"; that roster is
  // exactly view_money_analytics', so for anyone else there are no rows to hand over (the
  // summary-only fan-out above fetched none) and the request can only be a mistake. Failing it
  // closed here keeps that from becoming a leak if a future caller forgets the gate.
  const paymentsByAccount: Map<string, PromiseSettledResult<AllPayments>> | null =
    opts?.includePayments && withMoney ? new Map() : null;
  // accountId -> "this account's payment paging was TRUNCATED" (a later page failed, or the page
  // cap was hit), straight off this fan-out. ALWAYS populated, unlike paymentsByAccount, because
  // it is NON-IDENTITY-BEARING BY CONSTRUCTION: an account id and a boolean, no payment row, no
  // user_id, no user_name. That is what lets a caller WITHOUT view_payment_detail (a MEMBER's
  // report) reproduce this fan-out's per-account outcome instead of paging the upstream a second
  // time — and losing the per-account `partial` status is exactly what it prevents.
  const partialByAccount = new Map<string, boolean>();

  settled.forEach((res, i) => {
    const a = resolved[i].account;
    paymentsByAccount?.set(a.id, res);
    if (res.status === "fulfilled") partialByAccount.set(a.id, res.value.partial);
    if (res.status === "rejected") {
      statuses.push({
        accountId: a.id,
        accountName: a.name,
        status: "skipped",
        reason: skipReason(res.reason),
      });
      return;
    }
    const s = res.value.summary;
    statuses.push({ accountId: a.id, accountName: a.name, status: "ok" });

    totals.accounts += 1;
    totals.appUsers += s.total_users;
    // "Active users" = users active ON THE APP = the API's logged_in_users (NOT active_users).
    totals.activeUsers += s.logged_in_users;
    // DISTINCT online (CARD) payers in the requested range, summed per account (user ids are
    // per-partner, so they never merge across accounts). Count only — no ids leave this module.
    totals.uniquePayingUsers += countUniquePayers(res.value.payments);
    if (res.value.partial) totals.uniquePayingUsersPartial = true;
    totals.engagedUsers += s.engaged_users;
    totals.totalDebt += s.total_debt;
    totals.installs += s.total_installations;
    totals.iosInstalls += s.ios_installations;
    totals.androidInstalls += s.android_installations;
    totals.loggedInUsers += s.logged_in_users;
    totals.paymentsCount += s.total_payments_count;
    totals.paymentsAmount += s.total_payments_amount;
    totals.utilityCount += s.utility_payments_count;
    totals.utilityAmount += s.utility_payments_amount;

    methodAmounts.CARD += s.amount_by_card;
    methodAmounts.MANUAL += s.amount_by_manual;
    methodAmounts.CASH += s.amount_by_cash;

    categoryAmounts.APARTMENT += s.apartment_payments_amount;
    categoryAmounts.PARKING += s.parking_payments_amount;
    categoryAmounts.PROPERTY += s.property_payments_amount;
    categoryAmounts.OFFICE += s.office_payments_amount;
    categoryAmounts.UTILITY += s.utility_payments_amount;

    partners.push({
      accountId: a.id,
      accountName: a.name,
      appUsers: s.total_users,
      installs: s.total_installations,
      engagedUsers: s.engaged_users,
      paymentsCount: s.total_payments_count,
      paymentsAmount: s.total_payments_amount,
    });
  });

  // Activation rate from the summed totals (not averaged per account) so it stays a true
  // company-wide logged-in / installs ratio; one decimal place, guarded against /0.
  totals.activationRate =
    totals.installs > 0 ? Math.round((totals.loggedInUsers / totals.installs) * 1000) / 10 : 0;

  const contributed = totals.accounts;
  const skipped = statuses.filter((st) => st.status === "skipped").length;
  const base: AnalyticsBase = {
    accountStatuses: statuses,
    contributed,
    skipped,
    // Opt-in (see `includePayments`). Null for every page that only needs the aggregates, so no
    // payment row — and no Map, which would not survive serialization — reaches RSC props.
    paymentsByAccount,
    // Always present, and safe for any caller — see where it is built. Like paymentsByAccount it
    // is a Map, so a server page must not put it straight into RSC props.
    partialByAccount,
  };

  if (!withMoney) {
    // The strip is a `delete` on a shallow copy, so the keys are genuinely ABSENT rather than
    // present-and-undefined: `JSON.stringify` drops both, but a `"totalDebt" in totals` check —
    // and `hasMoney` above — reads present-and-undefined as present.
    const usageTotals = { ...totals } as Record<string, unknown>;
    for (const k of MONEY_TOTAL_KEYS) delete usageTotals[k];
    return {
      ...base,
      totals: usageTotals as Omit<Totals, keyof CompanyTotalsMoney>,
      // SORTED BY appUsers, not by amount: the amount is gone, so the old comparator would have
      // ordered every row by `undefined - undefined` (NaN) and left the table in fetch order.
      partners: partners
        .map((p) => {
          const row = { ...p } as Record<string, unknown>;
          for (const k of MONEY_PARTNER_KEYS) delete row[k];
          return row as PartnerRowNoMoney;
        })
        .sort((a, b) => b.appUsers - a.appUsers),
    };
  }

  const byMethod = METHOD_ORDER.map((method) => ({ method, amount: methodAmounts[method] }));
  const byCategory = CATEGORY_ORDER.map((category) => ({ category, amount: categoryAmounts[category] }));
  partners.sort((a, b) => b.paymentsAmount - a.paymentsAmount);

  return { ...base, totals, byMethod, byCategory, partners };
}
