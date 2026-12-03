// The OKR AUTO-TRACKED METRIC CATALOGUE. Server-only.
//
// A key result either tracks one of these keys or is MANUAL. `OkrKeyResult.metric` stores the
// `key` as a plain string (no enum, so adding a metric needs no migration) — which means the
// catalogue, not the DB, is what decides whether a metric exists. The OKR service validates every
// incoming metric against `isKeyResultMetric` so an unknown string is REJECTED at the write rather
// than quietly stored and then resolving to null forever on the board.
//
// Each definition owns its own `resolve`, so a metric is one entry here and nothing else: no
// switch in the service, no second list in the UI.
//
// NULL MEANS "GENUINELY NO DATA", NEVER "ZERO". The distinction is load-bearing: pacing.ts turns a
// null actual into the `no_data` status, while a 0 is a real figure that renders as a miss and gets
// acted on. So a count of events over a window is 0 when nothing happened (a true zero), but a
// contracted amount with nothing contracted, or a partner figure where no partner answered at all,
// is null. Each decision is spelled out at its metric.
//
// MONEY. `money: true` marks a metric whose value may only be shown to a caller holding
// `view_money_analytics`. This file does NOT enforce that — the service does, and it must strip the
// value rather than zero it (same rule as company-analytics.ts's money-free DTO).

import type { PrismaClient } from "@prisma/client";
import type { FiscalQuarter } from "../fiscal-quarter";
import type { OkrAggregation } from "./pacing";
import type { PartnerTotals } from "./company-partner-totals";

export type MetricUnit = "COUNT" | "PERCENT" | "MONEY";

export type MetricContext = {
  db: PrismaClient;
  /** COMPANY-scoped by design — an OKR is one company figure, not a per-user one. */
  companyId: string;
  quarter: FiscalQuarter;
  /** The fiscal quarter, HALF-OPEN [windowStart, windowEnd). */
  windowStart: Date;
  windowEnd: Date;
  /** The CURRENT Baku calendar month, HALF-OPEN. For MONTHLY_RATE metrics. */
  monthStart: Date;
  monthEnd: Date;
  /**
   * Company-wide partner totals OVER A WINDOW THE METRIC CHOOSES, lazy.
   *
   * THE WINDOW IS AN ARGUMENT, AND THAT IS THE WHOLE POINT. The fan-out asks the upstream for
   * `date_from..date_to`, so the window decides what the returned figure MEANS — and the metrics
   * in this file do not all mean the same period. A MONTHLY_RATE target is a per-month figure and
   * must be answered with the current month; a figure paced across the quarter must be answered
   * with the quarter. Handing every metric one pre-chosen window is how a ₼200,000-per-month
   * target came to be scored against a three-month total.
   *
   * LAZY, AND MEMOISED PER DISTINCT WINDOW by the caller (see okrs.ts): a board of DB-only key
   * results issues no partner request at all, a board asking for one window issues one fan-out
   * however many key results share it, and a board asking for both issues exactly two.
   */
  partnerTotals: (window: { start: Date; end: Date }) => Promise<PartnerTotals>;
};

export type MetricDef = {
  /** Stable id stored in OkrKeyResult.metric. Never rename one — rows point at it. */
  key: string;
  label: string;
  unit: MetricUnit;
  aggregation: OkrAggregation;
  /** True => hidden from callers lacking `view_money_analytics`. */
  money: boolean;
  resolve(ctx: MetricContext): Promise<number | null>;
};

/** The sentinel stored in `OkrKeyResult.metric` for a key result the owner updates by hand. */
export const MANUAL_METRIC = "MANUAL";

/** Statuses that count as a LIVE building partner, for both the count and the MRR roll-up. */
const LIVE_STATUSES = ["ACTIVE", "AT_RISK"] as const;

// Prisma hands Decimal columns back as Decimal objects. Converted HERE, at the boundary, so
// nothing downstream (pacing math, DTOs, RSC props) ever holds one.
const toNum = (d: { toNumber: () => number } | null | undefined): number | null =>
  d == null ? null : d.toNumber();

