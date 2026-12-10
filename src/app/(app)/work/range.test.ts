import { describe, it, expect } from "vitest";
import { bakuToInstant } from "@/lib/baku-time";
import { effectiveDate, filterMeetings, filterOpenWork, inRange, parseCustomDates, parseRange, rangeBounds, rangeHref } from "./range";

// Wed 2026-12-09 12:00 Baku (UTC+4). Week = Mon 7 Dec .. Sun 13 Dec; month = December.
const NOW = "2026-12-09T08:00:00.000Z";
const baku = (d: string, t = "00:00") => new Date(bakuToInstant(d, t));
const row = (d: string, t: string) => ({ startAt: baku(d, t) });

describe("parseRange", () => {
  it("accepts the presets and falls back to all", () => {
    for (const r of ["all", "today", "week", "month", "year"]) expect(parseRange({ range: r })).toBe(r);
    expect(parseRange({})).toBe("all");
    expect(parseRange({ range: "decade" })).toBe("all");
    expect(parseRange({ range: ["today", "week"] })).toBe("all");
    expect(rangeHref("all")).toBe("/work");
    expect(rangeHref("week")).toBe("/work?range=week");
  });

  it("custom needs a valid pair of dates, otherwise everything is shown", () => {
    const ok = { range: "custom", from: "2026-12-01", to: "2026-12-05" };
    expect(parseRange(ok)).toBe("custom");
    expect(parseCustomDates(ok)).toEqual({ from: "2026-12-01", to: "2026-12-05" });
    for (const bad of [
      { range: "custom" },
      { range: "custom", from: "2026-12-01" },
      { range: "custom", from: "2026-12-05", to: "2026-12-01" },
      { range: "custom", from: "2026-02-31", to: "2026-03-01" },
    ]) {
      expect(parseRange(bad)).toBe("all");
      expect(parseCustomDates(bad)).toBeUndefined();
    }
    // Leftover dates mean nothing under a preset.
    expect(parseCustomDates({ ...ok, range: "week" })).toBeUndefined();
  });

  it("the custom href carries its dates and keeps the audience", () => {
    const dates = { from: "2026-12-01", to: "2026-12-05" };
    expect(rangeHref("custom", "team", dates)).toBe("/work?range=custom&from=2026-12-01&to=2026-12-05&who=team");
    expect(rangeHref("year", "me", dates)).toBe("/work?range=year");
  });
});

describe("rangeBounds (Baku, half-open)", () => {
  it("all has no bounds", () => expect(rangeBounds("all", NOW)).toBeNull());

  it("today is the Baku day, including 23:00 and excluding 00:00 tomorrow", () => {
    expect(inRange(row("2026-12-09", "00:00"), "today", NOW)).toBe(true);
    expect(inRange(row("2026-12-09", "23:00"), "today", NOW)).toBe(true);
    expect(inRange(row("2026-12-09", "23:59"), "today", NOW)).toBe(true);
    expect(inRange(row("2026-12-10", "00:00"), "today", NOW)).toBe(false);
    expect(inRange(row("2026-12-08", "23:59"), "today", NOW)).toBe(false);
  });

  it("uses the Baku day when UTC is still the previous day", () => {
    // 21:00Z on the 8th is 01:00 Baku on the 9th.
    const now = "2026-12-08T21:00:00.000Z";
    expect(inRange(row("2026-12-09", "01:00"), "today", now)).toBe(true);
    expect(inRange(row("2026-12-08", "23:00"), "today", now)).toBe(false);
  });

  it("week runs Monday through Sunday", () => {
    expect(inRange(row("2026-12-07", "00:00"), "week", NOW)).toBe(true);
    expect(inRange(row("2026-12-06", "23:59"), "week", NOW)).toBe(false);
    expect(inRange(row("2026-12-13", "23:59"), "week", NOW)).toBe(true);
    expect(inRange(row("2026-12-14", "00:00"), "week", NOW)).toBe(false);
  });

  it("week from a Sunday still starts on the previous Monday", () => {
    const sunday = "2026-12-13T08:00:00.000Z";
    expect(inRange(row("2026-12-07", "09:00"), "week", sunday)).toBe(true);
    expect(inRange(row("2026-12-14", "09:00"), "week", sunday)).toBe(false);
  });

  it("month is the Baku calendar month", () => {
    expect(inRange(row("2026-12-01", "00:00"), "month", NOW)).toBe(true);
    expect(inRange(row("2026-12-31", "23:59"), "month", NOW)).toBe(true);
    expect(inRange(row("2026-11-30", "23:59"), "month", NOW)).toBe(false);
    expect(inRange(row("2027-01-01", "00:00"), "month", NOW)).toBe(false);
  });

  it("year is the Baku calendar year", () => {
    expect(inRange(row("2026-01-01", "00:00"), "year", NOW)).toBe(true);
    expect(inRange(row("2026-12-31", "23:59"), "year", NOW)).toBe(true);
    expect(inRange(row("2025-12-31", "23:59"), "year", NOW)).toBe(false);
    expect(inRange(row("2027-01-01", "00:00"), "year", NOW)).toBe(false);
  });

  it("custom includes the whole of its last day and nothing after", () => {
    const dates = { from: "2026-12-01", to: "2026-12-05" };
    expect(inRange(row("2026-12-01", "00:00"), "custom", NOW, dates)).toBe(true);
    expect(inRange(row("2026-12-05", "23:59"), "custom", NOW, dates)).toBe(true);
    expect(inRange(row("2026-12-06", "00:00"), "custom", NOW, dates)).toBe(false);
    expect(inRange(row("2026-11-30", "23:59"), "custom", NOW, dates)).toBe(false);
  });

  it("an undated row is in range only for all", () => {
    expect(inRange({}, "all", NOW)).toBe(true);
    expect(inRange({}, "today", NOW)).toBe(false);
  });
});

