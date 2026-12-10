import { describe, it, expect } from "vitest";
import { resolvePeriod, periodFromParams, inclusiveEndDate, inclusiveEnd, resolveWonWindow } from "./period";
import { bakuToday } from "@/lib/baku-time";

const iso = (p: { from: Date; to: Date }) => [p.from.toISOString(), p.to.toISOString()];
// Wed 2026-07-15 12:00 Baku-ish (08:00Z)
const now = new Date("2026-07-15T08:00:00Z");

describe("resolvePeriod presets (Baku, half-open)", () => {
  it("TODAY", () => {
    expect(iso(resolvePeriod({ type: "TODAY" }, now))).toEqual(["2026-07-14T20:00:00.000Z", "2026-07-15T20:00:00.000Z"]);
  });
  it("WEEK starts Monday", () => {
    // Wed 15 Jul -> Mon 13 Jul .. Mon 20 Jul
    expect(iso(resolvePeriod({ type: "WEEK" }, now))).toEqual(["2026-07-12T20:00:00.000Z", "2026-07-19T20:00:00.000Z"]);
  });
  it("WEEK on a Monday and on a Sunday", () => {
    const mon = resolvePeriod({ type: "WEEK" }, new Date("2026-07-13T00:30:00Z"));
    expect(mon.from.toISOString()).toBe("2026-07-12T20:00:00.000Z");
    const sun = resolvePeriod({ type: "WEEK" }, new Date("2026-07-19T10:00:00Z"));
    expect(sun.from.toISOString()).toBe("2026-07-12T20:00:00.000Z");
    // Sunday 20:00Z is already Monday in Baku -> next week
    const sunLate = resolvePeriod({ type: "WEEK" }, new Date("2026-07-19T21:00:00Z"));
    expect(sunLate.from.toISOString()).toBe("2026-07-19T20:00:00.000Z");
  });
  it("MONTH and YEAR", () => {
    expect(iso(resolvePeriod({ type: "MONTH" }, now))).toEqual(["2026-06-30T20:00:00.000Z", "2026-07-31T20:00:00.000Z"]);
    expect(iso(resolvePeriod({ type: "YEAR" }, now))).toEqual(["2025-12-31T20:00:00.000Z", "2026-12-31T20:00:00.000Z"]);
    expect(resolvePeriod({ type: "MONTH" }, now).label).toBe("July 2026");
  });
  it("00:00-04:00 Baku on the 1st is the NEW month (still the old month in UTC)", () => {
    const p = resolvePeriod({ type: "MONTH" }, new Date("2026-07-31T21:30:00Z")); // 01:30 Baku 1 Aug
    expect(iso(p)).toEqual(["2026-07-31T20:00:00.000Z", "2026-08-31T20:00:00.000Z"]);
    expect(p.label).toBe("August 2026");
    const y = resolvePeriod({ type: "YEAR" }, new Date("2026-12-31T22:00:00Z")); // 02:00 Baku 1 Jan 2027
    expect(y.from.toISOString()).toBe("2026-12-31T20:00:00.000Z");
    expect(y.label).toBe("2027");
  });
  it("just before Baku midnight stays in the old month", () => {
    const p = resolvePeriod({ type: "MONTH" }, new Date("2026-07-31T19:59:59Z"));
    expect(p.label).toBe("July 2026");
  });
  it("leap-year February", () => {
    expect(resolvePeriod({ type: "MONTH" }, new Date("2028-02-10T08:00:00Z")).to.toISOString()).toBe("2028-02-29T20:00:00.000Z");
    expect(resolvePeriod({ type: "MONTH" }, new Date("2027-02-10T08:00:00Z")).to.toISOString()).toBe("2027-02-28T20:00:00.000Z");
  });
});

describe("CUSTOM", () => {
  it("treats `to` as inclusive and returns a half-open end", () => {
    const p = resolvePeriod({ type: "CUSTOM", from: "2026-06-01", to: "2026-06-10" }, now);
    expect(iso(p)).toEqual(["2026-05-31T20:00:00.000Z", "2026-06-10T20:00:00.000Z"]);
    expect(inclusiveEndDate(p.to)).toBe("2026-06-10");
  });
  it("single day", () => {
    const p = resolvePeriod({ type: "CUSTOM", from: "2026-06-10", to: "2026-06-10" }, now);
    expect(p.to.getTime() - p.from.getTime()).toBe(86400000);
  });
  it("rejects an inverted range, bad and missing dates", () => {
    expect(() => resolvePeriod({ type: "CUSTOM", from: "2026-06-10", to: "2026-06-01" }, now)).toThrow(RangeError);
    expect(() => resolvePeriod({ type: "CUSTOM", from: "2026-02-31", to: "2026-03-01" }, now)).toThrow(RangeError);
    expect(() => resolvePeriod({ type: "CUSTOM" }, now)).toThrow(RangeError);
  });
});

