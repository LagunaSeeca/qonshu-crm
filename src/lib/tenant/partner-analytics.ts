import type { PrismaClient } from "@prisma/client";
import type { SessionUser } from "@/lib/auth/guards";
import { NotFoundError, assertCan, can } from "@/lib/auth/guards";
import { getAccountForView } from "./accounts";
import { bakuToday } from "@/lib/baku-time";
import { inclusiveEndDate } from "@/lib/reports/period";
import { fetchPartnerStats } from "@/lib/partner-api/client";
import { fetchAllPayments, countUniquePayers } from "./partner-payments";
import { resolvePartnerCredentials, type PartnerCredentials } from "@/lib/partner-api/credentials";
import { InvalidApiKeyError, UnknownPartnerError } from "@/lib/partner-api/errors";
import type { PartnerStatsResponse } from "@/lib/partner-api/schema";

// LIVE-ONLY analytics for a single account. Every value here is fetched per request from the
// external Partner API and mapped straight to a DTO — NOTHING is persisted, cached, or read from
// a local table. The decrypted apiKey never leaves this module: it goes only to fetchPartnerStats
// (which puts it in the X-API-Key header) and is never placed on any DTO returned to the client.

export type AnalyticsStatus =
  | "ok"
  | "not-configured" // account has no partner name and/or no resolvable API key — never call the API
  | "invalid-key" // upstream rejected the API key (HTTP 401)
  | "unknown-partner" // upstream does not recognize this partner (HTTP 404)
  | "unavailable"; // network / timeout / 5xx / malformed body / decrypt failure

type MethodRow = { method: string; amount: number };
type CategoryRow = { category: string; amount: number };

export type AccountKpis = {
  activeUsers: number; // Partner API `logged_in_users` — users active on the app
  uniquePayingUsers: number; // DISTINCT online (CARD) payers in the range — a count only, no identities
  totalUsers: number;
  totalDebt: number; // current debt snapshot from `total_debt` (the historical debt trend is gone)
  paymentsCount: number;
  paymentsAmount: number;
  utilityCount: number;
  utilityAmount: number;
};

export type AccountInstalls = {
  total: number; // `total_installations` — the frontend labels this "Active on App"
  ios: number;
  android: number;
  activated: number;
  activationRate: number;
};

export type AccountAnalytics = {
  status: AnalyticsStatus;
  kpis: AccountKpis;
  installs: AccountInstalls;
  byMethod: MethodRow[];
  byCategory: CategoryRow[]; // five categories: APARTMENT | PARKING | PROPERTY | OFFICE | UTILITY
};

// The money half of a building's Analytics tab, named ONCE so the money-free mirror below is
// derived from the real shape with Omit and the two can never drift apart (the same pattern as
// UnitMoney in src/lib/tenant/account-objects.ts). `uniquePayingUsers` counts heads but is
// computed from the payment rows and states a payment fact, so it belongs here — see the note on
// CompanyTotalsMoney in ./company-analytics.ts.
export type AccountKpisMoney = Pick<
  AccountKpis,
  "totalDebt" | "paymentsCount" | "paymentsAmount" | "utilityCount" | "utilityAmount" | "uniquePayingUsers"
>;
const MONEY_KPI_KEYS = [
  "totalDebt",
  "paymentsCount",
  "paymentsAmount",
  "utilityCount",
  "utilityAmount",
  "uniquePayingUsers",
] as const satisfies readonly (keyof AccountKpisMoney)[];

// What a caller with `view_usage_analytics` but NOT `view_money_analytics` (today: MEMBER, the
// sales manager) gets: the building's app-user and install figures, and no money key at all —
// absent, not 0, because a 0 renders as "₼0" and a reader acts on it. `byMethod`/`byCategory` are
// pure amount breakdowns, so the KEYS are gone rather than emptied.
export type AccountAnalyticsNoMoney = {
  status: AnalyticsStatus;
  kpis: Omit<AccountKpis, keyof AccountKpisMoney>;
  installs: AccountInstalls;
};

export type AccountAnalyticsResult = AccountAnalytics | AccountAnalyticsNoMoney;

// Runtime narrowing for consumers of getAccountAnalytics (and its tests). A property test, not a
// cast: `totalDebt` is one of the AccountKpisMoney keys, so it is absent on the money-free shape
// by construction — exactly the shape of `reportHasMoney` in ./reports.ts. Additive: no caller
// behaviour changes, it only lets a holder of the full DTO prove it holds the full DTO.
export function accountAnalyticsHasMoney(a: AccountAnalyticsResult): a is AccountAnalytics {
  return "totalDebt" in a.kpis;
}

