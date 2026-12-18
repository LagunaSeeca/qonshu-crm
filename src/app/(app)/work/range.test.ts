import { describe, it, expect } from "vitest";
import { bakuToInstant } from "@/lib/baku-time";
import { parseCustomDates, parseRange, rangeBounds, rangeWindow } from "./range";

// Wed 2026-12-09 12:00 Baku (UTC+4). Week = Mon 7 Dec .. Sun 13 Dec; month = December.
const NOW = "2026-12-09T08:00:00.000Z";
const baku = (d: string, t = "00:00") => new Date(bakuToInstant(d, t));

describe("parseRange", () => {
  it("accepts the presets and defaults to this week", () => {
    for (const r of ["all", "today", "week", "next_week", "month"]) expect(parseRange({ range: r })).toBe(r);
    expect(parseRange({})).toBe("week");
    expect(parseRange({ range: "decade" })).toBe("week");
    expect(parseRange({ range: ["today", "month"] })).toBe("week");
  });

  it("custom needs a valid pair of dates, otherwise the default", () => {
    const ok = { range: "custom", from: "2026-12-01", to: "2026-12-05" };
    expect(parseRange(ok)).toBe("custom");
    expect(parseCustomDates(ok)).toEqual({ from: "2026-12-01", to: "2026-12-05" });
    for (const bad of [
      { range: "custom" },
      { range: "custom", from: "2026-12-01" },
      { range: "custom", from: "2026-12-05", to: "2026-12-01" },
      { range: "custom", from: "2026-02-31", to: "2026-03-01" },
    ]) {
      expect(parseRange(bad)).toBe("week");
      expect(parseCustomDates(bad)).toBeUndefined();
    }
    expect(parseCustomDates({ ...ok, range: "week" })).toBeUndefined();
  });
});

describe("rangeBounds: half-open Baku windows", () => {
  it("today is [00:00, next 00:00)", () => {
    expect(rangeBounds("today", NOW)).toEqual({ start: baku("2026-12-09"), end: baku("2026-12-10") });
  });

  it("this week runs Monday to the next Monday; next week is the one after", () => {
    expect(rangeBounds("week", NOW)).toEqual({ start: baku("2026-12-07"), end: baku("2026-12-14") });
    expect(rangeBounds("next_week", NOW)).toEqual({ start: baku("2026-12-14"), end: baku("2026-12-21") });
  });

  it("a Sunday evening in Baku still belongs to the week that is ending", () => {
    // Sun 13 Dec 23:30 Baku = 19:30Z.
    expect(rangeBounds("week", "2026-12-13T19:30:00.000Z")).toEqual({ start: baku("2026-12-07"), end: baku("2026-12-14") });
  });

  it("the month is the calendar month", () => {
    expect(rangeBounds("month", NOW)).toEqual({ start: baku("2026-12-01"), end: baku("2027-01-01") });
  });

  it("custom includes its last day; all has no bounds", () => {
    expect(rangeBounds("custom", NOW, { from: "2026-12-01", to: "2026-12-05" })).toEqual({
      start: baku("2026-12-01"),
      end: baku("2026-12-06"),
    });
    expect(rangeBounds("all", NOW)).toBeNull();
  });
});

describe("rangeWindow", () => {
  it("is the shape the board read takes", () => {
    expect(rangeWindow("today", NOW)).toEqual({ from: baku("2026-12-09"), to: baku("2026-12-10") });
    expect(rangeWindow("all", NOW)).toBeNull();
  });
});
