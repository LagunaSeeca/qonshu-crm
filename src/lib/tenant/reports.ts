import type { PrismaClient, Account } from "@prisma/client";
import type { SessionUser } from "@/lib/auth/guards";
import { NotFoundError, can } from "@/lib/auth/guards";
import { getAccount, listAccounts } from "./accounts";
import { bakuToday } from "@/lib/baku-time";
import { inclusiveEnd, inclusiveEndDate } from "@/lib/reports/period";
import {
  getDashboardStats,
  hasFinance,
  type DashboardStats,
  type DashboardStatsNoMoney,
} from "./dashboard";
import { listCompanySettlements } from "./settlements";
import { createTranslator, type MessageKey, type Translator } from "@/lib/i18n/core";
import { periodLabel } from "@/lib/i18n/server-text";
import { fetchAllPayments } from "./partner-payments";
import { getCompanyAnalytics, hasMoney, type PartnerRow as AnalyticsPartnerRow } from "./company-analytics";
import { resolvePartnerCredentials, type PartnerCredentials } from "@/lib/partner-api/credentials";
import {
  InvalidApiKeyError,
  UnknownPartnerError,
  PartnerApiUnavailableError,
} from "@/lib/partner-api/errors";
import type {
  PaymentMethod,
  PaymentCategory,
  PartnerPayment,
} from "@/lib/partner-api/schema";

// Reports are now a LIVE read: the per-partner payment figures and the flattened payment-level
// detail come from the external Partner API for the requested range — NOT from a persisted
// `partnerPayment` table. Nothing fetched here is written back to the DB. The KPI Summary block
// still comes from `getDashboardStats` (the shared Dashboard computation, migrated on its own
// slice), and Collected/Transferred/Owed still come from the company Settlement ledger — those
// are company-owned CRM records, not partner-app payments, and the Partner API cannot supply them.

export type PartnerRow = {
  accountId: string;
  accountName: string;
  paymentsCount: number; // LIVE — Partner API total_payments_count for the range
  paymentsAmount: number; // LIVE — Partner API total_payments_amount for the range
  // Settlement figures (live card takings + the company's own transfer ledger). PRESENT ONLY when
  // the caller can("view_settlements"); for a MEMBER the keys are absent from the row entirely —
  // not 0 — so they are absent from the JSON, the CSV and the RSC props. Same rule as `payments`.
  //
  // `collected`/`owed` are ALSO absent for an account whose card total could not be established
  // (see AccountSettlement.collected): a 0 there is a money figure a reader would act on. A
  // consumer must render the absence as "unknown", never as 0 or a blank cell.
  collected?: number;
  transferred?: number;
  owed?: number;
  /**
   * Which side holds this building's money. Present on the same terms as the three figures above.
   *
   * THIS IS WHY A BLANK `owed` IS NOT ALWAYS "UNKNOWN". For a SELF building Qonshu holds nothing
   * and therefore owes nothing, so the settlement service omits `owed` BY DESIGN rather than
   * because a fetch failed — two very different absences that would otherwise render identically.
   * A consumer showing `owed` must show this alongside it, or a reader will take the blank for
   * zero owed on a building that simply is not settled through Qonshu at all.
   */
  collectionMode?: "QONSHU" | "SELF";
};

// THE EXPORT MUST NOT BE THE BACK DOOR INTO WHAT THE PAGE HIDES. A caller with
// `view_usage_analytics` but NOT `view_money_analytics` (today: MEMBER, the sales manager) gets a
// report whose money keys are genuinely ABSENT — from the JSON, the RSC props AND the CSV. A 0
// would be worse than useless here: it reads as "this building took no payments", and a
// spreadsheet would total it.
//
// Derived with Omit over a Pick of the real row, so a money column added above cannot be
// forgotten here (the src/lib/tenant/account-objects.ts UnitMoney pattern).
export type PartnerRowMoney = Pick<PartnerRow, "paymentsCount" | "paymentsAmount">;
export type PartnerRowNoMoney = Omit<PartnerRow, keyof PartnerRowMoney>;