describe("effectiveDate", () => {
  it("prefers startAt, then dueDate, then occurredAt", () => {
    const a = baku("2026-12-09", "10:00");
    const b = baku("2026-12-09", "11:00");
    expect(effectiveDate({ startAt: a, dueDate: b })).toEqual(a);
    expect(effectiveDate({ startAt: null, dueDate: b })).toEqual(b);
    expect(effectiveDate({ occurredAt: a })).toEqual(a);
    expect(effectiveDate({})).toBeNull();
  });
});

describe("filterOpenWork keeps overdue rows in every range", () => {
  const overdueTask = { id: "old", dueDate: baku("2026-11-20", "10:00") };
  const todayLater = { id: "today", dueDate: baku("2026-12-09", "18:00") };
  const nextWeek = { id: "next-week", dueDate: baku("2026-12-16", "10:00") };
  const nextMonth = { id: "next-month", dueDate: baku("2027-01-05", "10:00") };
  const rows = [overdueTask, todayLater, nextWeek, nextMonth];
  const ids = (r: { id: string }[]) => r.map((x) => x.id);

  it("a custom range in the future still contains the overdue row", () => {
    const dates = { from: "2027-01-01", to: "2027-01-31" };
    expect(ids(filterOpenWork(rows, "custom", NOW, dates))).toEqual(["old", "next-month"]);
  });

  it.each(["all", "today", "week", "month", "year"] as const)("range %s still contains the overdue row", (range) => {
    expect(ids(filterOpenWork(rows, range, NOW))).toContain("old");
  });

  it("narrows the rest", () => {
    expect(ids(filterOpenWork(rows, "today", NOW))).toEqual(["old", "today"]);
    expect(ids(filterOpenWork(rows, "week", NOW))).toEqual(["old", "today"]);
    expect(ids(filterOpenWork(rows, "month", NOW))).toEqual(["old", "today", "next-week"]);
    expect(ids(filterOpenWork(rows, "all", NOW))).toHaveLength(4);
    expect(ids(filterOpenWork(rows, "year", NOW))).toEqual(["old", "today", "next-week"]);
  });

  it("a timed row whose box ended is overdue, one still running is not", () => {
    const ended = { id: "ended", startAt: baku("2026-12-09", "10:00"), dueDate: baku("2026-12-09", "11:00") };
    const running = { id: "running", startAt: baku("2026-12-09", "11:00"), dueDate: baku("2026-12-09", "13:00") };
    expect(ids(filterOpenWork([ended, running], "today", NOW))).toEqual(["ended", "running"]);
    expect(ids(filterOpenWork([ended], "week", "2026-12-20T08:00:00.000Z"))).toEqual(["ended"]);
  });
});

describe("filterMeetings", () => {
  it("places logged meetings by when they happened", () => {
    const m = [
      { id: "a", occurredAt: baku("2026-12-09", "09:00") },
      { id: "b", occurredAt: baku("2026-12-02", "09:00") },
    ];
    expect(filterMeetings(m, "today", NOW).map((x) => x.id)).toEqual(["a"]);
    expect(filterMeetings(m, "week", NOW).map((x) => x.id)).toEqual(["a"]);
    expect(filterMeetings(m, "month", NOW)).toHaveLength(2);
    expect(filterMeetings(m, "all", NOW)).toHaveLength(2);
  });
});
