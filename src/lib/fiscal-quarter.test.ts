import { describe, expect, it } from "vitest";
import {
  daysIn, monthsIn, nextQuarter, previousQuarter, quarterBounds, quarterLabel, quarterOf, weeksIn,
  type FiscalQuarter,
} from "./fiscal-quarter";

// Baku wall-clock noon on a date, as an absolute instant (UTC+4).
const baku = (y: number, m: number, d: number, h = 12) => new Date(Date.UTC(y, m - 1, d, h) - 4 * 3600000);

describe("quarterOf", () => {
  it.each([
    ["31 Aug 2026 -> prev fy Q4", baku(2026, 8, 31), { fy: 2025, q: 4 }],
    ["1 Sep 2026 -> Q1", baku(2026, 9, 1), { fy: 2026, q: 1 }],
    ["30 Nov 2026 -> Q1", baku(2026, 11, 30), { fy: 2026, q: 1 }],
    ["1 Dec 2026 -> Q2, fy unchanged", baku(2026, 12, 1), { fy: 2026, q: 2 }],
    ["1 Jan 2027 -> Q2 fy2026", baku(2027, 1, 1), { fy: 2026, q: 2 }],
    ["28 Feb 2027 -> Q2", baku(2027, 2, 28), { fy: 2026, q: 2 }],
    ["29 Feb 2028 -> Q2", baku(2028, 2, 29), { fy: 2027, q: 2 }],
    ["1 Mar 2027 -> Q3", baku(2027, 3, 1), { fy: 2026, q: 3 }],
    ["1 Jun 2027 -> Q4", baku(2027, 6, 1), { fy: 2026, q: 4 }],
    ["31 Aug 2027 -> Q4 of fy2026", baku(2027, 8, 31), { fy: 2026, q: 4 }],
  ] as [string, Date, FiscalQuarter][])("%s", (_n, d, exp) => {
    expect(quarterOf(d)).toEqual(exp);
  });

  it("2026-08-31T20:00:00Z is already 1 Sep in Baku -> Q1, not the previous Q4", () => {
    expect(quarterOf(new Date("2026-08-31T20:00:00Z"))).toEqual({ fy: 2026, q: 1 });
    expect(quarterOf(new Date("2026-08-31T19:59:59.999Z"))).toEqual({ fy: 2025, q: 4 });
  });

  it("same Baku-vs-UTC edge at the other quarter starts", () => {
    expect(quarterOf(new Date("2026-11-30T20:00:00Z"))).toEqual({ fy: 2026, q: 2 });
    expect(quarterOf(new Date("2026-11-30T19:59:59.999Z"))).toEqual({ fy: 2026, q: 1 });
    expect(quarterOf(new Date("2026-12-31T20:00:00Z"))).toEqual({ fy: 2026, q: 2 }); // 1 Jan Baku
  });
});

describe("quarterBounds", () => {
  it("is half-open on Baku midnights", () => {
    const b = quarterBounds({ fy: 2026, q: 1 });
    expect(b.start.toISOString()).toBe("2026-08-31T20:00:00.000Z");
    expect(b.end.toISOString()).toBe("2026-11-30T20:00:00.000Z");
    expect(b.endInclusive.getTime()).toBe(b.end.getTime() - 1);
  });

  it("Q2 crosses the calendar year; Q3 lands in fy+1", () => {
    expect(quarterBounds({ fy: 2026, q: 2 }).end.toISOString()).toBe("2027-02-28T20:00:00.000Z");
    expect(quarterBounds({ fy: 2026, q: 3 }).start.toISOString()).toBe("2027-02-28T20:00:00.000Z");
    expect(quarterBounds({ fy: 2026, q: 4 }).end.toISOString()).toBe("2027-08-31T20:00:00.000Z");
  });

  it("quarters tile with no gap: each end is the next start", () => {
    let fq: FiscalQuarter = { fy: 2026, q: 1 };
    for (let i = 0; i < 8; i++) {
      expect(quarterBounds(fq).end.getTime()).toBe(quarterBounds(nextQuarter(fq)).start.getTime());
      fq = nextQuarter(fq);
    }
  });

  it("bounds round-trip through quarterOf", () => {
    for (const fq of [{ fy: 2026, q: 1 }, { fy: 2026, q: 2 }, { fy: 2027, q: 3 }, { fy: 2027, q: 4 }] as FiscalQuarter[]) {
      const b = quarterBounds(fq);
      expect(quarterOf(b.start)).toEqual(fq);
      expect(quarterOf(b.endInclusive)).toEqual(fq);
      expect(quarterOf(b.end)).toEqual(nextQuarter(fq));
    }
  });
});

