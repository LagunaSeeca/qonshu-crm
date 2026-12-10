import { describe, it, expect } from "vitest";
import { penetrationPct } from "./penetration";

describe("penetrationPct", () => {
  it("is users / apartments to one decimal", () => {
    expect(penetrationPct(1, 3)).toBe(33.3);
    expect(penetrationPct(50, 200)).toBe(25);
  });
  it("is null when the denominator is null or zero", () => {
    expect(penetrationPct(5, null)).toBeNull();
    expect(penetrationPct(5, 0)).toBeNull();
    expect(penetrationPct(0, 0)).toBeNull();
  });
  it("is null when the numerator is unknown, but 0 when it is a known zero", () => {
    expect(penetrationPct(null, 10)).toBeNull();
    expect(penetrationPct(0, 10)).toBe(0);
  });
  it("is not capped: several residents can share one apartment", () => {
    expect(penetrationPct(150, 100)).toBe(150);
  });
});