describe("legacy aliases", () => {
  it.each([
    ["WEEKLY", "WEEK"],
    ["BIWEEKLY", "WEEK"],
    ["MONTHLY", "MONTH"],
    ["YEARLY", "YEAR"],
  ] as const)("%s resolves like %s", (legacy, next) => {
    expect(resolvePeriod({ type: legacy }, now)).toEqual(resolvePeriod({ type: next }, now));
  });
  it("unknown value is rejected", () => {
    expect(() => resolvePeriod({ type: "BOGUS" as never }, now)).toThrow(RangeError);
  });
});

describe("periodFromParams", () => {
  const at = (qs: string, when = now) => periodFromParams(new URLSearchParams(qs), when);
  const days = (p: { from: Date; to: Date }) => [bakuToday(p.from), inclusiveEndDate(p.to)];

  it("reads ?period=, defaults to this month, and takes a bare from/to as CUSTOM", () => {
    expect(at("period=TODAY")).toEqual(resolvePeriod({ type: "TODAY" }, now));
    expect(at("")).toEqual(resolvePeriod({ type: "MONTH" }, now));
    expect(days(at("from=2026-07-01&to=2026-07-03"))).toEqual(["2026-07-01", "2026-07-03"]);
    expect(days(at("preset=30D&from=2026-07-01&to=2026-07-03"))).toEqual(["2026-07-01", "2026-07-03"]);
  });
  it("keeps the old ?preset= values, now as Baku days ending today", () => {
    // 21:00Z on the 14th is already the 15th in Baku, the case the old UTC resolver got wrong.
    const late = new Date("2026-07-14T21:00:00Z");
    expect(days(at("preset=DAILY", late))).toEqual(["2026-07-15", "2026-07-15"]);
    expect(days(at("preset=7D", late))).toEqual(["2026-07-09", "2026-07-15"]);
    expect(days(at("preset=30D", late))).toEqual(["2026-06-16", "2026-07-15"]);
    expect(days(at("preset=90D", late))).toEqual(["2026-04-17", "2026-07-15"]);
    expect(days(at("preset=1Y", late))).toEqual(["2025-07-16", "2026-07-15"]);
  });
  it("rejects anything else", () => {
    for (const qs of ["preset=5D", "preset=toString", "period=nope", "from=2026-07-03&to=2026-07-01", "from=2026-07-01"]) {
      expect(() => at(qs)).toThrow(RangeError);
    }
  });
});

describe("inclusiveEnd", () => {
  // THE SEAM BETWEEN TWO CONVENTIONS. resolvePeriod's `to` is EXCLUSIVE; a SettlementPeriod's is
  // INCLUSIVE and becomes a calendar DATE via settlements.ts isoDate. Handing the raw `to` over
  // named the day AFTER the period, so July's Collected swallowed 1 August's card payments.
  it("steps a half-open end back by 1ms, so the Baku day it names is the period's last", () => {
    const july = resolvePeriod({ type: "MONTH" }, new Date("2026-07-15T08:00:00Z"));
    expect(july.to.toISOString()).toBe("2026-07-31T20:00:00.000Z"); // exclusive: 1 Aug, Baku
    const settlement = inclusiveEnd(july);
    expect(settlement.from).toBe(july.from); // `from` is untouched — both conventions share it
    expect(settlement.to.toISOString()).toBe("2026-07-31T19:59:59.999Z");
    // Which is what the partner API is asked for, and it must be 31 July and not 1 August.
    expect(inclusiveEndDate(july.to)).toBe("2026-07-31");
  });
  it("never mutates the range it is given", () => {
    const r = { from: new Date("2026-01-01T00:00:00Z"), to: new Date("2026-02-01T00:00:00Z") };
    inclusiveEnd(r);
    expect(r.to.toISOString()).toBe("2026-02-01T00:00:00.000Z");
  });
});

describe("resolveWonWindow", () => {
  it("round-trips the dashboard tile's own period", () => {
    const july = resolvePeriod({ type: "MONTH" }, new Date("2026-07-15T08:00:00Z"));
    // The two params DashboardLinks.won carries: inclusive Baku calendar days.
    expect(resolveWonWindow("2026-07-01", inclusiveEndDate(july.to))).toEqual({ from: july.from, to: july.to });
  });
  it("is undefined — no filter — when a param is missing, malformed or inverted", () => {
    expect(resolveWonWindow(undefined, "2026-07-31")).toBeUndefined();
    expect(resolveWonWindow("2026-07-01", undefined)).toBeUndefined();
    expect(resolveWonWindow("", "")).toBeUndefined();
    expect(resolveWonWindow("2026-02-31", "2026-03-01")).toBeUndefined(); // impossible date
    expect(resolveWonWindow("nonsense", "2026-07-31")).toBeUndefined();
    expect(resolveWonWindow("2026-07-31", "2026-07-01")).toBeUndefined(); // from after to
  });
});
