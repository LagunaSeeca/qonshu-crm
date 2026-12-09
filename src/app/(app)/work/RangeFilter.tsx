import Link from "next/link";
import { CalendarCheck } from "lucide-react";
import { cn } from "@/lib/utils";
import { RANGE_LABELS, RANGE_PHRASES, rangeHref, type Range, type Who } from "./range";

// LINKS, NOT CLIENT STATE, like WorkTabs: `?range=` is the source of truth and the server renders
// the filtered cards, so a reload or a shared URL restores the same view.
//
// ONE "Today" CONTROL, NOT TWO. "Today" is the standalone quick button (solid when active, with an
// icon); the segmented group beside it holds the wider windows (All / This week / This month).
// Wraps on a narrow screen instead of overflowing.
const FOCUS = "focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none";

export function RangeFilter({ range, who = "me" }: { range: Range; who?: Who }) {
  const segment = (r: Range) => (
    <Link
      key={r}
      href={rangeHref(r, who)}
      aria-current={range === r ? "true" : undefined}
      className={cn(
        "rounded-md px-3 py-1.5 text-sm font-medium transition-colors",
        FOCUS,
        range === r ? "bg-background text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground",
      )}
    >
      {RANGE_LABELS[r]}
    </Link>
  );
  return (
    <div role="group" aria-label="Time range" className="flex flex-wrap items-center gap-2">
      <Link
        href={rangeHref("today", who)}
        aria-current={range === "today" ? "true" : undefined}
        className={cn(
          "inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-sm font-medium transition-colors",
          FOCUS,
          range === "today"
            ? "border-foreground bg-foreground text-background"
            : "border-border bg-background text-foreground hover:bg-muted",
        )}
      >
        <CalendarCheck className="size-4" aria-hidden />
        Today
      </Link>
      <div className="inline-flex flex-wrap items-center gap-0.5 rounded-lg bg-muted p-0.5">
        {(["all", "week", "month"] as const).map(segment)}
      </div>
    </div>
  );
}

/** "Nothing this week" vs "nothing at all", with a one-click way back to All. */
export function RangeEmpty({
  range,
  total,
  noun,
  nothingAtAll,
  who = "me",
}: {
  range: Range;
  /** How many rows exist outside the range filter. */
  total: number;
  noun: string;
  nothingAtAll: string;
  who?: Who;
}) {
  if (range === "all" || total === 0) return <p className="text-sm">{nothingAtAll}</p>;
  return (
    <p className="text-sm">
      No {noun} {RANGE_PHRASES[range]}.{" "}
      <Link
        href={rangeHref("all", who)}
        className={cn("rounded text-sky-700 underline-offset-2 hover:underline dark:text-sky-400", FOCUS)}
      >
        Show all {total}
      </Link>
    </p>
  );
}

/** "3" when unfiltered, "3 of 12" when a range is narrowing the section. */
export function countLabel(shown: number, total: number, range: Range): string {
  return range === "all" ? String(shown) : `${shown} of ${total}`;
}

/**
 * My work / Team audience toggle, shown to admins only (the page decides who gets it). Links, not
 * state, like the range filter: it keeps `?range=` and the tab, and the server re-checks the role.
 */
export function WhoToggle({ who, range }: { who: Who; range: Range }) {
  const seg = (w: Who, label: string) => (
    <Link
      key={w}
      href={rangeHref(range, w)}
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
    <div role="group" aria-label="Whose work" className="inline-flex items-center gap-0.5 rounded-lg bg-muted p-0.5">
      {seg("me", "My work")}
      {seg("team", "Team")}
    </div>
  );
}