// Per-ROW narrowing, for a consumer holding one report row rather than the whole ReportResult
// (`toCsv` already does this inline with `"paymentsCount" in r`). A property test, not a cast:
// `paymentsAmount` is a PartnerRowMoney key, absent on the money-free row by construction.
export function partnerRowHasMoney(r: PartnerRow | PartnerRowNoMoney): r is PartnerRow {
  return "paymentsAmount" in r;
}

// One row per individual payment, flattened across every configured account (paginated live).
export type PaymentRow = {
  accountId: string;
  accountName: string;
  id: string;
  userId: string;
  userName: string;
  date: string;
  amount: number;
  method: PaymentMethod;
  category: PaymentCategory;
};

export type AccountReportReason =
  | "not_configured" // no partner name, or no resolvable key (env + override both absent) — never hit the network
  | "duplicate_partner" // another account already claimed this partner name — see dedup note below
  | "invalid_key" // Partner API rejected the key (401)
  | "unknown_partner" // Partner API does not recognize the partner (404)
  | "unavailable" // network failure / timeout / 5xx
  | "error" // decrypt or schema-validation failure
  | "partial"; // page 1 succeeded but some pages (or the page cap) dropped payment detail

export type AccountReportStatus = {
  accountId: string;
  accountName: string;
  status: "ok" | "partial" | "skipped";
  reason?: AccountReportReason;
};

export type Report = {
  label: string;
  scope: "ALL" | "PARTNER";
  accountName?: string;
  kpis: DashboardStats;
  partnerRows: PartnerRow[];
  // Row-level payment detail (payer name, amount, method). PRESENT ONLY when the caller
  // can("view_payment_detail"); for a MEMBER the key is absent from the object entirely, so it is
  // absent from the JSON, the CSV and the RSC props. Never `[]` — absent means "not permitted".
  payments?: PaymentRow[];
  accountStatuses: AccountReportStatus[];
};

// The money-free report. `payments` cannot even be optional here: view_payment_detail and
// view_money_analytics have the same roster, so a caller without the money half never holds
// payment detail either, and the key is gone rather than absent-but-declared.
export type ReportNoMoney = Omit<Report, "kpis" | "partnerRows" | "payments"> & {
  kpis: DashboardStatsNoMoney;
  partnerRows: PartnerRowNoMoney[];
};

export type ReportResult = Report | ReportNoMoney;

// Runtime narrowing for toCsv (and any other consumer). A property test, not a cast: on the
// money-free shape the key is absent by construction, and `finance` is the dashboard's own money
// key — see DashboardStatsNoMoney.
export function reportHasMoney(r: ReportResult): r is Report {
  return "finance" in r.kpis;
}

// Map a per-account failure to a stable, secret-free reason.
function skipReason(err: unknown): AccountReportReason {
  if (err instanceof InvalidApiKeyError) return "invalid_key";
  if (err instanceof UnknownPartnerError) return "unknown_partner";
  if (err instanceof PartnerApiUnavailableError) return "unavailable";
  return "error";
}

