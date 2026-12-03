import { describe, expect, it } from "vitest";
import { quarterBounds, type FiscalQuarter } from "../fiscal-quarter";
import {
  attainment, attainmentVsExpected, expectedByDays, expectedToDate, objectiveScore, splitTarget, status,
} from "./pacing";

const Q2: FiscalQuarter = { fy: 2026, q: 2 }; // Dec-Feb: 31 + 31 + 28 = 90 days
const Q1: FiscalQuarter = { fy: 2026, q: 1 }; // Sep-Nov: 30 + 31 + 30 = 91 days
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);

describe("splitTarget SUM", () => {
  it("months sum exactly to the quarter, weeks sum exactly to the quarter", () => {
    for (const fq of [Q1, Q2, { fy: 2027, q: 2 }, { fy: 2026, q: 3 }] as FiscalQuarter[]) {
      for (const target of [100, 91, 1, 7, 1000, 12345, 0]) {
        const s = splitTarget({ aggregation: "SUM", target }, fq);
        expect(sum(s.months.map((m) => m.target))).toBe(target);
        expect(sum(s.weeks.map((w) => w.target))).toBe(target);
        expect(s.quarterTarget).toBe(target);
      }
    }
  });

  it("week segments sum exactly to their month", () => {
    const s = splitTarget({ aggregation: "SUM", target: 100 }, Q1);
    for (const m of s.months) {
      const segs = s.weeks.flatMap((w) => w.segments).filter((x) => x.monthIndex === m.index);
      expect(sum(segs.map((x) => x.target))).toBe(m.target);
      expect(sum(segs.map((x) => x.days))).toBe(m.days);
    }
  });

  it("splits pro rata by days (Q2: 31/31/28 of 90)", () => {
    const s = splitTarget({ aggregation: "SUM", target: 90 }, Q2);
    expect(s.months.map((m) => m.target)).toEqual([31, 31, 28]);
    expect(s.months.map((m) => m.days)).toEqual([31, 31, 28]);
  });

  it("uses cumulative rounding: 100 over Q1 is 33/34/33, not three independent roundings", () => {
    const s = splitTarget({ aggregation: "SUM", target: 100 }, Q1);
    expect(s.months.map((m) => m.target)).toEqual([33, 34, 33]);
    expect(sum(s.months.map((m) => m.target))).toBe(100);
  });

  it("honours precision for fractional targets without drift", () => {
    const s = splitTarget({ aggregation: "SUM", target: 100.5 }, Q1, { precision: 2 });
    expect(sum(s.months.map((m) => m.target * 100)) ).toBeCloseTo(10050, 6);
    expect(Math.round(sum(s.weeks.map((w) => w.target)) * 100)).toBe(10050);
  });

  it("covers 13 or 14 weeks and every week has positive days", () => {
    const s = splitTarget({ aggregation: "SUM", target: 50 }, Q1);
    expect([13, 14]).toContain(s.weeks.length);
    expect(sum(s.weeks.map((w) => w.days))).toBe(91);
  });
});

describe("splitTarget MONTHLY_RATE", () => {
  it("gives EVERY month the full target; the quarter total is not the target", () => {
    const s = splitTarget({ aggregation: "MONTHLY_RATE", target: 30 }, Q2);
    expect(s.months.map((m) => m.target)).toEqual([30, 30, 30]);
    expect(s.quarterTarget).toBeNull();
  });

  it("week target = rate * days-in-week-in-month / days-in-month", () => {
    const s = splitTarget({ aggregation: "MONTHLY_RATE", target: 62 }, Q2);
    // A week fully inside December (31 days): 7/31 of 62 = 14.
    const full = s.weeks.find((w) => w.segments.length === 1 && w.segments[0].monthIndex === 1 && w.days === 7)!;
    expect(full.target).toBeCloseTo(14, 10);
    // Each month's segments reconcile to the full monthly rate.
    for (const m of s.months) {
      const segs = s.weeks.flatMap((w) => w.segments).filter((x) => x.monthIndex === m.index);
      expect(sum(segs.map((x) => x.target))).toBeCloseTo(62, 9);
    }
  });

  it("a straddling week uses each month's own length", () => {
    const s = splitTarget({ aggregation: "MONTHLY_RATE", target: 31 }, Q2);
    // Week containing 1 Jan 2027 (Fri): Mon 28 Dec - Sun 3 Jan -> 4 days Dec (31d), 3 days Jan (31d).
    const w = s.weeks.find((x) => x.segments.length === 2)!;
    const dec = w.segments.find((x) => x.monthIndex === 1)!;
    const jan = w.segments.find((x) => x.monthIndex === 2)!;
    expect(dec.target).toBeCloseTo((31 * dec.days) / 31, 10);
    expect(jan.target).toBeCloseTo((31 * jan.days) / 31, 10);
    expect(w.target).toBeCloseTo(dec.target + jan.target, 10);
  });
});

