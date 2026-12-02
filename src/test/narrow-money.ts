import type { PaymentRow, ReportResult } from "@/lib/tenant/reports";
import { reportHasMoney } from "@/lib/tenant/reports";

// ------------------------------------------------------------------------------------------------
// NARROWING THE MONEY / MONEY-FREE ANALYTICS UNIONS IN TESTS.
//
// getCompanyAnalytics, getAccountAnalytics, getDashboardStats and getReport each return a UNION:
// the full DTO for a caller with `view_money_analytics`, and an Omit<> mirror with every money key
// genuinely ABSENT for a caller without it (today: MEMBER, the sales manager). That union is a
// safety property — it makes reading a money field a COMPILE error for any surface that may not
// have been given one — so a test must never cast it away with `as`, `any` or `!`.
//
// There are therefore exactly two correct moves in a test, and which one applies is decided by
// WHO the test calls as:
//
//   * calling as an admin / super-admin, legitimately expecting money -> narrow through the
//     union's own type guard, via `withMoney` below;
//   * calling as a MEMBER -> do NOT narrow. Assert the money keys are ABSENT, by key presence
//     (`expect("paymentsAmount" in totals).toBe(false)`), never by value: a 0 or null still leaks
//     the shape and renders in the UI as "₼0", which a reader acts on.
// ------------------------------------------------------------------------------------------------

/**
 * Narrow a money/no-money union to its money-bearing side using that union's own exported type
 * guard, failing with a diagnosable message rather than a `Cannot read property of undefined` ten
 * assertions later if the service handed back the money-free variant instead.
 *
 * `what` names the DTO for that message. Pass the guard that belongs to the union:
 * `hasMoney` (company-analytics), `accountAnalyticsHasMoney` (partner-analytics),
 * `hasFinance` (dashboard), `reportHasMoney` / `partnerRowHasMoney` (reports).
 */
export function withMoney<T, N extends T>(value: T, guard: (v: T) => v is N, what: string): N {
  if (!guard(value)) {
    throw new Error(
      `expected the money-bearing ${what}, but the money-free variant came back: every money key ` +
        `is absent. Either the caller in this test does not hold view_money_analytics, or the ` +
        `service stripped the money half when it should not have. If this test is ABOUT a ` +
        `money-free role, do not narrow — assert the money keys are absent instead.`,
    );
  }
  return value;
}

/**
 * The payment-detail rows of a report, for a test calling as a holder of view_payment_detail.
 *
 * Two separate absences are checked, because they mean different things: a money-free report has
 * no `payments` KEY AT ALL (the caller lacks view_money_analytics, so it never held payment detail
 * either), while on a full report the key is optional and absent when the caller holds the money
 * half but not `view_payment_detail`. Either way the rows are missing, so this throws instead of
 * letting a `!` turn the gap into a confusing failure downstream.
 */
export function paymentRowsOf(report: ReportResult, what = "report"): PaymentRow[] {
  const full = withMoney(report, reportHasMoney, what);
  if (!full.payments) {
    throw new Error(
      `expected ${what} to carry payment detail, but \`payments\` is absent — the caller does ` +
        `not hold view_payment_detail. A test about a role without it should assert ` +
        `\`expect("payments" in report).toBe(false)\` instead.`,
    );
  }
  return full.payments;
}