export async function getReport(
  db: PrismaClient,
  user: SessionUser,
  opts: { range: { from: Date; to: Date }; label: string; accountId?: string },
): Promise<ReportResult> {
  // Decided once, here in the service: the server page calls getReport directly, so a route-level
  // gate would not protect the RSC props. Payment rows are never even assembled for a member.
  const withDetail = can(user, "view_payment_detail");
  // Same reasoning for the cash figures: listCompanySettlements asserts view_settlements, which a
  // MEMBER does not hold, so calling it unconditionally made a member's whole report throw rather
  // than render the general statistics they may see. Skipped, not merely hidden.
  const withSettlements = can(user, "view_settlements");
  // THE SAME STRIP THE ANALYTICS PAGE APPLIES, so the CSV cannot leak what the page hides: no
  // per-partner payment count or amount, and KPIs that arrive money-free from getDashboardStats.
  // Decided here for the same reason as the two above — the server page calls getReport directly.
  const withMoney = can(user, "view_money_analytics");
  const scope: "ALL" | "PARTNER" = opts.accountId ? "PARTNER" : "ALL";

  // Access scoping is unchanged: PARTNER goes through the getAccount chokepoint (foreign id →
  // 404), ALL is company-scoped.
  let accounts: Account[];
  let accountName: string | undefined;
  if (scope === "PARTNER") {
    const acc = await getAccount(db, user, opts.accountId!);
    if (!acc) throw new NotFoundError("account not in scope");
    accounts = [acc];
    accountName = acc.name;
  } else {
    // Ordered so the partner dedup below has a deterministic winner rather than whatever the DB
    // returns — same as listAccounts() in ./accounts.ts and the cross-company read in
    // src/lib/platform/overview.ts. `id` breaks ties: equal updatedAt values would otherwise
    // hand the win to a different account run to run, moving rows between "counted" and
    // "duplicate partner" in the export for no reason.
    // Scoped (member = managed accounts, team admin = team) and ordered updatedAt desc, id asc.
    accounts = await listAccounts(db, user);
  }

  // The Partner API takes plain YYYY-MM-DD bounds.
  const dateFrom = bakuToday(opts.range.from);
  const dateTo = inclusiveEndDate(opts.range.to);

  // ONE live fan-out for the whole report. getDashboardStats would otherwise run
  // getCompanyAnalytics itself, and the row-level pass below used to page every partner a SECOND
  // time for the identical partner+range — ~40 upstream requests per account per render. The
  // analytics call keeps the per-account results (`includePayments`) and both consumers read them.
  //
  // `accountId` IS FORWARDED. Without it a single-account report took getCompanyAnalytics'
  // all-accounts branch: the header named one partner while every KPI below it described every
  // account in the caller's scope, and the live fan-out hit every partner to produce numbers the
  // report then never showed. `accounts` above is already narrowed to exactly this account, so
  // the analytics scope now matches the report's scope. (A PARTNER_VIEWER is pinned to their own
  // account inside getCompanyAnalytics regardless, so this is a no-op for them.)
  //
  // `includePayments` IS GATED ON view_payment_detail. The option hands back the raw payment rows,
  // which carry payer identity (user_id / user_name); its contract is that only a caller gating
  // detail on that permission may ask for them. A member's report discards the rows further down
  // (`if (!withDetail) return;`), so asking for them was a contract violation waiting to become a
  // leak the first time anything returned or logged `analytics`. The aggregates a member's report
  // still shows come from the page-1 summary, not the rows, so no figure changes.
  const analytics = await getCompanyAnalytics(db, user, opts.range, {
    ...(opts.accountId ? { accountId: opts.accountId } : {}),
    includePayments: withDetail,
  });
  const [kpis, settlements] = await Promise.all([
    getDashboardStats(db, user, opts.range, { analytics }),
    // The settlement figures must cover the REPORTED range, not the current month: called without
    // a period, listCompanySettlements defaults to currentSettlementPeriod(), which put this
    // month's Collected/Transferred/Owed next to (say) Q1's payment columns in one unlabelled row.
    withSettlements
      // CONVERTED THROUGH inclusiveEnd, not copied: `opts.range.to` is the EXCLUSIVE end of the
      // period while a SettlementPeriod's `to` is INCLUSIVE (settlements.ts:59-61). The raw value
      // made `isoDate` name the day AFTER the period, so the report's Collected column covered one
      // extra day of card payments. Same seam the dashboard uses — see inclusiveEnd's doc comment.
      // `collectingOnly` is not passed, for the dashboard's reason: it would strip SELF buildings'
      // Collected from the rows below, and the totals do not depend on it.
      ? listCompanySettlements(db, user, inclusiveEnd(opts.range))
      : null,
  ]);

  // Resolve credentials for every account up front, synchronously. An account with no partner
  // name (or no resolvable key — no env PARTNER_API_KEY and no per-account override) never
  // touches the network; it's reported as skipped so the export never silently drops a partner.
  // A decrypt failure on a (dormant) per-account override key is isolated the same way,
  // immediately, without attempting the call.
  const resolved: { account: Account; creds: PartnerCredentials }[] = [];
  const statuses: AccountReportStatus[] = [];
  // Defensive dedup by partner name, same reasoning as company-analytics.ts and
  // platform/overview.ts: the partner namespace is global (one shared X-API-Key, so
  // `?partner=<name>` is the same upstream complex for everyone), and every figure below is a
  // plain SUM over accounts — so two accounts pointing at one partner would silently double every
  // total (and duplicate every payment row) in this report. `@@unique([externalPartnerKey])` now
  // prevents that at the DB, so this is defence in depth for rows predating the constraint. First
  // account wins (newest-updated first, id breaking ties); the rest are reported, not hidden.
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

  // What this report needs to know about each account, assembled from the ONE fan-out above.
  // `rows` is empty for a caller without view_payment_detail — not a claim that the account took
  // no payments (the figures beside it are the page-1 summary totals, which cover the FULL range);
  // the rows are discarded for that caller further down regardless.
  // `count`/`amount` are OPTIONAL because a money-free caller's fan-out never produced them (and
  // must not have them invented as 0 further down): for that caller an outcome says only whether
  // the account contributed.
  type AccountOutcome =
    | { ok: true; count?: number; amount?: number; partial: boolean; rows: PartnerPayment[] }
    | { ok: false; reason: AccountReportReason };

  // EXACTLY ONE UPSTREAM FAN-OUT PER RENDER, FOR EVERY ROLE.
  //
  // With view_payment_detail the per-account rows come out of `analytics.paymentsByAccount`. A
  // caller WITHOUT it gets that map as null on purpose (it carries payer identity — see the
  // getCompanyAnalytics call above), so the per-account FIGURES are read off the same fan-out's
  // other outputs instead: `analytics.partners` (count/amount, both from the page-1 summary),
  // `analytics.accountStatuses` (per-account success / skip reason) and
  // `analytics.partialByAccount` (whether paging truncated). None of those holds a payment row, a
  // user_id or a user_name, so handing them to a MEMBER leaks nothing.
  //
  // Falling through to the per-account fetch below for a member instead would re-page EVERY
  // account — two full fan-outs per report. At ~30 linked accounts that was already over the
  // Vercel function timeout before the paymentsByAccount reuse landed, and members (sales
  // managers) are the heaviest users of /reports. So the no-detail path must never refetch.
  //
  // UNCHANGED BY THE MONEY SPLIT: the reuse is what took /reports from ~1230 upstream calls to
  // 630, and the money-free path makes it cheaper still rather than giving it up. A member's
  // analytics fan-out is now summary-only (one request per account, see company-analytics.ts), and
  // this function still issues NO fan-out of its own: the per-account outcome comes off
  // `analytics.accountStatuses`, exactly as before.
  const cached = analytics.paymentsByAccount;
  // Empty for a money-free caller: `analytics.partners` carries no amount columns for them, and
  // the rows below must show the absence rather than a fabricated 0.
  const analyticsPartnerById = new Map<string, AnalyticsPartnerRow>(
    hasMoney(analytics) ? analytics.partners.map((p) => [p.accountId, p]) : [],
  );
  const analyticsStatusById = new Map(analytics.accountStatuses.map((s) => [s.accountId, s]));

  const outcomes: AccountOutcome[] = await Promise.all(
    resolved.map(async ({ account, creds }): Promise<AccountOutcome> => {
      const hit = cached?.get(account.id);
      if (hit) {
        if (hit.status === "rejected") return { ok: false, reason: skipReason(hit.reason) };
        return {
          ok: true,
          count: hit.value.summary.total_payments_count,
          amount: hit.value.summary.total_payments_amount,
          partial: hit.value.partial,
          rows: hit.value.payments,
        };
      }
      // No rows map: same fan-out, aggregates only. AccountSkipReason is a subset of
      // AccountReportReason, so the upstream failure reason survives verbatim rather than
      // collapsing to a generic "error" — and `partial` survives too, which is the whole point of
      // partialByAccount.
      const st = analyticsStatusById.get(account.id);
      if (!cached && st) {
        if (st.status === "skipped") return { ok: false, reason: st.reason ?? "error" };
        const p = analyticsPartnerById.get(account.id);
        return {
          ok: true,
          // Absent, not 0, for a money-free caller — `analyticsPartnerById` is empty for them.
          ...(p ? { count: p.paymentsCount, amount: p.paymentsAmount } : {}),
          partial: analytics.partialByAccount.get(account.id) ?? false,
          rows: [],
        };
      }
      // A money-free caller NEVER REACHES THE UPSTREAM FROM HERE. The fallback below pages every
      // payment of the account, which is precisely the fan-out their summary-only analytics call
      // just avoided, and it would fetch payment figures this report then throws away.
      if (!withMoney) return { ok: true, partial: false, rows: [] };
      // Last resort: an account the analytics scope did not cover at all. With opts.accountId now
      // forwarded, both go through the same scope readers, so this should be unreachable — it is
      // kept so a future scope divergence costs an extra request instead of dropping a row.
      try {
        const all = await fetchAllPayments({
          baseUrl: creds.baseUrl,
          apiKey: creds.apiKey,
          partner: creds.partner,
          dateFrom,
          dateTo,
        });
        return {
          ok: true,
          count: all.summary.total_payments_count,
          amount: all.summary.total_payments_amount,
          partial: all.partial,
          rows: all.payments,
        };
      } catch (reason) {
        return { ok: false, reason: skipReason(reason) };
      }
    }),
  );

  const liveByAccount = new Map<string, { count?: number; amount?: number }>();
  const payments: PaymentRow[] = [];

  outcomes.forEach((res, i) => {
    const a = resolved[i].account;
    if (!res.ok) {
      statuses.push({ accountId: a.id, accountName: a.name, status: "skipped", reason: res.reason });
      return;
    }
    liveByAccount.set(a.id, { count: res.count, amount: res.amount });
    statuses.push({
      accountId: a.id,
      accountName: a.name,
      status: res.partial ? "partial" : "ok",
      reason: res.partial ? "partial" : undefined,
    });
    if (!withDetail) return;
    for (const p of res.rows) {
      payments.push({
        accountId: a.id,
        accountName: a.name,
        id: p.id,
        userId: p.user_id,
        userName: p.user_name,
        date: p.date,
        amount: p.amount,
        method: p.method,
        category: p.category,
      });
    }
  });

  // Partner rows preserve the existing per-account shape/order (every account is a row, even the
  // skipped ones). Live payment figures merge in where available; skipped/errored accounts show 0
  // and are explained by accountStatuses / the CSV "Skipped buildings" section — never faked.
  const settlementByAccount = new Map((settlements?.rows ?? []).map((r) => [r.accountId, r]));
  const partnerRowsNoMoney: PartnerRowNoMoney[] = accounts.map((a) => {
    const s = settlementByAccount.get(a.id);
    return {
      accountId: a.id,
      accountName: a.name,
      // Absent (not 0) for a caller without view_settlements, AND absent when the figure itself
      // could not be established. `s?.collected ?? 0` used to reinstate here exactly the
      // fabricated ₼0 the settlement service now refuses to produce: an account whose card total
      // could not be fetched printed "₼0 collected" in the report and the CSV, with `owed`
      // inflated to match. Transferred is our own ledger, so it is known whenever the row is.
      ...(settlements && s
        ? {
            transferred: s.transferred,
            collectionMode: s.collectionMode,
            ...(s.collected !== undefined ? { collected: s.collected } : {}),
            ...(s.owed !== undefined ? { owed: s.owed } : {}),
          }
        : {}),
    };
  });

  const base = {
    label: opts.label,
    scope,
    accountName,
    accountStatuses: statuses,
  };

  // THE MONEY-FREE REPORT IS THE DEFAULT and the money columns are added on top of it. `hasFinance`
  // is what proves the KPI block is the full one — getDashboardStats strips it for the same roles,
  // so the two halves of this payload can never disagree about which shape they are.
  if (!withMoney || !hasFinance(kpis)) {
    return { ...base, kpis, partnerRows: partnerRowsNoMoney };
  }

  return {
    ...base,
    kpis,
    partnerRows: partnerRowsNoMoney.map((row) => {
      const live = liveByAccount.get(row.accountId);
      return { ...row, paymentsCount: live?.count ?? 0, paymentsAmount: live?.amount ?? 0 };
    }),
    ...(withDetail ? { payments } : {}),
  };
}

