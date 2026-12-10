// TIME-RANGE FILTER for the Upcoming view. Pure functions, URL-parsed (`?range=`), mirroring
// buildings/filters.ts. Nothing here reads the clock: `nowIso` is the page's one "now".
//
// All boundaries are BAKU calendar boundaries (fixed UTC+4, no DST), built with bakuStart/bakuToday
// rather than local-time Date arithmetic. Windows are half-open [start, end), so an item at 23:00
// Baku is still "today" and 00:00 Baku tomorrow is not.

import { bakuStart } from "@/lib/period-presets";
import { bakuToday } from "@/lib/baku-time";
import { resolvePeriod } from "@/lib/reports/period";
import type { MessageKey, Translator } from "@/lib/i18n/core";

export type Range = "all" | "today" | "week" | "month" | "year" | "custom";
/** `?from=&to=` for `range=custom`: Baku calendar dates, `to` INCLUSIVE as the user typed it. */
export type CustomDates = { from: string; to: string };

/** The one-click ranges, in display order. "custom" is not one: it comes from the date inputs. */
export const PRESET_RANGES = ["all", "today", "week", "month", "year"] as const satisfies readonly Range[];
export const DEFAULT_RANGE: Range = "all";

// Same words as PeriodControl's PERIODS, so the app has one vocabulary for periods.
export const RANGE_LABELS: Record<(typeof PRESET_RANGES)[number], MessageKey> = {
  all: "All",
  today: "Today",
  week: "This week",
  month: "This month",
  year: "This year",
};

export type RangeSection = "planned" | "tasks" | "meetings";

/** What an empty section says while a range is hiding its rows. One whole sentence per pair. */
export const RANGE_EMPTY: Record<RangeSection, Record<Exclude<Range, "all">, MessageKey>> = {
  planned: {
    today: "No planned items today.",
    week: "No planned items this week.",
    month: "No planned items this month.",
    year: "No planned items this year.",
    custom: "No planned items in these dates.",
  },
  tasks: {
    today: "No tasks today.",
    week: "No tasks this week.",
    month: "No tasks this month.",
    year: "No tasks this year.",
    custom: "No tasks in these dates.",
  },
  meetings: {
    today: "No meetings today.",
    week: "No meetings this week.",
    month: "No meetings this month.",
    year: "No meetings this year.",
    custom: "No meetings in these dates.",
  },
};

/** "3" when unfiltered, "3 of 12" when a range is narrowing the section. */
export function countLabel(shown: number, total: number, range: Range, t: Translator): string {
  return range === "all" ? t.num(shown) : t("{shown} of {total}", { shown: t.num(shown), total: t.num(total) });
}

type SearchParams = Record<string, string | string[] | undefined>;

/**
 * Search params -> Range. An unknown or repeated value falls back to "all", and so does "custom"
 * without a usable pair of dates: showing too much is visible, showing too little is not.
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

export type Who = "me" | "team";

/** `?who=` -> audience. Anything but "team" is "me"; the server re-checks the role regardless. */
export function parseWho(v: string | string[] | undefined): Who {
  return v === "team" ? "team" : "me";
}

/**
 * The `/work` URL for a range + audience. Defaults are omitted so a clean URL means the default
 * view, and the two params compose: changing the range keeps `who`, and vice versa. `custom` is
 * needed (and used) only for the custom range.
 */
export function rangeHref(range: Range, who: Who = "me", custom?: CustomDates): string {
  const sp = new URLSearchParams();
  if (range !== DEFAULT_RANGE) sp.set("range", range);
  if (range === "custom" && custom) {
    sp.set("from", custom.from);
    sp.set("to", custom.to);
  }
  if (who === "team") sp.set("who", "team");
  const qs = sp.toString();
  return qs ? `/work?${qs}` : "/work";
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
  if (range === "year") return { start: bakuStart(y, 0, 1), end: bakuStart(y + 1, 0, 1) };
  // Week: Monday 00:00 Baku through the next Monday, the same week start fiscal-quarter's weeksIn
  // uses (Baku Monday). Day-of-week of the Baku calendar day, taken from a UTC date so no zone leaks in.
  const dow = new Date(Date.UTC(y, m0, d)).getUTCDay(); // 0 = Sunday
  const sinceMonday = (dow + 6) % 7;
  const start = bakuStart(y, m0, d - sinceMonday);
  return { start, end: new Date(start.getTime() + 7 * DAY_MS) };
}

type DateLike = Date | string | null | undefined;

/** Anything the three sections show: a planned row, a task or a meeting. */
export type RangeRow = {
  startAt?: DateLike;
  dueDate?: DateLike;
  occurredAt?: DateLike;
};

function toDate(v: DateLike): Date | null {
  if (v == null) return null;
  const d = v instanceof Date ? v : new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
}

/**
 * THE ONE PLACE a row's date is resolved, so Planned, Tasks and Meetings cannot disagree:
 * `startAt` when present, otherwise `dueDate` (a meeting's logged `occurredAt` last). Null = undated.
 */
export function effectiveDate(row: RangeRow): Date | null {
  return toDate(row.startAt) ?? toDate(row.dueDate) ?? toDate(row.occurredAt);
}

/** Is the row's effective date inside the range? An undated row is inside only for "all". */
export function inRange(row: RangeRow, range: Range, nowIso: string, custom?: CustomDates): boolean {
  const bounds = rangeBounds(range, nowIso, custom);
  if (!bounds) return true;
  const t = effectiveDate(row)?.getTime();
  return t !== undefined && t >= bounds.start.getTime() && t < bounds.end.getTime();
}

/** Same test the Planned card and Tasks table use: the END of the box (`dueDate ?? startAt`) has passed. */
export function isRowOverdue(row: RangeRow, nowIso: string): boolean {
  const end = toDate(row.dueDate) ?? toDate(row.startAt);
  return end !== null && end.getTime() < new Date(nowIso).getTime();
}

/**
 * Filter open work (planned rows, tasks). OVERDUE ROWS ALWAYS SURVIVE, whatever the range: a
 * missed commitment is the most important thing on this page, and narrowing to "Today" must never
 * hide something that was due last week.
 */
export function filterOpenWork<T extends RangeRow>(rows: T[], range: Range, nowIso: string, custom?: CustomDates): T[] {
  return rows.filter((r) => isRowOverdue(r, nowIso) || inRange(r, range, nowIso, custom));
}

/**
 * Filter logged meetings. These are history, not obligations, so there is no overdue exemption:
 * they are plainly placed by when they happened.
 */
export function filterMeetings<T extends RangeRow>(rows: T[], range: Range, nowIso: string, custom?: CustomDates): T[] {
  return rows.filter((r) => inRange(r, range, nowIso, custom));
}