describe("splitTarget LEVEL", () => {
  it("is never divided: target is the full figure at every month and week", () => {
    const s = splitTarget({ aggregation: "LEVEL", target: 500, baseline: 100 }, Q1);
    expect(s.months.every((m) => m.target === 500)).toBe(true);
    expect(s.weeks.every((w) => w.target === 500)).toBe(true);
    expect(s.quarterTarget).toBe(500);
  });

  it("a PERCENT target of 30 stays 30 in every month (not 10% a month)", () => {
    const s = splitTarget({ aggregation: "LEVEL", target: 30, baseline: 0 }, Q2);
    expect(s.months.map((m) => m.target)).toEqual([30, 30, 30]);
    expect(s.weeks.every((w) => w.target === 30)).toBe(true);
  });

  it("milestones interpolate linearly from the baseline and land on the target at quarter end", () => {
    const s = splitTarget({ aggregation: "LEVEL", target: 190, baseline: 100 }, Q2);
    expect(s.months[0].milestone).toBeCloseTo(100 + (90 * 31) / 90, 9);
    expect(s.months[1].milestone).toBeCloseTo(100 + (90 * 62) / 90, 9);
    expect(s.months[2].milestone).toBeCloseTo(190, 9);
    expect(s.weeks[s.weeks.length - 1].milestone).toBeCloseTo(190, 9);
  });

  it("exposes a missing baseline as assumed-zero instead of hiding it", () => {
    const a = splitTarget({ aggregation: "LEVEL", target: 30, baseline: null }, Q2);
    expect(a.baselineAssumedZero).toBe(true);
    expect(a.months[2].milestone).toBeCloseTo(30, 9);
    expect(splitTarget({ aggregation: "LEVEL", target: 30, baseline: 0 }, Q2).baselineAssumedZero).toBe(false);
    expect(splitTarget({ aggregation: "SUM", target: 30 }, Q2).baselineAssumedZero).toBe(false);
  });

  it("non-LEVEL kinds carry no milestone", () => {
    expect(splitTarget({ aggregation: "SUM", target: 9 }, Q2).months[0].milestone).toBeNull();
  });
});

describe("splitTarget guards", () => {
  it("rejects non-finite targets and bad precision", () => {
    expect(() => splitTarget({ aggregation: "SUM", target: NaN }, Q2)).toThrow(RangeError);
    expect(() => splitTarget({ aggregation: "SUM", target: Infinity }, Q2)).toThrow(RangeError);
    expect(() => splitTarget({ aggregation: "SUM", target: 1 }, Q2, { precision: -1 })).toThrow(RangeError);
  });

  it("target 0 splits to zeros, no NaN", () => {
    const s = splitTarget({ aggregation: "SUM", target: 0 }, Q2);
    expect(s.months.every((m) => m.target === 0)).toBe(true);
    expect(s.weeks.every((w) => Number.isFinite(w.target) && w.target === 0)).toBe(true);
  });
});

