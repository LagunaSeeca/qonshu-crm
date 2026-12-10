// Dashboard / analytics / reports periods, in BAKU wall clock (fixed UTC+4, no DST).
//
// Every window is HALF-OPEN [from, to): `to` is the first instant AFTER the period, so a record at
// 23:59:59.999 Baku is inside and one at 00:00 Baku the next day is not. Week starts Monday (the
// fiscal-quarter / work-range convention); month and year are Baku calendar. `to` is therefore the
// end of the period, not "now": a MONTH is the whole month even when it is half over.
//
// CUSTOM takes two Baku calendar dates ("YYYY-MM-DD") and the `to` is INCLUSIVE as the user types it.
//
// Legacy values (WEEKLY, BIWEEKLY, MONTHLY, YEARLY) are still accepted so saved CSV URLs and
// bookmarks keep working. Mapping: WEEKLY->WEEK, BIWEEKLY->WEEK (nearest of the new presets to 14
// days), MONTHLY->MONTH, YEARLY->YEAR.

import { bakuStart } from "@/lib/period-presets";
import { bakuToday, bakuToInstant } from "@/lib/baku-time";

export type PeriodKey = "TODAY" | "WEEK" | "MONTH" | "YEAR" | "CUSTOM";
export type LegacyPeriodKey = "WEEKLY" | "BIWEEKLY" | "MONTHLY" | "YEARLY";
export type PeriodType = PeriodKey | LegacyPeriodKey;

export const PERIOD_ALIASES: Record<LegacyPeriodKey, Exclude<PeriodKey, "CUSTOM">> = {
  WEEKLY: "WEEK",
  BIWEEKLY: "WEEK",
  MONTHLY: "MONTH",
  YEARLY: "YEAR",
};

export const DEFAULT_PERIOD: PeriodKey = "MONTH";

const DAY_MS = 86400000;
const MONTHS = ["January","February","March","April","May","June","July","August","September","October","November","December"];

export function resolvePeriod(
  input: { type: PeriodType; from?: string; to?: string },
  now: Date = new Date(),
): { from: Date; to: Date; label: string } {
  const type: string = input.type in PERIOD_ALIASES ? PERIOD_ALIASES[input.type as LegacyPeriodKey] : input.type;

  if (type === "CUSTOM") {
    // bakuToInstant throws RangeError on malformed or impossible dates (2026-02-31).
    const from = new Date(bakuToInstant(input.from ?? ""));
    const lastDay = new Date(bakuToInstant(input.to ?? ""));
    if (from > lastDay) throw new RangeError("from after to");
    return {
      from,
      to: new Date(lastDay.getTime() + DAY_MS),
      label: `${input.from} → ${input.to}`,
    };
  }

  const today = bakuToday(now);
  const [y, m, d] = today.split("-").map(Number);
  const m0 = m - 1;

  if (type === "TODAY") {
    const from = bakuStart(y, m0, d);
    return { from, to: new Date(from.getTime() + DAY_MS), label: `Today (${today})` };
  }
  if (type === "WEEK") {
    // Day-of-week of the Baku calendar day, read from a UTC date so no zone leaks in.
    const sinceMonday = (new Date(Date.UTC(y, m0, d)).getUTCDay() + 6) % 7;
    const from = bakuStart(y, m0, d - sinceMonday);
    return { from, to: new Date(from.getTime() + 7 * DAY_MS), label: `Week of ${bakuToday(from)}` };
  }
  if (type === "MONTH") {
    return { from: bakuStart(y, m0, 1), to: bakuStart(y, m0 + 1, 1), label: `${MONTHS[m0]} ${y}` };
  }
  if (type === "YEAR") {
    return { from: bakuStart(y, 0, 1), to: bakuStart(y + 1, 0, 1), label: `${y}` };
  }
  throw new RangeError("invalid period");
}

// The per-building analytics API used to take `?preset=`: rolling windows counted back from now, in
// UTC. DAILY is today; the others keep their length, as that many Baku days ending today.
const LEGACY_PRESET_DAYS: Record<string, number> = { DAILY: 1, "7D": 7, "30D": 30, "90D": 90, "1Y": 365 };