const DEFS: readonly MetricDef[] = [
  {
    key: "BUILDINGS_ONBOARDED",
    label: "New buildings in platform",
    unit: "COUNT",
    aggregation: "SUM",
    money: false,
    // WHEN IT GOES LIVE, NOT WHEN THE CONTRACT IS SIGNED — the owner's explicit choice.
    //
    // `onboardingSeededAt` is that moment: it is stamped once, by the onboarding seeder, when an
    // account FIRST becomes ACTIVE (src/lib/tenant/onboarding-seed.ts — the conditional UPDATE on
    // `status: "ACTIVE", onboardingSeededAt: null` is both the idempotency claim and the go-live
    // stamp), and it survives a later churn/re-activation because the claim only matches a null.
    // `createdAt` is the signing/record-creation date and is deliberately NOT used.
    //
    // NULLS: a DEMO/trial account that never went live has null here and so contributes to no
    // quarter — correct, it never went live. Accounts predating the feature were backfilled to
    // `createdAt` by migration 20261124090100, so no legacy live building is null. There is NO
    // fallback to `createdAt`: that would count a signature as a go-live.
    //
    // Status is not filtered: a building that went live this quarter and has since churned still
    // went live this quarter.
    resolve: ({ db, companyId, windowStart, windowEnd }) =>
      db.account.count({
        where: { companyId, onboardingSeededAt: { gte: windowStart, lt: windowEnd } },
      }),
    // A count of events in a window: 0 when nothing went live. Never null.
  },
  {
    key: "ACTIVE_BUILDINGS",
    label: "Building partners (live)",
    unit: "COUNT",
    aggregation: "LEVEL",
    money: false,
    // A LEVEL read at `now`, not over the window: how many buildings are live today. AT_RISK is
    // still live (it is a health flag, not a termination); DEMO is not yet live and CHURNED is no
    // longer. 0 is a true zero.
    resolve: ({ db, companyId }) =>
      db.account.count({ where: { companyId, status: { in: [...LIVE_STATUSES] } } }),
  },
  {
    key: "MRR",
    label: "Total revenue — MRR",
    unit: "MONEY",
    aggregation: "LEVEL",
    money: true,
    // CONTRACTED, NOT BILLED — the owner's explicit choice. The sum of the agreed monthly rates on
    // live buildings (`Account.monthlyServiceFee`), NOT a sum over `ServiceFee` rows, which are
    // issued per period and would make this a billing figure that lags the contract and double
    // counts across months.
    //
    // NULL WHEN NOTHING IS CONTRACTED. `monthlyServiceFee` is nullable and NULL means "no agreed
    // rate" (such a building is skipped when fees are generated, never billed as 0), so Postgres'
    // SUM over no non-null rows is NULL and is passed through as null: "no rate on record
    // anywhere" is not the same claim as "the company has contracted ₼0", and a ₼0 MRR tile is a
    // figure an owner would act on.
    resolve: async ({ db, companyId }) => {
      const agg = await db.account.aggregate({
        where: { companyId, status: { in: [...LIVE_STATUSES] } },
        _sum: { monthlyServiceFee: true },
      });
      return toNum(agg._sum.monthlyServiceFee);
    },
  },
  // ───────────────────────────────────────────────────────────────────────────────────────────
  // THE TWO LEVEL PARTNER METRICS AND THE DATE RANGE: AN OPEN QUESTION, NOT A SETTLED ONE.
  //
  // Both are LEVEL ("how many right now"), yet the fan-out that answers them must send
  // `date_from`/`date_to` — the contract makes both parameters REQUIRED, so there is no way to ask
  // for a snapshot without naming a range.
  //
  // What docs/partner-api-contract.md actually says, field by field:
  //   active_users     "Users currently active in your system."              — no range mentioned
  //   logged_in_users  "Users with an active app token (installed and logged in)." — no range
  //   engaged_users    "Users who made at least one payment IN THE DATE RANGE."    — range, said
  //   total_debt       "Total money owed ... RIGHT NOW (AZN)."                     — now, said
  //   total_payments_* "... in the range."                                         — range, said
  //
  // The contract is therefore CONSISTENT but not EXPLICIT: it states the period for every field
  // that has one and states "right now" where it means now, and neither of these two names a
  // range. Read that way they are snapshots and the window cannot change them. But nowhere does it
  // say outright "date_from/date_to do not affect these fields", so this is an inference from the
  // wording, not a documented guarantee.
  //
  // SO THEY ARE LEFT ON THE QUARTER WINDOW — unchanged behaviour. Moving them to the month on the
  // strength of an inference would change two live figures with no contract text behind it, and if
  // the inference is right it changes nothing anyway. If the Django team confirms the range DOES
  // filter them, they belong on a window ending now (the quarter window already ends at the
  // quarter's end, which is in the future for the current quarter — that is the thing to fix), and
  // this comment should be replaced by the answer. ASK THEM: "do date_from/date_to affect
  // active_users and logged_in_users, or are those two point-in-time snapshots of the partner's
  // current state?"
  // ───────────────────────────────────────────────────────────────────────────────────────────
  {
    key: "APP_LOGGED_IN_USERS",
    label: "App installs with login",
    unit: "COUNT",
    aggregation: "LEVEL",
    money: false,
    // THE QUARTER WINDOW, deliberately, and see the note on partnerLevelWindow below: by the
    // contract's own convention this field is a point-in-time snapshot, so the window it is asked
    // for should not change it.
    resolve: async (ctx) =>
      partnerLevel(ctx, { start: ctx.windowStart, end: ctx.windowEnd }, (t) => t.loggedInUsers),
  },
  {
    key: "APP_ACTIVE_USERS",
    label: "Active app users",
    unit: "COUNT",
    aggregation: "LEVEL",
    money: false,
    // The quarter window, as above.
    resolve: async (ctx) =>
      partnerLevel(ctx, { start: ctx.windowStart, end: ctx.windowEnd }, (t) => t.activeUsers),
  },
  {
    key: "PAYMENT_TURNOVER",
    label: "Payment turnover",
    unit: "MONEY",
    aggregation: "MONTHLY_RATE",
    money: true,
    // MONTHLY_RATE: the target is a per-month figure, so the actual is the CURRENT BAKU MONTH's
    // turnover — not the quarter's. THE MONTH WINDOW IS THEREFORE REQUESTED EXPLICITLY. It cannot
    // be sliced out of a quarter total after the fact either: `total_payments_amount` is a sum
    // over whatever range the request named, with no per-month breakdown to divide, and dividing
    // a quarter by three would invent a figure rather than report one.
    //
    // pacing.ts paces a MONTHLY_RATE target INSIDE the current month (expectedToDate's
    // MONTHLY_RATE branch), so the actual must cover the same month for attainment to mean
    // anything: a quarter-to-date actual against a month-to-date expectation read ~3x high and
    // pinned the row to on_track for the whole quarter.
    resolve: async (ctx) =>
      partnerLevel(ctx, { start: ctx.monthStart, end: ctx.monthEnd }, (t) => t.paymentsAmount),
  },
];

