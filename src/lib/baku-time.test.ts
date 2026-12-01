import { describe, it, expect } from "vitest";
import {
  BAKU_UTC_OFFSET_HOURS,
  bakuToInstant,
  bakuToday,
  fmtBaku,
  isOverdue,
} from "./baku-time";
import { BAKU_UTC_OFFSET_HOURS as PRESET_OFFSET } from "./period-presets";

describe("baku-time", () => {
  it("shares one offset with period-presets", () => {
    expect(BAKU_UTC_OFFSET_HOURS).toBe(4);
    expect(BAKU_UTC_OFFSET_HOURS).toBe(PRESET_OFFSET);
  });

  describe("bakuToInstant", () => {
    it("reads the date+time as Baku wall clock, not UTC", () => {
      // The whole bug in one assertion: a 14:30 Baku meeting is 10:30Z, not 14:30Z.
      expect(bakuToInstant("2026-12-01", "14:30")).toBe("2026-12-01T10:30:00.000Z");
    });

    it("maps Baku midnight to 20:00Z the PREVIOUS day", () => {
      expect(bakuToInstant("2026-12-01", "00:00")).toBe("2026-11-30T20:00:00.000Z");
      expect(bakuToInstant("2026-12-01")).toBe("2026-11-30T20:00:00.000Z");
    });

    it("maps late Baku evening inside the same UTC day", () => {
      expect(bakuToInstant("2026-12-01", "23:45")).toBe("2026-12-01T19:45:00.000Z");
    });

    it("accepts an HH:MM:SS time and ignores the seconds", () => {
      // Some `<input type=time>` renderings — and any `step` finer than a minute — emit seconds.
      expect(bakuToInstant("2026-12-01", "14:30:00")).toBe("2026-12-01T10:30:00.000Z");
      expect(bakuToInstant("2026-12-01", "14:30:59")).toBe("2026-12-01T10:30:00.000Z");
      // Still a real time, seconds or not.
      expect(() => bakuToInstant("2026-12-01", "25:00:00")).toThrow(RangeError);
      expect(() => bakuToInstant("2026-12-01", "14:30:0")).toThrow(RangeError);
    });

    it("rejects impossible dates and times instead of rolling them over", () => {
      expect(() => bakuToInstant("2026-02-31")).toThrow(RangeError);
      expect(() => bakuToInstant("2026-12-1")).toThrow(RangeError);
      expect(() => bakuToInstant("")).toThrow(RangeError);
      expect(() => bakuToInstant("2026-12-01", "25:00")).toThrow(RangeError);
      expect(() => bakuToInstant("2026-12-01", "9:00")).toThrow(RangeError);
    });
  });

  describe("fmtBaku", () => {
    it("renders a 00:30 Baku instant on the correct BAKU day", () => {
      // 2026-11-30T20:30:00Z is 00:30 on 1 Dec in Baku. A UTC formatter would say 30 Nov.
      const i = "2026-11-30T20:30:00.000Z";
      expect(fmtBaku(i, "date")).toBe("01 Dec 2026");
      expect(fmtBaku(i, "time")).toBe("00:30");
      expect(fmtBaku(i, "dateTime")).toBe("01 Dec 2026, 00:30");
    });

    it("renders a 23:45 Baku instant on the correct Baku day", () => {
      const i = "2026-12-01T19:45:00.000Z";
      expect(fmtBaku(i, "date")).toBe("01 Dec 2026");
      expect(fmtBaku(i, "time")).toBe("23:45");
    });

    it("accepts a Date as well as a string, and round-trips bakuToInstant", () => {
      expect(fmtBaku(new Date("2026-12-01T10:30:00.000Z"), "time")).toBe("14:30");
      expect(fmtBaku(bakuToInstant("2026-12-01", "09:05"), "dateTime")).toBe("01 Dec 2026, 09:05");
    });

    it("renders an em-dash rather than 'Invalid Date'", () => {
      expect(fmtBaku("not a date", "date")).toBe("—");
    });
  });

  describe("isOverdue", () => {
    const now = new Date("2026-12-01T10:00:00.000Z");

    it("is exclusive of the boundary", () => {
      expect(isOverdue(new Date("2026-12-01T10:00:00.000Z"), now)).toBe(false);
      expect(isOverdue(new Date("2026-12-01T09:59:59.999Z"), now)).toBe(true);
      expect(isOverdue(new Date("2026-12-01T10:00:00.001Z"), now)).toBe(false);
    });

    it("is never true for an undated item", () => {
      expect(isOverdue(null, now)).toBe(false);
    });

    it("accepts strings", () => {
      expect(isOverdue("2026-11-30T23:00:00.000Z", now)).toBe(true);
      expect(isOverdue("2026-12-02T00:00:00.000Z", now)).toBe(false);
    });
  });

  describe("bakuToday", () => {
    it("is already tomorrow after 20:00Z", () => {
      expect(bakuToday(new Date("2026-11-30T20:00:00.000Z"))).toBe("2026-12-01");
      expect(bakuToday(new Date("2026-11-30T19:59:59.999Z"))).toBe("2026-11-30");
    });

    it("zero-pads", () => {
      expect(bakuToday(new Date("2026-01-05T06:00:00.000Z"))).toBe("2026-01-05");
    });

    it("feeds bakuToInstant", () => {
      const now = new Date("2026-12-01T06:00:00.000Z");
      expect(bakuToInstant(bakuToday(now), "00:00")).toBe("2026-11-30T20:00:00.000Z");
    });
  });
});