/**
 * The period named by a query string: `?period=` (any PeriodType), or CUSTOM when only `from`/`to`
 * are given, or a legacy `?preset=`. Dates win over a preset, as they always did. Nothing at all
 * means DEFAULT_PERIOD. Throws RangeError on anything unrecognised or invalid.
 */
export function periodFromParams(
  params: { get(name: string): string | null },
  now: Date = new Date(),
): { from: Date; to: Date; label: string } {
  const from = params.get("from") ?? undefined;
  const to = params.get("to") ?? undefined;
  const period = params.get("period");
  if (period) return resolvePeriod({ type: period as PeriodType, from, to }, now);
  if (from || to) return resolvePeriod({ type: "CUSTOM", from, to }, now);
  const preset = params.get("preset");
  if (!preset) return resolvePeriod({ type: DEFAULT_PERIOD }, now);
  if (!Object.hasOwn(LEGACY_PRESET_DAYS, preset)) throw new RangeError("invalid period");
  return resolvePeriod({
    type: "CUSTOM",
    from: bakuToday(new Date(now.getTime() - (LEGACY_PRESET_DAYS[preset] - 1) * DAY_MS)),
    to: bakuToday(now),
  }, now);
}

/** Inclusive last Baku calendar day of a half-open range, as "YYYY-MM-DD" (for date-only upstream APIs). */
export const inclusiveEndDate = (to: Date): string => bakuToday(new Date(to.getTime() - 1));

/**
 * A half-open `[from, to)` range restated with an INCLUSIVE `to`, for a consumer whose upper bound
 * means "up to and including" — today that is SettlementPeriod (src/lib/tenant/settlements.ts),
 * whose `to` is handed to `isoDate()` to name the last Baku calendar DAY the partner API should
 * cover.
 *
 * THIS CONVERSION IS NOT COSMETIC AND MUST NOT BE INLINED AWAY. resolvePeriod's `to` is the first
 * instant AFTER the period (the next Baku midnight). Passing it straight into a SettlementPeriod
 * made `isoDate` name the FOLLOWING day: a MONTH of July 2026 (`to` = 2026-07-31T20:00:00Z) asked
 * the upstream for 1 July–1 AUGUST inclusive, so 1 August's card payments landed in July's
 * `collected`, inflated `owed = collected - transferred`, and were counted a second time in
 * August. That is the exact failure the header at settlements.ts:69-78 exists to prevent.
 *
 * A bare `new Date(range.to.getTime() - 1)` at the call site reads like a typo and invites a later
 * edit to delete it; a named helper says that two conventions meet here.
 */
export const inclusiveEnd = (range: { from: Date; to: Date }): { from: Date; to: Date } => ({
  from: range.from,
  to: new Date(range.to.getTime() - 1),
});

/**
 * `?wonFrom=&wonTo=` on /crm/list — the period the dashboard's "Won this period" tile carries so
 * the list it opens holds exactly the leads the tile counted (see DashboardLinks.won).
 *
 * BOTH are INCLUSIVE Baku calendar days ("YYYY-MM-DD"), exactly as CUSTOM takes them, and the
 * answer is the HALF-OPEN `[from, to)` pair listLeadCards filters `wonAt` with — so the conversion
 * lives here, once, and cannot drift from resolvePeriod's own CUSTOM branch: it IS that branch.
 *
 * Missing or malformed params mean NO FILTER (undefined), not a throw and not an empty list. A
 * hand-edited URL must not 500 the CRM, and the fallback matches resolveStatus/resolveListTeam
 * ("the owner widens, never the reverse") — the page shows more rows than the tile promised, which
 * is visible, rather than silently fewer.
 */
export function resolveWonWindow(
  from: string | undefined,
  to: string | undefined,
): { from: Date; to: Date } | undefined {
  if (!from || !to) return undefined;
  try {
    const { from: f, to: t } = resolvePeriod({ type: "CUSTOM", from, to });
    return { from: f, to: t };
  } catch {
    return undefined; // RangeError from bakuToInstant (malformed / impossible date) or from > to
  }
}
