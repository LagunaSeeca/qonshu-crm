// TIME-RANGE FILTER for the Upcoming view. Pure functions, URL-parsed (`?range=`), mirroring
// buildings/filters.ts. Nothing here reads the clock: `nowIso` is the page's one "now".
//
// All boundaries are BAKU calendar boundaries (fixed UTC+4, no DST), built with bakuStart/bakuToday
// rather than local-time Date arithmetic. Windows are half-open [start, end), so an item at 23:00
// Baku is still "today" and 00:00 Baku tomorrow is not.

import { bakuStart } from "@/lib/period-presets";
import { bakuToday } from "@/lib/baku-time";

export type Range = "all" | "today" | "week" | "month";

export const RANGES: readonly Range[] = ["all", "today", "week", "month"];
export const DEFAULT_RANGE: Range = "all";

export const RANGE_LABELS: Record<Range, string> = {
  all: "All",
  today: "Today",
  week: "This week",
  month: "This month",
};

/** Phrase for "Nothing <phrase>" in empty states. */
export const RANGE_PHRASES: Record<Range, string> = {
  all: "",
  today: "today",
  week: "this week",
  month: "this month",
};

/** Search params -> Range. An unknown or repeated value falls back to "all". */
export function parseRange(sp: Record<string, string | string[] | undefined>): Range {
  const v = sp.range;
  return typeof v === "string" && (RANGES as readonly string[]).includes(v) ? (v as Range) : DEFAULT_RANGE;
}

export type Who = "me" | "team";

/** `?who=` -> audience. Anything but "team" is "me"; the server re-checks the role regardless. */
export function parseWho(v: string | string[] | undefined): Who {
  return v === "team" ? "team" : "me";
}

/**
 * The `/work` URL for a range + audience. Defaults are omitted so a clean URL means the default
 * view, and the two params compose: changing the range keeps `who`, and vice versa.
 */
export function rangeHref(range: Range, who: Who = "me"): string {
  const sp = new URLSearchParams();
  if (range !== DEFAULT_RANGE) sp.set("range", range);
  if (who === "team") sp.set("who", "team");
  const qs = sp.toString();
  return qs ? `/work?${qs}` : "/work";
}

const DAY_MS = 86400000;

/** Half-open window [start, end) in absolute instants; null for "all" (no bound). */
export function rangeBounds(range: Range, nowIso: string): { start: Date; end: Date } | null {
  if (range === "all") return null;
  const [y, m, d] = bakuToday(new Date(nowIso)).split("-").map(Number);
  const m0 = m - 1;
  if (range === "today") {
    const start = bakuStart(y, m0, d);
    return { start, end: new Date(start.getTime() + DAY_MS) };
  }
  if (range === "month") return { start: bakuStart(y, m0, 1), end: bakuStart(y, m0 + 1, 1) };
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
export function inRange(row: RangeRow, range: Range, nowIso: string): boolean {
  const bounds = rangeBounds(range, nowIso);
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
export function filterOpenWork<T extends RangeRow>(rows: T[], range: Range, nowIso: string): T[] {
  return rows.filter((r) => isRowOverdue(r, nowIso) || inRange(r, range, nowIso));
}

/**
 * Filter logged meetings. These are history, not obligations, so there is no overdue exemption:
 * they are plainly placed by when they happened.
 */
export function filterMeetings<T extends RangeRow>(rows: T[], range: Range, nowIso: string): T[] {
  return rows.filter((r) => inRange(r, range, nowIso));
}
