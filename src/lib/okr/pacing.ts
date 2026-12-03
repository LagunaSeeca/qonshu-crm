// OKR pacing and splitting math. PURE: no DB, no React, no I/O.
//
// Three aggregation kinds decide how a key-result target behaves over a quarter:
//   SUM          target = quarterly TOTAL of events. Split pro rata by days.
//   MONTHLY_RATE target = a PER-MONTH figure ("p/m"). EVERY month gets the full target; the quarter
//                total is NOT the target.
//   LEVEL        target = a stock/ratio to REACH by quarter end. NEVER divided. Percentages are
//                ALWAYS this: 30% penetration is 30% in every month, not 10% a month.
//
// Divide-by-zero policy (each is deliberate and tested, nothing here returns NaN/Infinity):
//   totalDays <= 0            -> expectedByDays returns null
//   attainment, goal == base  -> null (nothing measurable)
//   attainmentVsExpected,
//     expected == base        -> 1 (nothing expected yet, so cannot be behind)
//   objectiveScore, no usable weight -> null

import {
  DAY_MS,
  type FiscalQuarter,
  monthsIn,
  quarterBounds,
  weeksIn,
} from "../fiscal-quarter";

export type OkrAggregation = "SUM" | "MONTHLY_RATE" | "LEVEL";
export type OkrStatus = "on_track" | "at_risk" | "behind" | "no_data";

export type TargetSpec = {
  aggregation: OkrAggregation;
  target: number;
  /** LEVEL only. Null/undefined is treated as 0 and surfaced via `baselineAssumedZero`. */
  baseline?: number | null;
};

const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

/** The baseline actually used: LEVEL with no baseline falls back to 0, and says so. */
function resolveBaseline(spec: TargetSpec): { baseline: number; assumedZero: boolean } {
  if (spec.aggregation !== "LEVEL") return { baseline: 0, assumedZero: false };
  if (isNum(spec.baseline)) return { baseline: spec.baseline, assumedZero: false };
  return { baseline: 0, assumedZero: true };
}

/**
 * Expected value after `elapsedDays` of `totalDays`. Null when totalDays <= 0 or any input is
 * not finite. `elapsedDays` is clamped to [0, totalDays].
 *
 * SUM and MONTHLY_RATE are the same pro-rata line (for MONTHLY_RATE pass the CURRENT MONTH's
 * elapsed/total); LEVEL interpolates from the baseline.
 */
export function expectedByDays(spec: TargetSpec, elapsedDays: number, totalDays: number): number | null {
  if (!isNum(spec.target) || !isNum(elapsedDays) || !isNum(totalDays) || totalDays <= 0) return null;
  const e = Math.min(Math.max(elapsedDays, 0), totalDays);
  if (spec.aggregation === "LEVEL") {
    const { baseline } = resolveBaseline(spec);
    return baseline + ((spec.target - baseline) * e) / totalDays;
  }
  return (spec.target * e) / totalDays;
}

/**
 * Where the target says we should be at `now`. `now` outside the quarter clamps to its first
 * instant (nothing elapsed) or its end (everything elapsed).
 */
export function expectedToDate(
  spec: TargetSpec,
  fq: FiscalQuarter,
  now: Date,
): { value: number | null; baselineAssumedZero: boolean } {
  const { assumedZero } = resolveBaseline(spec);
  const { start, end } = quarterBounds(fq);
  const t = Math.min(Math.max(now.getTime(), start.getTime()), end.getTime());

  if (spec.aggregation !== "MONTHLY_RATE") {
    const total = (end.getTime() - start.getTime()) / DAY_MS;
    return { value: expectedByDays(spec, (t - start.getTime()) / DAY_MS, total), baselineAssumedZero: assumedZero };
  }
  // MONTHLY_RATE: pace within the month that contains `now` (the last month once the quarter is over).
  const months = monthsIn(fq);
  const m = months.find((x) => t < x.end.getTime()) ?? months[months.length - 1];
  const total = (m.end.getTime() - m.start.getTime()) / DAY_MS;
  const elapsed = (Math.min(t, m.end.getTime()) - m.start.getTime()) / DAY_MS;
  return { value: expectedByDays(spec, elapsed, total), baselineAssumedZero: assumedZero };
}

