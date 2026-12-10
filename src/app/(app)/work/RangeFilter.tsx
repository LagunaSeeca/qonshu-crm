"use client";

import Link from "next/link";
import { buttonVariants } from "@/components/ui/button";
import { useT } from "@/lib/i18n/client";
import { cn } from "@/lib/utils";
import { CustomRange } from "./CustomRange";
import { PRESET_RANGES, RANGE_EMPTY, RANGE_LABELS, rangeHref, type CustomDates, type Range, type RangeSection, type Who } from "./range";

// LINKS, NOT CLIENT STATE, like WorkTabs: `?range=` is the source of truth and the server renders
// the filtered cards, so a reload or a shared URL restores the same view.
//
// Looks and reads like PeriodControl (same labels, same buttons, same From/To pair) with "All" in
// front: this page's default is everything upcoming, which is not a reporting period.
const FOCUS = "focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none";

export function RangeFilter({ range, who = "me", custom }: { range: Range; who?: Who; custom?: CustomDates }) {
  const t = useT();
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
      <div role="group" aria-label={t("Time range")} className="flex flex-wrap items-center gap-1">
        {PRESET_RANGES.map((r) => (
          <Link
            key={r}
            href={rangeHref(r, who)}
            aria-current={range === r ? "true" : undefined}
            className={buttonVariants({ size: "sm", variant: range === r ? "default" : "outline" })}
          >
            {t(RANGE_LABELS[r])}
          </Link>
        ))}
      </div>
      <CustomRange range={range} who={who} custom={custom} />
    </div>
  );
}

/** "Nothing this week" vs "nothing at all", with a one-click way back to All. */
export function RangeEmpty({
  range,
  total,
  section,
  nothingAtAll,
  who = "me",
}: {
  range: Range;
  /** How many rows exist outside the range filter. */
  total: number;
  section: RangeSection;
  /** Already translated. */
  nothingAtAll: string;
  who?: Who;
}) {
  const t = useT();
  if (range === "all" || total === 0) return <p className="text-sm">{nothingAtAll}</p>;
  return (
    <p className="text-sm">
      {t(RANGE_EMPTY[section][range])}{" "}
      <Link
        href={rangeHref("all", who)}
        className={cn("rounded text-sky-700 underline-offset-2 hover:underline dark:text-sky-400", FOCUS)}
      >
        {t("Show all {count}", { count: t.num(total) })}
      </Link>
    </p>
  );
}

/**
 * My work / Team audience toggle, shown to admins only (the page decides who gets it). Links, not
 * state, like the range filter: it keeps `?range=` and the tab, and the server re-checks the role.
 */
export function WhoToggle({ who, range, custom }: { who: Who; range: Range; custom?: CustomDates }) {
  const t = useT();
  const seg = (w: Who, label: string) => (
    <Link
      key={w}
      href={rangeHref(range, w, custom)}
      aria-current={who === w ? "true" : undefined}
      className={cn(
        "rounded-md px-3 py-1.5 text-sm font-medium transition-colors",
        FOCUS,
        who === w ? "bg-background text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground",
      )}
    >
      {label}
    </Link>
  );
  return (
    <div role="group" aria-label={t("Whose work")} className="inline-flex items-center gap-0.5 rounded-lg bg-muted p-0.5">
      {seg("me", t("My work"))}
      {seg("team", t("Team"))}
    </div>
  );
}