describe("expectedToDate", () => {
  const { start, end, endInclusive } = quarterBounds(Q2);

  it("SUM: 0 at the first instant, almost all at the last, full at/after end", () => {
    const spec = { aggregation: "SUM", target: 90 } as const;
    expect(expectedToDate(spec, Q2, start).value).toBe(0);
    expect(expectedToDate(spec, Q2, endInclusive).value).toBeCloseTo(90, 5);
    expect(expectedToDate(spec, Q2, end).value).toBe(90);
    expect(expectedToDate(spec, Q2, new Date(end.getTime() + 1e10)).value).toBe(90);
    expect(expectedToDate(spec, Q2, new Date(start.getTime() - 1e10)).value).toBe(0);
  });

  it("SUM: target * elapsedDays / totalDays", () => {
    const now = new Date(start.getTime() + 45 * 86_400_000);
    expect(expectedToDate({ aggregation: "SUM", target: 200 }, Q2, now).value).toBeCloseTo(100, 9);
  });

  it("MONTHLY_RATE: paced within the current month only", () => {
    const spec = { aggregation: "MONTHLY_RATE", target: 30 } as const;
    expect(expectedToDate(spec, Q2, start).value).toBe(0);
    // Halfway through January (31 days, starts 31 Dec 20:00Z).
    const jan = new Date(Date.UTC(2027, 0, 1) - 4 * 3600000);
    const half = new Date(jan.getTime() + 15.5 * 86_400_000);
    expect(expectedToDate(spec, Q2, half).value).toBeCloseTo(15, 9);
    // First instant of a new month resets to 0; last instant of the quarter is ~ full monthly rate.
    expect(expectedToDate(spec, Q2, jan).value).toBe(0);
    expect(expectedToDate(spec, Q2, endInclusive).value).toBeCloseTo(30, 4);
    expect(expectedToDate(spec, Q2, end).value).toBe(30);
  });

  it("LEVEL: interpolates from baseline; starts at baseline, ends at target", () => {
    const spec = { aggregation: "LEVEL", target: 40, baseline: 10 } as const;
    expect(expectedToDate(spec, Q2, start).value).toBe(10);
    expect(expectedToDate(spec, Q2, end).value).toBe(40);
    const mid = new Date(start.getTime() + 45 * 86_400_000);
    expect(expectedToDate(spec, Q2, mid).value).toBeCloseTo(25, 9);
  });

  it("LEVEL with null baseline: treated as 0 and flagged", () => {
    const r = expectedToDate({ aggregation: "LEVEL", target: 30, baseline: null }, Q2, new Date(start.getTime() + 45 * 86_400_000));
    expect(r.value).toBeCloseTo(15, 9);
    expect(r.baselineAssumedZero).toBe(true);
  });

  it("LEVEL supports a falling target (reduce to a lower level)", () => {
    const r = expectedToDate({ aggregation: "LEVEL", target: 0, baseline: 10 }, Q2, new Date(start.getTime() + 45 * 86_400_000));
    expect(r.value).toBeCloseTo(5, 9);
  });
});

describe("expectedByDays guards", () => {
  it("totalDays 0 (or negative) -> null, never NaN/Infinity", () => {
    expect(expectedByDays({ aggregation: "SUM", target: 10 }, 0, 0)).toBeNull();
    expect(expectedByDays({ aggregation: "LEVEL", target: 10, baseline: 1 }, 5, 0)).toBeNull();
    expect(expectedByDays({ aggregation: "MONTHLY_RATE", target: 10 }, 1, -3)).toBeNull();
  });
  it("non-finite inputs -> null", () => {
    expect(expectedByDays({ aggregation: "SUM", target: NaN }, 1, 10)).toBeNull();
    expect(expectedByDays({ aggregation: "SUM", target: 5 }, Infinity, 10)).toBeNull();
  });
  it("clamps elapsed into [0, total]", () => {
    expect(expectedByDays({ aggregation: "SUM", target: 10 }, -5, 10)).toBe(0);
    expect(expectedByDays({ aggregation: "SUM", target: 10 }, 99, 10)).toBe(10);
  });
  it("target 0 -> 0", () => {
    expect(expectedByDays({ aggregation: "SUM", target: 0 }, 5, 10)).toBe(0);
  });
});