export type AccountPayments = {
  status: AnalyticsStatus;
  rows: {
    id: string;
    occurredAt: string;
    amount: number;
    method: string;
    category: string;
    userName: string;
  }[];
  total: number;
  page: number;
  pageCount: number;
};

// invalid-key / unknown-partner are surfaced verbatim so the UI can guide the fix; everything
// else (network, timeout, 5xx, non-JSON, zod validation, or a decrypt failure) collapses to a
// single "unavailable". No cause is ever echoed onward — it may carry the URL or secret material.
function statusForError(e: unknown): AnalyticsStatus {
  if (e instanceof InvalidApiKeyError) return "invalid-key";
  if (e instanceof UnknownPartnerError) return "unknown-partner";
  return "unavailable";
}

function emptyAnalytics(status: AnalyticsStatus): AccountAnalytics {
  return {
    status,
    kpis: { activeUsers: 0, uniquePayingUsers: 0, totalUsers: 0, totalDebt: 0, paymentsCount: 0, paymentsAmount: 0, utilityCount: 0, utilityAmount: 0 },
    installs: { total: 0, ios: 0, android: 0, activated: 0, activationRate: 0 },
    byMethod: [],
    byCategory: [],
  };
}

function mapStats(s: PartnerStatsResponse, uniquePayingUsers: number): AccountAnalytics {
  const activationRate =
    s.total_installations > 0 ? Math.round((s.logged_in_users / s.total_installations) * 1000) / 10 : 0;
  return {
    status: "ok",
    kpis: {
      activeUsers: s.logged_in_users,
      uniquePayingUsers,
      totalUsers: s.total_users,
      totalDebt: s.total_debt,
      paymentsCount: s.total_payments_count,
      paymentsAmount: s.total_payments_amount,
      utilityCount: s.utility_payments_count,
      utilityAmount: s.utility_payments_amount,
    },
    installs: {
      total: s.total_installations,
      ios: s.ios_installations,
      android: s.android_installations,
      activated: s.logged_in_users,
      activationRate,
    },
    // Only per-method / per-category AMOUNTS are exposed by the aggregate endpoint (no counts),
    // and the breakdown UI renders amounts only.
    byMethod: [
      { method: "CARD", amount: s.amount_by_card },
      { method: "MANUAL", amount: s.amount_by_manual },
      { method: "CASH", amount: s.amount_by_cash },
    ],
    byCategory: [
      { category: "APARTMENT", amount: s.apartment_payments_amount },
      { category: "PARKING", amount: s.parking_payments_amount },
      { category: "PROPERTY", amount: s.property_payments_amount },
      { category: "OFFICE", amount: s.office_payments_amount },
      { category: "UTILITY", amount: s.utility_payments_amount },
    ],
  };
}

// Remove the money keys from one KPI block. `delete` on a shallow copy, so they are genuinely
// ABSENT from the object — not present-and-undefined, which JSON.stringify would also drop but
// which a `"totalDebt" in kpis` check would read as present.
function stripKpiMoney(kpis: AccountKpis): Omit<AccountKpis, keyof AccountKpisMoney> {
  const copy = { ...kpis } as Record<string, unknown>;
  for (const k of MONEY_KPI_KEYS) delete copy[k];
  return copy as Omit<AccountKpis, keyof AccountKpisMoney>;
}

function usageOnly(a: AccountAnalytics): AccountAnalyticsNoMoney {
  return { status: a.status, kpis: stripKpiMoney(a.kpis), installs: a.installs };
}

