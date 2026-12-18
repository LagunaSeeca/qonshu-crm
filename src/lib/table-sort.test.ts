import { describe, it, expect } from "vitest";
import { sortRows } from "./table-sort";

describe("sortRows", () => {
  it("sorts numbers and keeps blanks last in both directions", () => {
    const rows = [{ v: 3 }, { v: null }, { v: 1 }, { v: NaN }, { v: undefined }, { v: 2 }];
    expect(sortRows(rows, (r) => r.v, "asc").map((r) => r.v).slice(0, 3)).toEqual([1, 2, 3]);
    const desc = sortRows(rows, (r) => r.v, "desc").map((r) => r.v);
    expect(desc.slice(0, 3)).toEqual([3, 2, 1]);
    expect(desc.slice(3).every((v) => v == null || Number.isNaN(v))).toBe(true);
  });
  it("treats empty strings as blank", () => {
    const rows = [{ v: "" }, { v: "b" }, { v: "a" }];
    expect(sortRows(rows, (r) => r.v, "desc").map((r) => r.v)).toEqual(["b", "a", ""]);
  });
  it("sorts numeric strings naturally and ignores case", () => {
    const rows = [{ v: "10" }, { v: "2" }, { v: "b" }, { v: "A" }];
    expect(sortRows(rows, (r) => r.v, "asc").map((r) => r.v)).toEqual(["2", "10", "A", "b"]);
  });
  it("sorts Azerbaijani names with the locale collator", () => {
    const rows = [{ v: "Şəki" }, { v: "Sumqayıt" }, { v: "Çay" }, { v: "Cavid" }];
    expect(sortRows(rows, (r) => r.v, "asc", "az").map((r) => r.v)).toEqual(["Cavid", "Çay", "Sumqayıt", "Şəki"]);
  });
  it("sorts dates and booleans", () => {
    const d = [{ v: new Date("2026-03-01") }, { v: new Date("2026-01-01") }];
    expect(sortRows(d, (r) => r.v, "asc")[0].v.getMonth()).toBe(0);
    const b = [{ v: true }, { v: false }];
    expect(sortRows(b, (r) => r.v, "asc").map((r) => r.v)).toEqual([false, true]);
  });
  it("is stable and does not mutate", () => {
    const rows = [{ k: 1, id: "a" }, { k: 1, id: "b" }, { k: 0, id: "c" }];
    const copy = [...rows];
    const out = sortRows(rows, (r) => r.k, "desc");
    expect(out.map((r) => r.id)).toEqual(["a", "b", "c"]);
    expect(rows).toEqual(copy);
    expect(out).not.toBe(rows);
  });
});