export type MonthSplit = {
  index: number; // 1..3
  start: Date;
  end: Date;
  days: number;
  /** SUM: this month's share. MONTHLY_RATE: the FULL monthly target. LEVEL: the full target, undivided. */
  target: number;
  /** LEVEL only: where the level should be by the END of this month (linear from baseline). */
  milestone: number | null;
};

export type WeekSplit = {
  index: number; // 1..14
  start: Date;
  end: Date;
  days: number;
  /** Sum of the segments for SUM/MONTHLY_RATE; the full target for LEVEL. */
  target: number;
  milestone: number | null;
  /** A week can straddle two months; each month's share is tracked so weeks reconcile to months. */
  segments: { monthIndex: number; days: number; target: number }[];
};

export type TargetSplit = {
  aggregation: OkrAggregation;
  /** SUM/LEVEL: the quarter target. MONTHLY_RATE: null (the quarter total is NOT the target). */
  quarterTarget: number | null;
  baselineAssumedZero: boolean;
  months: MonthSplit[];
  weeks: WeekSplit[];
};

/**
 * Split a target into the quarter's months and Monday-weeks.
 *
 * SUM is allocated by CUMULATIVE rounding, never part-by-part: month i gets
 * round(T * cumDays_i / total) - round(T * cumDays_(i-1) / total), so months sum EXACTLY to the
 * quarter. A week that straddles a month boundary is cut into per-month segments, each allocated
 * from its month the same way, so segments sum exactly to their month and weeks sum exactly to
 * the quarter. Rounding is to `precision` decimals (default 0, whole events); the total equals the
 * target rounded to that precision, so an integer target is preserved exactly.
 *
 * Throws RangeError on a non-finite target or a negative precision.
 */
export function splitTarget(spec: TargetSpec, fq: FiscalQuarter, opts: { precision?: number } = {}): TargetSplit {
  if (!isNum(spec.target)) throw new RangeError("target must be a finite number");
  const precision = opts.precision ?? 0;
  if (!Number.isInteger(precision) || precision < 0) throw new RangeError("precision must be a non-negative integer");
  const scale = 10 ** precision;

  const { assumedZero } = resolveBaseline(spec);
  const q = quarterBounds(fq);
  const totalDays = (q.end.getTime() - q.start.getTime()) / DAY_MS;
  const days = (a: Date, b: Date) => (b.getTime() - a.getTime()) / DAY_MS;
  const milestoneAt = (end: Date) =>
    spec.aggregation === "LEVEL" ? expectedByDays(spec, days(q.start, end), totalDays) : null;

  const monthRanges = monthsIn(fq);
  const weekRanges = weeksIn(fq);

  // Cumulative allocation of `whole` (in scaled integer units) across consecutive day counts.
  const allocate = (whole: number, dayCounts: number[]): number[] => {
    const total = dayCounts.reduce((a, b) => a + b, 0);
    let cum = 0;
    let prev = 0;
    return dayCounts.map((d) => {
      cum += d;
      const at = Math.round((whole * cum) / total);
      const part = at - prev;
      prev = at;
      return part;
    });
  };

  // Per-month scaled targets (SUM) or full target (others).
  const monthDays = monthRanges.map((m) => days(m.start, m.end));
  const sumWhole = Math.round(spec.target * scale);
  const monthScaled = spec.aggregation === "SUM" ? allocate(sumWhole, monthDays) : null;
  const monthTarget = (i: number): number => {
    if (monthScaled) return monthScaled[i] / scale;
    return spec.target; // MONTHLY_RATE: full rate; LEVEL: undivided
  };

  // Week segments: intersect each week with each month.
  const segs = weekRanges.map((w) => {
    const out: { monthIndex: number; days: number; start: Date; end: Date; target: number }[] = [];
    monthRanges.forEach((m, mi) => {
      const s = Math.max(w.start.getTime(), m.start.getTime());
      const e = Math.min(w.end.getTime(), m.end.getTime());
      if (e > s) out.push({ monthIndex: mi + 1, days: (e - s) / DAY_MS, start: new Date(s), end: new Date(e), target: 0 });
    });
    return out;
  });

  if (spec.aggregation === "SUM") {
    // Within each month, allocate its scaled target over that month's segments in time order.
    monthRanges.forEach((_, mi) => {
      const inMonth = segs.flat().filter((s) => s.monthIndex === mi + 1);
      const parts = allocate(monthScaled![mi], inMonth.map((s) => s.days));
      inMonth.forEach((s, k) => (s.target = parts[k] / scale));
    });
  } else if (spec.aggregation === "MONTHLY_RATE") {
    segs.flat().forEach((s) => (s.target = (spec.target * s.days) / monthDays[s.monthIndex - 1]));
  } else {
    segs.flat().forEach((s) => (s.target = spec.target));
  }

  const months: MonthSplit[] = monthRanges.map((m, i) => ({
    index: i + 1,
    start: m.start,
    end: m.end,
    days: monthDays[i],
    target: monthTarget(i),
    milestone: milestoneAt(m.end),
  }));

  const weeks: WeekSplit[] = weekRanges.map((w, i) => {
    const segments = segs[i].map((s) => ({ monthIndex: s.monthIndex, days: s.days, target: s.target }));
    const target =
      spec.aggregation === "LEVEL"
        ? spec.target
        : spec.aggregation === "SUM"
          ? // Sum in scaled integers so the week total carries no float drift.
            segments.reduce((a, s) => a + Math.round(s.target * scale), 0) / scale
          : segments.reduce((a, s) => a + s.target, 0);
    return { index: w.index, start: w.start, end: w.end, days: days(w.start, w.end), target, milestone: milestoneAt(w.end), segments };
  });

  return {
    aggregation: spec.aggregation,
    quarterTarget: spec.aggregation === "MONTHLY_RATE" ? null : spec.aggregation === "SUM" ? sumWhole / scale : spec.target,
    baselineAssumedZero: assumedZero,
    months,
    weeks,
  };
}

