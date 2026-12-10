// Baku-local dates and times, for the CLIENT as well as the server.
//
// WHY THIS EXISTS. Before it, nothing in the UI was Baku-correct:
//   - `new Date(x).toLocaleDateString()` renders in whatever zone the renderer sits in. On Vercel
//     that is UTC on the server and the viewer's own zone in the browser, so the two disagree and
//     React hydration can flip the text under the reader.
//   - `timeZone: "UTC"` (crm/Board.tsx fmtDate) is a deliberate pin to the WRONG zone: it is four
//     hours behind the business, so anything between 00:00 and 04:00 Baku shows on the day before.
//   - `new Date("2026-12-01")` — an <input type=date> value — parses as UTC midnight, i.e. 04:00
//     Baku. Round-tripping that through a formatter looked right only because the error was
//     smaller than a day. Once a TIME is attached the same mistake renders a 10:00 meeting as
//     06:00, which is what made this visible.
//
// The fix is one module: build instants from Baku wall-clock with the FIXED offset, and format
// them through Intl pinned to `Asia/Baku`. No `toLocaleDateString()` without a timeZone, and
// never `timeZone: "UTC"`.
//
// SAFE ON THE CLIENT: no Node imports, no Prisma, no server-only code. `src/lib/period-presets.ts`
// is the server-side money/period counterpart and owns BAKU_UTC_OFFSET_HOURS; this module
// RE-EXPORTS that constant rather than declaring a second one, so the offset has exactly one
// source of truth (period-presets.ts documents why a fixed offset is safe: Azerbaijan abolished
// DST in 2016).

import { DEFAULT_LOCALE, monthName, type Locale } from "@/lib/i18n/core";
import { BAKU_UTC_OFFSET_HOURS } from "./period-presets";

export { BAKU_UTC_OFFSET_HOURS };

const OFFSET_MS = BAKU_UTC_OFFSET_HOURS * 3600000;
export const BAKU_TIME_ZONE = "Asia/Baku";

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
// SECONDS ARE ACCEPTED AND IGNORED. `<input type=time>` normally yields "HH:MM", but a `step`
// finer than a minute — and some browser/OS renderings on their own — yields "HH:MM:SS". Rejecting
// that threw a RangeError that callers could only flatten into a misleading generic error, so the
// seconds are parsed and dropped: this module's unit of time is the minute.
const TIME_RE = /^(\d{2}):(\d{2})(?::\d{2})?$/;

/**
 * An `<input type=date>` value plus an optional `<input type=time>` value, read as BAKU WALL CLOCK,
 * returned as the ISO instant of that moment.
 *
 * `bakuToInstant("2026-12-01", "14:30")` -> "2026-12-01T10:30:00.000Z".
 *
 * This is the replacement for `new Date(dateString).toISOString()`, which treats the same string as
 * UTC midnight and so books every plan four hours early.
 *
 * Omitting `time` means Baku midnight at the start of that day. Throws `RangeError` on anything
 * that is not a real Baku date/time, matching period-presets.ts's parser (round-trip check, so
 * 2026-02-31 and 25:00 are rejected rather than silently rolled over).
 */
export function bakuToInstant(date: string, time?: string): string {
  const d = DATE_RE.exec(date ?? "");
  if (!d) throw new RangeError("invalid date");
  const y = Number(d[1]);
  const m = Number(d[2]) - 1;
  const day = Number(d[3]);

  let hh = 0;
  let mm = 0;
  if (time != null && time !== "") {
    const t = TIME_RE.exec(time);
    if (!t) throw new RangeError("invalid time");
    hh = Number(t[1]);
    mm = Number(t[2]);
    if (hh > 23 || mm > 59) throw new RangeError("invalid time");
  }

  // Date.UTC normalises overflow, so the round-trip below is what rejects an impossible calendar
  // date instead of accepting 2026-02-31 as 3 March.
  const utcMidnight = new Date(Date.UTC(y, m, day));
  if (
    Number.isNaN(utcMidnight.getTime()) ||
    utcMidnight.getUTCMonth() !== m ||
    utcMidnight.getUTCDate() !== day
  ) {
    throw new RangeError("invalid date");
  }

  // Baku wall clock minus the offset IS the absolute instant.
  return new Date(Date.UTC(y, m, day, hh, mm) - OFFSET_MS).toISOString();
}

type FmtStyle = "date" | "time" | "dateTime";

const FORMATS: Record<FmtStyle, Intl.DateTimeFormatOptions> = {
  // Fixed en-GB so the server and the browser agree on the ORDER of the fields too. A locale-
  // dependent order is the same class of bug as a locale-dependent zone: the text changes
  // depending on who rendered it, and hydration notices.
  date: { timeZone: BAKU_TIME_ZONE, day: "2-digit", month: "short", year: "numeric" },
  time: { timeZone: BAKU_TIME_ZONE, hour: "2-digit", minute: "2-digit", hour12: false },
  dateTime: {
    timeZone: BAKU_TIME_ZONE,
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  },
};

const formatters: Partial<Record<FmtStyle, Intl.DateTimeFormat>> = {};

function formatter(style: FmtStyle): Intl.DateTimeFormat {
  // Constructing an Intl.DateTimeFormat is the expensive part; the planner renders one per row.
  return (formatters[style] ??= new Intl.DateTimeFormat("en-GB", FORMATS[style]));
}

/**
 * Render an instant in Baku local time. `value` may be a Date or anything Date accepts (a Prisma
 * DateTime serialised across the server/client boundary arrives as a string).
 *
 * An unparseable value renders as an em-dash rather than "Invalid Date".
 */
export function fmtBaku(value: Date | string, style: FmtStyle, locale: Locale = DEFAULT_LOCALE): string {
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) return "—";
  const en = formatter(style).format(d);
  // Only the month name differs: Azerbaijani uses the same day-month-year order and 24h clock.
  if (locale !== "az" || style === "time") return en;
  const month = new Date(d.getTime() + OFFSET_MS).getUTCMonth();
  return en.replace(/[A-Za-z]+/, monthName(month, locale, "short"));
}

/**
 * Has this deadline passed? `dueAt` is the END of a time box (work-plan.ts), so a meeting is
 * overdue only once its end is strictly in the past.
 *
 * EXCLUSIVE OF THE BOUNDARY: at exactly `now` the item is not yet overdue — a 10:00–11:00 meeting
 * is not overdue at 11:00:00.000, which is the moment it is finishing. Null (an undated item) is
 * never overdue.
 *
 * Zone-free by construction: comparing two absolute instants needs no offset at all. It is here
 * because every caller that formats a date also has to decide this, and the two must agree.
 */
export function isOverdue(value: Date | string | null, now: Date = new Date()): boolean {
  if (value == null) return false;
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) return false;
  return d.getTime() < now.getTime();
}

/**
 * Today's Baku calendar date as "YYYY-MM-DD" — the value an `<input type=date>` wants.
 *
 * Shifting into Baku wall clock and reading getUTC* is the same trick period-presets.ts uses, and
 * is why this is correct between 20:00Z and midnight Z, when Baku is already on the next day.
 */
export function bakuToday(now: Date = new Date()): string {
  const local = new Date(now.getTime() + OFFSET_MS);
  const y = local.getUTCFullYear();
  const m = String(local.getUTCMonth() + 1).padStart(2, "0");
  const d = String(local.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}
