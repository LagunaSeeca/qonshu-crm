import { describe, expect, it } from "vitest";
import { fmtBaku } from "@/lib/baku-time";
import { formatMoney } from "@/lib/money";
import { areas, az } from "./az";
import { createTranslator, dayName, localizeNumber, monthName, parseLocale } from "./core";

const placeholders = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();

describe("the Azerbaijani dictionary", () => {
  it("never translates one key two different ways across areas", () => {
    const seen = new Map<string, string>();
    const conflicts: string[] = [];
    for (const [area, messages] of Object.entries(areas)) {
      for (const [key, value] of Object.entries(messages)) {
        if (seen.has(key) && seen.get(key) !== value) conflicts.push(`${area}: ${key}`);
        seen.set(key, value);
      }
    }
    expect(conflicts).toEqual([]);
  });

  it("keeps every placeholder, so no value silently disappears from a sentence", () => {
    const broken = Object.entries(az).filter(
      ([en, value]) => String(placeholders(en)) !== String(placeholders(value)) || !value.trim(),
    );
    expect(broken).toEqual([]);
  });
});

describe("translator", () => {
  it("returns the key in English and the entry in Azerbaijani", () => {
    expect(createTranslator("en")("Sign in")).toBe("Sign in");
    expect(createTranslator("az")("Sign in")).toBe("Daxil ol");
  });

  it("passes user-typed data through untouched, including names that exist on Object", () => {
    const t = createTranslator("az");
    expect(t.dyn("Nərimanov Residence")).toBe("Nərimanov Residence");
    expect(t.dyn("constructor")).toBe("constructor");
  });

  it("groups numbers for the locale", () => {
    expect(localizeNumber("₼1,234.50", "az")).toBe("₼1\u00a0234,50");
    expect(createTranslator("en").num(1234)).toBe("1,234");
  });

  it("falls back to English for an unknown cookie", () => {
    expect(parseLocale("az")).toBe("az");
    expect(parseLocale("ru")).toBe("en");
    expect(parseLocale(undefined)).toBe("en");
  });

  it("names months and days without relying on browser locale data", () => {
    expect(monthName(11, "az")).toBe("dekabr");
    expect(monthName(11, "en", "short")).toBe("Dec");
    expect(dayName(1, "az")).toBe("bazar ertəsi");
  });
});

describe("locale-aware formatters", () => {
  it("formats dates in Baku time with Azerbaijani months", () => {
    // 20:30Z on 31 Dec is already 1 January in Baku, so the month must come from Baku too.
    expect(fmtBaku("2026-12-31T20:30:00Z", "dateTime", "az")).toBe("01 yan 2027, 00:30");
    expect(fmtBaku("2026-09-10T06:00:00Z", "date", "az")).toBe("10 sen 2026");
    expect(fmtBaku("2026-12-10T06:00:00Z", "date")).toBe("10 Dec 2026");
  });

  it("puts the manat sign after the amount in Azerbaijani only", () => {
    expect(formatMoney(1234.5, { decimals: 2, locale: "az" })).toBe("1\u00a0234,50\u00a0₼");
    expect(formatMoney(-5, { locale: "az" })).toBe("-5\u00a0₼");
    expect(formatMoney(1234)).toBe("₼1,234");
  });
});