describe("attainment", () => {
  it("SUM / MONTHLY_RATE: actual / target", () => {
    expect(attainment(50, 100, null, "SUM")).toBe(0.5);
    expect(attainment(30, 20, undefined, "MONTHLY_RATE")).toBe(1.5);
  });
  it("LEVEL measures from the baseline, not zero", () => {
    // 100 -> 200, now at 150: halfway, not 75%.
    expect(attainment(150, 200, 100, "LEVEL")).toBe(0.5);
    expect(attainment(100, 200, 100, "LEVEL")).toBe(0);
    expect(attainment(200, 200, 100, "LEVEL")).toBe(1);
  });
  it("LEVEL with null baseline measures from 0", () => {
    expect(attainment(15, 30, null, "LEVEL")).toBe(0.5);
  });
  it("LEVEL with a falling target", () => {
    expect(attainment(5, 0, 10, "LEVEL")).toBe(0.5);
  });
  it("null when there is no data", () => {
    expect(attainment(null, 100, 0, "SUM")).toBeNull();
    expect(attainment(NaN, 100, 0, "SUM")).toBeNull();
  });
  it("target 0 -> null, never NaN/Infinity", () => {
    expect(attainment(5, 0, null, "SUM")).toBeNull();
    expect(attainment(0, 0, null, "MONTHLY_RATE")).toBeNull();
    expect(attainment(5, 0, 0, "LEVEL")).toBeNull();
  });
  it("LEVEL target equal to baseline -> null", () => {
    expect(attainment(5, 10, 10, "LEVEL")).toBeNull();
  });
});

describe("attainmentVsExpected", () => {
  it("ratio against the expected line", () => {
    expect(attainmentVsExpected(40, 50, null, "SUM")).toBe(0.8);
    expect(attainmentVsExpected(150, 175, 100, "LEVEL")).toBeCloseTo(50 / 75, 12);
  });
  it("expected 0 (e.g. first instant) -> 1, not Infinity", () => {
    expect(attainmentVsExpected(0, 0, null, "SUM")).toBe(1);
    expect(attainmentVsExpected(7, 0, null, "MONTHLY_RATE")).toBe(1);
    expect(attainmentVsExpected(100, 100, 100, "LEVEL")).toBe(1);
  });
  it("null when actual or expected is missing", () => {
    expect(attainmentVsExpected(null, 5, null, "SUM")).toBeNull();
    expect(attainmentVsExpected(5, null, null, "SUM")).toBeNull();
  });
});

describe("status", () => {
  it("thresholds: >=1 on_track, 0.8..<1 at_risk, <0.8 behind", () => {
    expect(status(1)).toBe("on_track");
    expect(status(1.7)).toBe("on_track");
    expect(status(0.99)).toBe("at_risk");
    expect(status(0.8)).toBe("at_risk");
    expect(status(0.79)).toBe("behind");
    expect(status(0)).toBe("behind");
    expect(status(-0.5)).toBe("behind");
  });
  it("null / NaN -> no_data", () => {
    expect(status(null)).toBe("no_data");
    expect(status(NaN)).toBe("no_data");
  });
});

describe("objectiveScore", () => {
  it("weighted mean", () => {
    expect(objectiveScore([{ weight: 1, attainment: 1 }, { weight: 3, attainment: 0.2 }])).toBeCloseTo(0.4, 12);
  });
  it("caps each attainment at 1.0 so an overshoot cannot mask a miss", () => {
    expect(objectiveScore([{ weight: 1, attainment: 5 }, { weight: 1, attainment: 0 }])).toBe(0.5);
    expect(objectiveScore([{ weight: 1, attainment: 9 }])).toBe(1);
  });
  it("floors negative attainment at 0", () => {
    expect(objectiveScore([{ weight: 1, attainment: -2 }, { weight: 1, attainment: 1 }])).toBe(0.5);
  });
  it("normalises by the weights actually present (no-data KRs are excluded)", () => {
    expect(objectiveScore([{ weight: 1, attainment: 1 }, { weight: 9, attainment: null }])).toBe(1);
    expect(objectiveScore([{ weight: 2, attainment: 0.5 }, { weight: 2, attainment: null }, { weight: 2, attainment: 1 }])).toBe(0.75);
  });
  it("all no_data -> null", () => {
    expect(objectiveScore([{ weight: 1, attainment: null }, { weight: 2, attainment: null }])).toBeNull();
  });
  it("empty list -> null", () => {
    expect(objectiveScore([])).toBeNull();
  });
  it("weights summing to 0 -> null, never NaN", () => {
    expect(objectiveScore([{ weight: 0, attainment: 1 }, { weight: 0, attainment: 0.5 }])).toBeNull();
  });
  it("ignores negative / non-finite weights", () => {
    expect(objectiveScore([{ weight: -1, attainment: 1 }, { weight: 2, attainment: 0.5 }])).toBe(0.5);
    expect(objectiveScore([{ weight: NaN, attainment: 1 }])).toBeNull();
  });
});