export async function getAccountAnalytics(
  db: PrismaClient,
  user: SessionUser,
  accountId: string,
  range: { from: Date; to: Date },
): Promise<AccountAnalyticsResult> {
  // WHO MAY SEE THIS BUILDING AT ALL is decided below by getAccount (accountScopeWhere: a MEMBER
  // reaches the buildings they manage or are assigned, inside their own team; a COMPANY_ADMIN
  // their team; a SUPER_ADMIN the company). That scope is NOT widened here.
  //
  // WHAT they see is these two actions. `view_usage_analytics` is the gate on the tab — app
  // users, installs, activation — and refuses only ONBOARDING, which is in neither action.
  // `view_money_analytics` decides whether the money half is returned at all; without it the
  // result is AccountAnalyticsNoMoney (no debt, no payment count/amount, no utility, no
  // per-method/per-category breakdown, no distinct-payer count).
  //
  // Gated in the SERVICE because the account page is a server component that calls this and hands
  // the DTO to a client component as props — a route-only gate would still ship every figure to the
  // browser. Asserted before the scope lookup: id-independent, so no 403/404 oracle.
  assertCan(user, "view_usage_analytics");
  const withMoney = can(user, "view_money_analytics");
  const acc = await getAccountForView(db, user, accountId); // tenancy chokepoint: foreign account -> null
  if (!acc) throw new NotFoundError("account not in scope");

  // THIS IS A PURE READ. It used to end with a WRITE hiding inside it — tryAutoLink, which
  // re-resolved the account's name against the live upstream list and set externalPartnerKey, the
  // one field that decides which complex's debt, payments and unit-level owner names/phones an
  // account may read. It existed only to recover a link lost to a Django outage at creation time,
  // which the approval gate makes impossible (the create path no longer calls the upstream at
  // all), so it is gone along with the upstream fan-out it fired on every refresh of this tab.
  //
  // A PENDING link reaches resolvePartnerCredentials and comes back null, exactly like no link at
  // all, so this returns "not-configured" until it is confirmed on /partner-links — by the
  // account team's own admin, or by the owner.

  // One `empty`/`map` helper pair, narrowed to the caller's shape at the end of each branch, so
  // the aggregation logic is not duplicated per role.
  const empty = (s: AnalyticsStatus): AccountAnalyticsResult =>
    withMoney ? emptyAnalytics(s) : usageOnly(emptyAnalytics(s));

  let creds: PartnerCredentials | null;
  try {
    creds = resolvePartnerCredentials(acc);
  } catch {
    return empty("unavailable"); // decrypt failure — do not leak the cause
  }
  if (!creds) return empty("not-configured");

  const params = {
    baseUrl: creds.baseUrl,
    apiKey: creds.apiKey,
    partner: creds.partner,
    // Baku calendar days, the last one inclusive; `range` is half-open (see resolvePeriod).
    dateFrom: bakuToday(range.from),
    dateTo: inclusiveEndDate(range.to),
  };

  try {
    // A MONEY-FREE CALLER PAGES NOTHING. fetchAllPayments chases up to MAX_PAGES (20) pages of
    // payment rows, and the only figure here that needs them is uniquePayingUsers — which is
    // money and is therefore absent for this caller. Every usage figure comes from the page-1
    // summary, which is range-wide. So one upstream request instead of up to twenty.
    if (!withMoney) {
      const summary = await fetchPartnerStats({ ...params, page: 1, pageSize: 1 });
      return usageOnly(mapStats(summary, 0));
    }
    // Pages every payment in the range (live, not persisted) ONLY to count distinct payers; the
    // range-wide aggregates come from the page-1 summary. Rows themselves are never returned here.
    const all = await fetchAllPayments(params);
    return mapStats(all.summary, countUniquePayers(all.payments));
  } catch (e) {
    return empty(statusForError(e));
  }
}

export async function listAccountPayments(
  db: PrismaClient,
  user: SessionUser,
  accountId: string,
  opts: { from: Date; to: Date; page?: number; pageSize?: number },
): Promise<AccountPayments> {
  // Payer names + amounts per payment: not for MEMBER. Gated in the service (throws
  // ForbiddenError -> 403) before any scope lookup or upstream call.
  //
  // `view_financials` as well, and not redundantly: view_payment_detail already excludes ONBOARDING
  // today, but the two actions answer different questions ("may you see WHO paid" vs "may you see
  // money at all") and a future widening of payment detail must not be able to hand an onboarding
  // user a payment ledger as a side effect. Asserting both keeps each rule enforced by the action
  // that states it.
  assertCan(user, "view_financials");
  assertCan(user, "view_payment_detail");
  const acc = await getAccountForView(db, user, accountId);
  // Fail closed: a foreign / out-of-scope account yields an empty page, never another partner's
  // transactions.
  if (!acc) return { status: "not-configured", rows: [], total: 0, page: opts.page ?? 1, pageCount: 0 };

  let creds: PartnerCredentials | null;
  try {
    creds = resolvePartnerCredentials(acc);
  } catch {
    return { status: "unavailable", rows: [], total: 0, page: opts.page ?? 1, pageCount: 0 };
  }
  if (!creds) return { status: "not-configured", rows: [], total: 0, page: opts.page ?? 1, pageCount: 0 };

  try {
    const stats = await fetchPartnerStats({
      baseUrl: creds.baseUrl,
      apiKey: creds.apiKey,
      partner: creds.partner,
      dateFrom: bakuToday(opts.from),
      dateTo: inclusiveEndDate(opts.to),
      page: opts.page,
      pageSize: opts.pageSize,
    });
    return {
      status: "ok",
      rows: stats.payments.map((p) => ({
        id: p.id,
        occurredAt: p.date,
        amount: p.amount,
        method: p.method,
        category: p.category,
        userName: p.user_name,
      })),
      total: stats.payments_total_count,
      page: stats.payments_page,
      pageCount: stats.payments_page_count,
    };
  } catch (e) {
    return { status: statusForError(e), rows: [], total: 0, page: opts.page ?? 1, pageCount: 0 };
  }
}
