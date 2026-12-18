"use client";
import { useState } from "react";
import { ArrowUp, ArrowDown, ChevronsUpDown } from "lucide-react";
import { TableHead } from "@/components/ui/table";
import { useT } from "@/lib/i18n/client";
import { sortRows, type SortDir, type SortValue } from "@/lib/table-sort";

export type SortState<K extends string> = {
  key: K | null;
  dir: SortDir;
  /** Cycle for a column: ascending, descending, original order. */
  toggle: (key: K) => void;
};

export type SortColumns<T, K extends string> = Record<K, (row: T) => SortValue>;

/** Just the state and the click cycle, for tables that sort several lists with one header (see applySort). */
export function useSortState<K extends string>(initial?: { key: K; dir: SortDir }): SortState<K> {
  const [state, setState] = useState<{ key: K | null; dir: SortDir }>(initial ?? { key: null, dir: "asc" });
  const toggle = (key: K) =>
    setState((s) =>
      s.key !== key ? { key, dir: "asc" } : s.dir === "asc" ? { key, dir: "desc" } : { key: null, dir: "asc" },
    );
  return { ...state, toggle };
}

/** A new array: sorted by the active column, or a copy in the original order when none is active. */
export function applySort<T, K extends string>(
  rows: readonly T[],
  columns: SortColumns<T, K>,
  sort: Pick<SortState<K>, "key" | "dir">,
  locale?: string,
): T[] {
  const getter = sort.key ? columns[sort.key] : undefined;
  return getter ? sortRows(rows, getter, sort.dir, locale) : [...rows];
}

export function useTableSort<T, K extends string>(
  rows: readonly T[],
  columns: SortColumns<T, K>,
  initial?: { key: K; dir: SortDir },
): { rows: T[]; sort: SortState<K> } {
  const t = useT();
  const sort = useSortState<K>(initial);
  return { rows: applySort(rows, columns, sort, t.locale), sort };
}

export function SortableHead<K extends string>({
  sortKey, sort, align = "left", className, children,
}: {
  sortKey: K;
  sort: SortState<K>;
  align?: "left" | "right";
  className?: string;
  children: React.ReactNode;
}) {
  const active = sort.key === sortKey;
  const Icon = !active ? ChevronsUpDown : sort.dir === "asc" ? ArrowUp : ArrowDown;
  return (
    <TableHead
      className={[align === "right" ? "text-right" : "", className ?? ""].join(" ").trim() || undefined}
      aria-sort={active ? (sort.dir === "asc" ? "ascending" : "descending") : "none"}
    >
      <button
        type="button"
        onClick={() => sort.toggle(sortKey)}
        className={`inline-flex items-center gap-1 font-semibold rounded focus:outline-none focus-visible:ring-2 focus-visible:ring-ring ${align === "right" ? "flex-row-reverse" : ""} ${active ? "text-foreground" : "text-muted-foreground hover:text-foreground"}`}
      >
        {children}
        <Icon className={`size-3.5 ${active ? "" : "opacity-50"}`} aria-hidden />
      </button>
    </TableHead>
  );
}