describe("daysIn", () => {
  it("counts days exactly", () => {
    expect(daysIn({ fy: 2026, q: 1 })).toBe(91); // Sep30+Oct31+Nov30
    expect(daysIn({ fy: 2026, q: 2 })).toBe(90); // Dec31+Jan31+Feb28
    expect(daysIn({ fy: 2027, q: 2 })).toBe(91); // ... Feb 2028 has 29 days
    expect(daysIn({ fy: 2026, q: 3 })).toBe(92);
    expect(daysIn({ fy: 2026, q: 4 })).toBe(92);
  });
});

describe("quarterLabel", () => {
  it("formats FY and month range", () => {
    expect(quarterLabel({ fy: 2026, q: 2 })).toBe("FY 2026/27 · Q2 (Dec–Feb)");
    expect(quarterLabel({ fy: 2026, q: 1 })).toBe("FY 2026/27 · Q1 (Sep–Nov)");
    expect(quarterLabel({ fy: 2026, q: 3 })).toBe("FY 2026/27 · Q3 (Mar–May)");
    expect(quarterLabel({ fy: 2026, q: 4 })).toBe("FY 2026/27 · Q4 (Jun–Aug)");
    expect(quarterLabel({ fy: 2099, q: 1 })).toBe("FY 2099/00 · Q1 (Sep–Nov)");
  });
});

describe("previous / next", () => {
  it("wraps across fiscal years", () => {
    expect(previousQuarter({ fy: 2026, q: 1 })).toEqual({ fy: 2025, q: 4 });
    expect(previousQuarter({ fy: 2026, q: 3 })).toEqual({ fy: 2026, q: 2 });
    expect(nextQuarter({ fy: 2026, q: 4 })).toEqual({ fy: 2027, q: 1 });
    expect(nextQuarter({ fy: 2026, q: 2 })).toEqual({ fy: 2026, q: 3 });
  });
});

describe("monthsIn", () => {
  it("returns the 3 contiguous Baku months", () => {
    const m = monthsIn({ fy: 2026, q: 2 });
    expect(m.map((x) => x.start.toISOString())).toEqual([
      "2026-11-30T20:00:00.000Z", "2026-12-31T20:00:00.000Z", "2027-01-31T20:00:00.000Z",
    ]);
    expect(m[2].end.toISOString()).toBe("2027-02-28T20:00:00.000Z");
    expect(m[0].end.getTime()).toBe(m[1].start.getTime());
  });
});

describe("weeksIn", () => {
  const cases: FiscalQuarter[] = [
    { fy: 2026, q: 1 }, { fy: 2026, q: 2 }, { fy: 2026, q: 3 }, { fy: 2026, q: 4 }, { fy: 2027, q: 2 },
  ];

  it.each(cases)("tiles the quarter exactly with no gap or overlap (%o)", (fq) => {
    const { start, end } = quarterBounds(fq);
    const w = weeksIn(fq);
    expect(w[0].start.getTime()).toBe(start.getTime());
    expect(w[w.length - 1].end.getTime()).toBe(end.getTime());
    for (let i = 1; i < w.length; i++) expect(w[i].start.getTime()).toBe(w[i - 1].end.getTime());
    w.forEach((x, i) => {
      expect(x.index).toBe(i + 1);
      expect(x.end.getTime()).toBeGreaterThan(x.start.getTime());
    });
    expect([13, 14]).toContain(w.length);
  });

  it.each(cases)("every week after the first starts on a Monday in Baku (%o)", (fq) => {
    const w = weeksIn(fq);
    for (const x of w.slice(1)) {
      const local = new Date(x.start.getTime() + 4 * 3600000);
      expect(local.getUTCDay()).toBe(1);
      expect(local.getUTCHours()).toBe(0);
    }
  });

  it("clips the first and last weeks; interior weeks are 7 days", () => {
    // Q1 FY2026 starts Tue 1 Sep 2026 -> first week is Tue-Sun = 6 days.
    const w = weeksIn({ fy: 2026, q: 1 });
    expect((w[0].end.getTime() - w[0].start.getTime()) / 86_400_000).toBe(6);
    for (const x of w.slice(1, -1)) expect((x.end.getTime() - x.start.getTime()) / 86_400_000).toBe(7);
  });

  it("a quarter starting on a Monday gets a full first week", () => {
    // 1 Mar 2027 is a Monday.
    const w = weeksIn({ fy: 2026, q: 3 });
    expect((w[0].end.getTime() - w[0].start.getTime()) / 86_400_000).toBe(7);
  });
});