/**
 * Progress of `actual` toward `target` as a ratio (1 = done). Null when there is no data
 * (actual null/non-finite) or the goal is unmeasurable (SUM/MONTHLY_RATE target 0; LEVEL target
 * equal to baseline). LEVEL is measured from the baseline, not from zero, and works for targets
 * below the baseline (e.g. reduce churn). Not capped: a cap belongs to objectiveScore.
 */
export function attainment(
  actual: number | null,
  target: number,
  baseline: number | null | undefined,
  aggregation: OkrAggregation,
): number | null {
  if (!isNum(actual) || !isNum(target)) return null;
  const base = aggregation === "LEVEL" ? (isNum(baseline) ? baseline : 0) : 0;
  const denom = target - base;
  if (denom === 0) return null;
  return (actual - base) / denom;
}

/**
 * Pace check: `actual` against what was EXPECTED by now (not the final target), same baseline
 * rule as attainment. When nothing is expected yet (expected == baseline, e.g. the first instant)
 * returns 1, because you cannot be behind a zero line.
 */
export function attainmentVsExpected(
  actual: number | null,
  expected: number | null,
  baseline: number | null | undefined,
  aggregation: OkrAggregation,
): number | null {
  if (!isNum(actual) || !isNum(expected)) return null;
  const base = aggregation === "LEVEL" ? (isNum(baseline) ? baseline : 0) : 0;
  const denom = expected - base;
  if (denom === 0) return 1;
  return (actual - base) / denom;
}

/** on_track >= 1.0, at_risk 0.8..<1.0, behind < 0.8, no_data for null/non-finite. */
export function status(attainmentVsExpected: number | null): OkrStatus {
  if (!isNum(attainmentVsExpected)) return "no_data";
  if (attainmentVsExpected >= 1) return "on_track";
  if (attainmentVsExpected >= 0.8) return "at_risk";
  return "behind";
}

/**
 * Weighted mean of key-result attainment. Each attainment is clamped to [0, 1] so one overshoot
 * cannot mask a miss (and a regression cannot drive the score negative). Normalised by the sum
 * of the weights actually PRESENT: no-data key results and non-positive/non-finite weights are
 * excluded from both numerator and denominator. Null when nothing usable remains.
 */
export function objectiveScore(keyResults: { weight: number; attainment: number | null }[]): number | null {
  let num = 0;
  let den = 0;
  for (const kr of keyResults) {
    if (!isNum(kr.attainment) || !isNum(kr.weight) || kr.weight <= 0) continue;
    num += kr.weight * Math.min(Math.max(kr.attainment, 0), 1);
    den += kr.weight;
  }
  return den > 0 ? num / den : null;
}
