// DATE RANGE for My Work. Pure functions, URL-parsed (`?range=`). Nothing here reads the clock:
// `nowIso` is the page's one "now".
//
// All boundaries are BAKU calendar boundaries (fixed UTC+4, no DST), built with bakuStart/bakuToday
// rather than local-time Date arithmetic. Windows are half-open [start, end), so an item at 23:00
// Baku is still "today" and 00:00 Baku tomorrow is not.

import { bakuStart } from "@/lib/period-presets";
import { bakuToday } from "@/lib/baku-time";
import { resolvePeriod } from "@/lib/reports/period";
import type { MessageKey } from "@/lib/i18n/core";
import type { WorkWindow } from "@/lib/work-board-types";

export type Range = "all" | "today" | "week" | "next_week" | "month" | "custom";
/** `?from=&to=` for `range=custom`: Baku calendar dates, `to` INCLUSIVE as the user typed it. */
export type CustomDates = { from: string; to: string };

/** The one-click ranges, in display order. "custom" is not one: it comes from the date inputs. */
export const PRESET_RANGES = ["today", "week", "next_week", "month", "all"] as const satisfies readonly Range[];
export const DEFAULT_RANGE: Range = "week";

// Same words as PeriodControl's PERIODS, so the app has one vocabulary for periods.
export const RANGE_LABELS: Record<(typeof PRESET_RANGES)[number], MessageKey> = {
  today: "Today",
  week: "This week",
  next_week: "Next week",
  month: "This month",
  all: "All dates",
};

type SearchParams = Record<string, string | string[] | undefined>;

/**
 * Search params -> Range. An unknown or repeated value falls back to the default, and so does
 * "custom" without a usable pair of dates.
 */
export function parseRange(sp: SearchParams): Range {
  const v = sp.range;
  if (v === "custom") return parseCustomDates(sp) ? "custom" : DEFAULT_RANGE;
  return typeof v === "string" && (PRESET_RANGES as readonly string[]).includes(v) ? (v as Range) : DEFAULT_RANGE;
}

/** The dates behind `?range=custom`, or undefined for any other range and for a bad pair. */
export function parseCustomDates(sp: SearchParams): CustomDates | undefined {
  const { range, from, to } = sp;
  if (range !== "custom" || typeof from !== "string" || typeof to !== "string") return undefined;
  try {
    resolvePeriod({ type: "CUSTOM", from, to });
    return { from, to };
  } catch {
    return undefined; // malformed, impossible or inverted dates
  }
}

const DAY_MS = 86400000;

/** Half-open window [start, end) in absolute instants; null for "all" (no bound). */
export function rangeBounds(range: Range, nowIso: string, custom?: CustomDates): { start: Date; end: Date } | null {
  if (range === "all") return null;
  if (range === "custom") {
    if (!custom) return null;
    // resolvePeriod's `to` is already the first instant AFTER the last day, i.e. half-open.
    const { from, to } = resolvePeriod({ type: "CUSTOM", ...custom });
    return { start: from, end: to };
  }
  const [y, m, d] = bakuToday(new Date(nowIso)).split("-").map(Number);
  const m0 = m - 1;
  if (range === "today") {
    const start = bakuStart(y, m0, d);
    return { start, end: new Date(start.getTime() + DAY_MS) };
  }
  if (range === "month") return { start: bakuStart(y, m0, 1), end: bakuStart(y, m0 + 1, 1) };
  // Week: Monday 00:00 Baku through the next Monday. Day-of-week of the Baku calendar day, taken
  // from a UTC date so no zone leaks in.
  const dow = new Date(Date.UTC(y, m0, d)).getUTCDay(); // 0 = Sunday
  const sinceMonday = (dow + 6) % 7;
  const monday = bakuStart(y, m0, d - sinceMonday);
  const start = range === "next_week" ? new Date(monday.getTime() + 7 * DAY_MS) : monday;
  return { start, end: new Date(start.getTime() + 7 * DAY_MS) };
}

/** The window the board is read for: {from, to} or null for no date filter. */
export function rangeWindow(range: Range, nowIso: string, custom?: CustomDates): WorkWindow {
  const b = rangeBounds(range, nowIso, custom);
  return b ? { from: b.start, to: b.end } : null;
}
