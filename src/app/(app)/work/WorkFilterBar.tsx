"use client";

import Link from "next/link";
import { buttonVariants } from "@/components/ui/button";
import { useT } from "@/lib/i18n/client";
import { cn } from "@/lib/utils";
import { WORK_STATUSES } from "@/lib/work-board-types";
import { CustomRange } from "./CustomRange";
import { STATUS_LABELS, toggleIn, workHref, type WorkFilters, type WorkView } from "./board";
import { DEFAULT_RANGE, PRESET_RANGES, RANGE_LABELS } from "./range";

// LINKS, NOT CLIENT STATE, like the tabs: the URL is the source of truth and the server renders the
// result, so a reload or a shared link restores the same view and a tab switch keeps every filter.
const FOCUS = "focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none";

function Chip({ href, active, children }: { href: string; active: boolean; children: React.ReactNode }) {
  return (
    <Link
      href={href}
      scroll={false}
      aria-current={active ? "true" : undefined}
      className={cn(buttonVariants({ size: "sm", variant: active ? "default" : "outline" }), "h-7")}
    >
      {children}
    </Link>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
      <span className="w-20 shrink-0 text-xs font-medium text-muted-foreground">{label}</span>
      {children}
    </div>
  );
}

export function WorkFilterBar({
  view,
  filters,
  people,
}: {
  view: WorkView;
  filters: WorkFilters;
  /** Present for admins only: a member has no one else to filter by. */
  people?: { id: string; name: string }[];
}) {
  const t = useT();
  const to = (patch: Partial<WorkFilters>) => workHref(view, { ...filters, late: false, ...patch });
  return (
    <div role="search" aria-label={t("Filters")} className="space-y-2 rounded-lg border border-border bg-card p-3">
      <Row label={t("Dates")}>
        <div role="group" aria-label={t("Time range")} className="flex flex-wrap items-center gap-1">
          {PRESET_RANGES.map((r) => (
            <Chip key={r} href={to({ range: r, custom: undefined })} active={filters.range === r}>
              {t(RANGE_LABELS[r])}
            </Chip>
          ))}
        </div>
        <CustomRange view={view} filters={filters} />
      </Row>

      <Row label={t("Status")}>
        <div role="group" aria-label={t("Filter by status")} className="flex flex-wrap items-center gap-1">
          <Chip href={to({ status: [] })} active={filters.status.length === 0}>{t("All")}</Chip>
          {WORK_STATUSES.map((s) => (
            <Chip key={s} href={to({ status: toggleIn(filters.status, s) })} active={filters.status.includes(s)}>
              {t(STATUS_LABELS[s])}
            </Chip>
          ))}
        </div>
      </Row>

      {people && people.length > 1 && (
        <Row label={t("People")}>
          <div role="group" aria-label={t("Filter by person")} className={cn("flex max-h-24 flex-wrap items-center gap-1 overflow-y-auto", FOCUS)}>
            <Chip href={to({ person: [] })} active={filters.person.length === 0}>{t("Everyone")}</Chip>
            {people.map((p) => (
              <Chip key={p.id} href={to({ person: toggleIn(filters.person, p.id) })} active={filters.person.includes(p.id)}>
                {p.name}
              </Chip>
            ))}
          </div>
        </Row>
      )}
    </div>
  );
}

/**
 * "3 overdue and 2 undated items are outside these dates", with one click to exactly those items.
 * The counts are already narrowed to the tab, the people and the status on screen.
 */
export function OutsideNote({
  view,
  filters,
  outside,
}: {
  view: WorkView;
  filters: WorkFilters;
  outside: { overdue: number; undated: number };
}) {
  const t = useT();
  if (filters.late) {
    return (
      <p className="flex flex-wrap items-center gap-x-2 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-800 dark:border-amber-700 dark:bg-amber-950 dark:text-amber-300">
        <span>{t("Showing overdue and undated work from all dates.")}</span>
        <Link
          href={workHref(view, { ...filters, late: false, range: DEFAULT_RANGE })}
          className={cn("rounded font-medium underline underline-offset-2", FOCUS)}
        >
          {t("Back to the dates")}
        </Link>
      </p>
    );
  }
  const { overdue, undated } = outside;
  const total = overdue + undated;
  if (total === 0) return null;
  const text =
    overdue > 0 && undated > 0
      ? t.n(total, "{overdue} overdue and {undated} undated item is outside these dates.", "{overdue} overdue and {undated} undated items are outside these dates.", { overdue, undated })
      : overdue > 0
        ? t.n(overdue, "{count} overdue item is outside these dates.", "{count} overdue items are outside these dates.")
        : t.n(undated, "{count} undated item is outside these dates.", "{count} undated items are outside these dates.");
  return (
    <p className="flex flex-wrap items-center gap-x-2 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-800 dark:border-amber-700 dark:bg-amber-950 dark:text-amber-300">
      <span>{text}</span>
      <Link href={workHref(view, { ...filters, late: true, range: "all", custom: undefined })} className={cn("rounded font-medium underline underline-offset-2", FOCUS)}>
        {t("Show them")}
      </Link>
    </p>
  );
}