function esc(v: string | number): string {
  const s = String(v);
  if (/[",\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

// A cash cell whose figure could not be established. The word is deliberate: `0` and an empty
// cell both read as "this partner collected nothing", which is a different and false statement,
// and the bare `r.collected!` this replaces would have printed the string "undefined" once the
// service started omitting the key. Spreadsheet software will not silently total a text cell
// either, which is the right outcome for a column that is missing a value.
const cashCell = (n: number | undefined, t: Translator): string | number => (n === undefined ? t("unknown") : n);

const REASON_LABEL: Record<AccountReportReason, MessageKey> = {
  not_configured: "not configured",
  duplicate_partner: "duplicate partner",
  invalid_key: "invalid API key",
  unknown_partner: "unknown partner",
  unavailable: "Partner API unavailable",
  error: "error",
  partial: "payment detail truncated",
};

// `PartnerRow[] | PartnerRowNoMoney[]` is a union of ARRAY types, which cannot be `.map`ped
// directly; widened to one array of the union of elements so the row builder can narrow per row.
function partnerRowsOf(report: ReportResult): (PartnerRow | PartnerRowNoMoney)[] {
  return report.partnerRows;
}

/** `t` defaults to English: callers that do not pass a translator get exactly the export they always did. */
export function toCsv(report: ReportResult, t: Translator = createTranslator("en")): string {
  const k = report.kpis;
  // THE EXPORT CARRIES EXACTLY WHAT THE PAYLOAD CARRIES. For a caller without
  // view_money_analytics there are no money rows and no money columns at all — not blank ones,
  // which a reader (and a spreadsheet) would take for zero.
  const money = reportHasMoney(report) ? report : null;
  // A report assembled for a caller without view_settlements carries no cash figures at all, so
  // the export drops those rows/columns rather than printing blanks — an empty Collected cell
  // reads as "collected nothing", which is a different (and false) statement.
  const withSettlements = money !== null && money.kpis.finance.collected !== undefined;
  const lines: string[] = [
    `${esc(t("Report"))},${esc(periodLabel(t, report.label))}`,
    `${esc(t("Scope"))},${esc(report.scope)}`,
    "",
    `${esc(t("Metric"))},${esc(t("Value"))}`,
    `${esc(t("Open leads"))},${esc(k.sales.openLeads)}`,
    `${esc(t("Won in period"))},${esc(k.sales.wonInPeriod)}`,
    `${esc(t("Meetings done"))},${esc(k.activity.meetingsDone)}`,
    `${esc(t("Open tasks (as of today)"))},${esc(k.activity.openTasks)}`,
    `${esc(t("Overdue tasks (as of today)"))},${esc(k.activity.overdueTasks)}`,
    `${esc(t("Buildings (live)"))},${esc(k.partners.accounts)}`,
    `${esc(t("App users"))},${esc(k.partners.appUsers)}`,
    `${esc(t("Active on app"))},${esc(k.partners.activeAppUsers)}`,
    // Both of these are payment facts (see CompanyTotalsMoney in ./company-analytics.ts), so the
    // ROWS disappear for a money-free caller rather than printing 0.
    ...(money
      ? [
          `${esc(t("Unique paying users"))},${esc(money.kpis.partners.uniquePayingUsers)}`,
          `${esc(t("Users engaged"))},${esc(k.partners.engagedUsers)}`,
          `${esc(t("Payments amount"))},${esc(money.kpis.partners.paymentsAmount)}`,
        ]
      : [`${esc(t("Users engaged"))},${esc(k.partners.engagedUsers)}`]),
    `${esc(t("App installs"))},${esc(k.partners.appInstalls)}`,
    `${esc(t("Installs iOS"))},${esc(k.partners.installsIos)}`,
    `${esc(t("Installs Android"))},${esc(k.partners.installsAndroid)}`,
    // Read the finance block off `money`, not off `k`: `withSettlements` is a boolean, so it
    // cannot narrow the ReportResult union, and a money-free report has no `kpis.finance` at all.
    ...(withSettlements && money
      ? [
          // "Qonshu-held", not a bare "Collected": the figure excludes self-collecting buildings,
          // so an unqualified label invites a month-on-month comparison that reads a building
          // switching to SELF as lost revenue.
          `${esc(t("Collected (Qonshu-held)"))},${esc(money.kpis.finance.collected!)}`,
          `${esc(t("Transferred"))},${esc(money.kpis.finance.transferred!)}`,
          `${esc(t("Owed"))},${esc(money.kpis.finance.owed!)}`,
          `${esc(t("Collected by self-collecting buildings"))},${esc(money.kpis.finance.selfCollected ?? 0)}`,
        ]
      : []),
    ...(money ? [`${esc(t("Service fees outstanding"))},${esc(money.kpis.finance.serviceFeesOutstanding)}`] : []),
    "",
    (withSettlements
      ? [t("Building"), t("Payments"), t("Payments Amount"), t("Collected"), t("Transferred"), t("Owed"), t("Settled via")]
      : money
        ? [t("Building"), t("Payments"), t("Payments Amount")]
        : [t("Building")]
    )
      .map(esc)
      .join(","),
    ...partnerRowsOf(report).map((r) =>
      [
        r.accountName,
        ...("paymentsCount" in r ? [r.paymentsCount, r.paymentsAmount] : []),
        ...(withSettlements
          ? [
              cashCell(r.collected, t),
              cashCell(r.transferred, t),
              cashCell(r.owed, t),
              // Disambiguates the blank `owed` above: "Self-collecting" means nothing is owed by
              // design, whereas a blank with "Qonshu" means the card total could not be fetched.
              r.collectionMode === "SELF"
                ? t("Self-collecting")
                : r.collectionMode === "QONSHU"
                  ? "Qonshu"
                  : "",
            ]
          : []),
      ]
        .map(esc)
        .join(","),
    ),
  ];

  // Payments section only exists when the report carries it (view_payment_detail holders). Go
  // through `money`: a caller without view_money_analytics gets the money-free variant, which has
  // no `payments` key, and reading it off the union would put the section back into their CSV.
  if (money?.payments) {
    lines.push(
      "",
      t("Payments"),
      [t("Building"), t("Payment ID"), t("User ID"), t("User Name"), t("Date"), t("Amount"), t("Method"), t("Category")].map(esc).join(","),
      ...money.payments.map((p) =>
        [p.accountName, p.id, p.userId, p.userName, p.date, p.amount, p.method, p.category].map(esc).join(","),
      ),
    );
  }

  // Report which accounts are missing/incomplete so the export never silently drops a partner.
  const flagged = report.accountStatuses.filter((s) => s.status !== "ok");
  if (flagged.length > 0) {
    lines.push(
      "",
      t("Skipped buildings"),
      [t("Building"), t("Reason")].map(esc).join(","),
      ...flagged.map((s) =>
        [s.accountName, s.reason ? t(REASON_LABEL[s.reason]) : s.status].map(esc).join(","),
      ),
    );
  }

  return lines.join("\n");
}
