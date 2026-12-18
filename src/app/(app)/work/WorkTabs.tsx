"use client";

import Link from "next/link";
import { useT } from "@/lib/i18n/client";
import { cn } from "@/lib/utils";
import { workHref, type WorkFilters, type WorkView } from "./board";

// TABS AS LINKS, not client state: `?view=` is the source of truth and the server renders the
// right half, so a reload or a shared URL lands on the same tab. The filters ride along on the
// three work views; the building register has its own filters and starts clean.
export function WorkTabs({
  view,
  filters,
  overdueBuildings,
}: {
  view: WorkView;
  filters: WorkFilters;
  overdueBuildings: number;
}) {
  const t = useT();
  const tab = (active: boolean) =>
    cn(
      "inline-flex items-center gap-2 border-b-2 px-3 py-2 text-sm font-medium transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
      active ? "border-foreground text-foreground" : "border-transparent text-muted-foreground hover:text-foreground",
    );
  const link = (v: WorkView, label: string) => (
    <Link
      key={v}
      href={v === "buildings" ? "/work?view=buildings" : workHref(v, filters)}
      aria-current={view === v ? "page" : undefined}
      className={tab(view === v)}
    >
      {label}
      {v === "buildings" && overdueBuildings > 0 && (
        <span className="rounded-full border border-amber-300 bg-amber-50 px-2 py-0.5 text-xs text-amber-700 dark:border-amber-700 dark:bg-amber-950 dark:text-amber-400">
          {t("{count} overdue", { count: t.num(overdueBuildings) })}
        </span>
      )}
    </Link>
  );
  return (
    <nav aria-label={t("My Work views")} className="flex gap-1 overflow-x-auto border-b border-border">
      {link("board", t("Board"))}
      {link("plans", t("Plans"))}
      {link("tasks", t("Tasks"))}
      {link("buildings", t("Buildings"))}
    </nav>
  );
}