// Shared null rule for every partner-sourced metric: if NOT ONE account answered — nobody linked,
// or every upstream call failed — the figure is unknown, not zero. Reporting 0 there would show a
// company with a dead integration as having lost all its app users overnight.
//
// A PARTIAL answer (some accounts skipped, at least one contributed) IS returned, as a floor: the
// skipped count travels with the totals so the UI can mark the figure incomplete. Hiding a partial
// total would mean one broken building blanks a company-wide key result.
//
// WHICH WINDOW EACH CALLER PASSES IS PART OF THE METRIC'S DEFINITION, never a default here: a
// shared default is what silently measured a per-month target over a quarter.
async function partnerLevel(
  ctx: MetricContext,
  window: { start: Date; end: Date },
  pick: (t: PartnerTotals) => number,
): Promise<number | null> {
  const totals = await ctx.partnerTotals(window);
  if (totals.contributedAccounts === 0) return null;
  return pick(totals);
}

/** The catalogue, frozen: `key` -> definition. */
export const OKR_METRICS: Readonly<Record<string, MetricDef>> = Object.freeze(
  Object.fromEntries(DEFS.map((d) => [d.key, Object.freeze(d)])),
);

/** Display order for pickers — the catalogue's declaration order. */
export const OKR_METRIC_LIST: readonly MetricDef[] = Object.freeze([...DEFS]);

/** True only for a key in the catalogue. `MANUAL` is NOT a catalogue metric — see below. */
export function isKnownMetric(key: unknown): key is string {
  return typeof key === "string" && Object.prototype.hasOwnProperty.call(OKR_METRICS, key);
}

/**
 * True for anything `OkrKeyResult.metric` may legally hold: a catalogue key OR `MANUAL`. This is
 * the check a write path wants; `isKnownMetric` is the check a RESOLVER wants (MANUAL has no
 * `resolve` — its actual comes from `manualActual`).
 */
export function isKeyResultMetric(key: unknown): key is string {
  return key === MANUAL_METRIC || isKnownMetric(key);
}

/** The definition for a key, or null for `MANUAL` and for anything unknown. */
export function getMetric(key: string): MetricDef | null {
  return isKnownMetric(key) ? OKR_METRICS[key] : null;
}
