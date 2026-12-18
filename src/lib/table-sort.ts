// PURE column sort for table views (no DB, safe in client components).

export type SortDir = "asc" | "desc";
export type SortValue = string | number | boolean | Date | null | undefined;

function isBlank(v: SortValue): boolean {
  if (v === null || v === undefined) return true;
  if (typeof v === "number") return Number.isNaN(v);
  if (typeof v === "string") return v.trim() === "";
  if (v instanceof Date) return Number.isNaN(v.getTime());
  return false;
}

// Returns a NEW array (never mutates), stable on ties. Blank values ("no figure", "loading") sort
// LAST in both directions: an empty cell is "unknown", not "smallest".
export function sortRows<T>(
  rows: readonly T[],
  getValue: (row: T) => SortValue,
  dir: SortDir,
  locale?: string,
): T[] {
  const collator = new Intl.Collator(locale, { sensitivity: "base", numeric: true });
  const sign = dir === "asc" ? 1 : -1;
  const keyed = rows.map((row, i) => ({ row, i, v: getValue(row) }));
  keyed.sort((a, b) => {
    const ab = isBlank(a.v);
    const bb = isBlank(b.v);
    if (ab || bb) return ab && bb ? a.i - b.i : ab ? 1 : -1;
    const x = a.v as Exclude<SortValue, null | undefined>;
    const y = b.v as Exclude<SortValue, null | undefined>;
    let c: number;
    if (typeof x === "number" && typeof y === "number") c = x - y;
    else if (x instanceof Date && y instanceof Date) c = x.getTime() - y.getTime();
    else if (typeof x === "boolean" && typeof y === "boolean") c = Number(x) - Number(y);
    else c = collator.compare(String(x), String(y));
    return c !== 0 ? sign * c : a.i - b.i;
  });
  return keyed.map((k) => k.row);
}
