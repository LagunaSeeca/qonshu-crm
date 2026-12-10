import { describe, expect, it } from "vitest";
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
