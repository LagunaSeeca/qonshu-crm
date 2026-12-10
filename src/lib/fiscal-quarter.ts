// Fiscal quarters in BAKU time. Owner-defined calendar (not negotiable):
//   Q1 = Sep-Nov, Q2 = Dec-Feb, Q3 = Mar-May, Q4 = Jun-Aug.   Q2 crosses the calendar year.
//
// `fy` is the calendar year containing that fiscal year's SEPTEMBER, so Dec 2026 - Feb 2027 is
// { fy: 2026, q: 2 } and 31 Aug 2027 is { fy: 2026, q: 4 }.
//
// All boundaries are Baku midnights built with `bakuStart` from period-presets.ts, which owns the
// fixed UTC+4 offset (no DST). Nothing here uses local-time Date arithmetic. Client-safe: it only
// imports period-presets and the pure translation core.
//
// Every range is HALF-OPEN [start, end). `endInclusive` is end - 1ms for callers that follow the
// 23:59:59.999 convention of period-presets.

import { DEFAULT_LOCALE, monthName, type Locale } from "@/lib/i18n/core";
import { BAKU_UTC_OFFSET_HOURS, bakuStart } from "./period-presets";

const OFFSET_MS = BAKU_UTC_OFFSET_HOURS * 3600000;
export const DAY_MS = 86_400_000;

export type FiscalQuarter = { fy: number; q: 1 | 2 | 3 | 4 };

// Azerbaijani numbers its quarters in Roman numerals: "II rüb".
const ROMAN = ["I", "II", "III", "IV"] as const;

/** The fiscal quarter containing `instant`, judged on the BAKU wall clock. */
export function quarterOf(instant: Date): FiscalQuarter {
  // Shift into Baku wall clock so the getUTC* readers return Baku's year/month.
  const local = new Date(instant.getTime() + OFFSET_MS);
  const y = local.getUTCFullYear();
  const m0 = local.getUTCMonth();
  return {
    fy: m0 >= 8 ? y : y - 1,
    q: (Math.floor(((m0 - 8 + 12) % 12) / 3) + 1) as 1 | 2 | 3 | 4,
  };
}

/** Half-open [start, end) in absolute instants; `endInclusive` is end - 1ms. */
export function quarterBounds(fq: FiscalQuarter): { start: Date; end: Date; endInclusive: Date } {
  // Date.UTC normalises month overflow, so month 11+ rolls into fy + 1 correctly.
  const start = bakuStart(fq.fy, 8 + 3 * (fq.q - 1));
  const end = bakuStart(fq.fy, 8 + 3 * fq.q);
  return { start, end, endInclusive: new Date(end.getTime() - 1) };
}

/** e.g. "FY 2026/27 · Q2 (Dec–Feb)", or "2026/27 maliyyə ili · II rüb (dek–fev)". */
export function quarterLabel(fq: FiscalQuarter, locale: Locale = DEFAULT_LOCALE): string {
  const next = String((fq.fy + 1) % 100).padStart(2, "0");
  const first = 8 + 3 * (fq.q - 1);
  const months = `${monthName(first % 12, locale, "short")}–${monthName((first + 2) % 12, locale, "short")}`;
  return locale === "az"
    ? `${fq.fy}/${next} maliyyə ili · ${ROMAN[fq.q - 1]} rüb (${months})`
    : `FY ${fq.fy}/${next} · Q${fq.q} (${months})`;
}

/** The three Baku calendar months of the quarter, each half-open. */
export function monthsIn(fq: FiscalQuarter): { start: Date; end: Date }[] {
  const first = 8 + 3 * (fq.q - 1);
  return [0, 1, 2].map((i) => ({
    start: bakuStart(fq.fy, first + i),
    end: bakuStart(fq.fy, first + i + 1),
  }));
}

/**
 * Weeks start MONDAY (Baku) and are clipped to the quarter, so the first and last may be partial.
 * They tile [start, end) exactly: each week's end is the next week's start. Numbered from 1.
 */
export function weeksIn(fq: FiscalQuarter): { index: number; start: Date; end: Date }[] {
  const { start, end } = quarterBounds(fq);
  const weeks: { index: number; start: Date; end: Date }[] = [];
  let cursor = start.getTime();
  const stop = end.getTime();
  while (cursor < stop) {
    // Baku weekday of this instant (0 = Sunday). Days to the next Monday is 1..7, never 0, so a
    // cursor sitting on a Monday advances a full week.
    const dow = new Date(cursor + OFFSET_MS).getUTCDay();
    const toMonday = ((8 - dow) % 7) || 7;
    const next = Math.min(cursor + toMonday * DAY_MS, stop);
    weeks.push({ index: weeks.length + 1, start: new Date(cursor), end: new Date(next) });
    cursor = next;
  }
  return weeks;
}

/** Whole days in the quarter (90, 91 or 92). Exact because Baku has no DST. */
export function daysIn(fq: FiscalQuarter): number {
  const { start, end } = quarterBounds(fq);
  return (end.getTime() - start.getTime()) / DAY_MS;
}

export function previousQuarter(fq: FiscalQuarter): FiscalQuarter {
  return fq.q === 1 ? { fy: fq.fy - 1, q: 4 } : { fy: fq.fy, q: (fq.q - 1) as 1 | 2 | 3 | 4 };
}

export function nextQuarter(fq: FiscalQuarter): FiscalQuarter {
  return fq.q === 4 ? { fy: fq.fy + 1, q: 1 } : { fy: fq.fy, q: (fq.q + 1) as 1 | 2 | 3 | 4 };
}
