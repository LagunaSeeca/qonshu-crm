import Link from "next/link";
import { cn } from "@/lib/utils";

export type WorkView = "upcoming" | "buildings";

// TABS AS LINKS, not client state: `?view=` is the source of truth and the server renders the
// right half, so a reload or a shared URL lands on the same tab. The overdue count sits on the
// Buildings label so urgency is visible from the Upcoming tab too.
export function WorkTabs({ view, overdue }: { view: WorkView; overdue: number }) {
  const tab = (active: boolean) =>
    cn(
      "inline-flex items-center gap-2 border-b-2 px-3 py-2 text-sm font-medium transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
      active ? "border-foreground text-foreground" : "border-transparent text-muted-foreground hover:text-foreground",
    );
  return (
    <nav aria-label="My Work views" className="flex gap-1 border-b border-border">
      <Link href="/work" aria-current={view === "upcoming" ? "page" : undefined} className={tab(view === "upcoming")}>
        Upcoming
      </Link>
      <Link
        href="/work?view=buildings"
        aria-current={view === "buildings" ? "page" : undefined}
        className={tab(view === "buildings")}
      >
        Buildings
        {overdue > 0 && (
          <span className="rounded-full border border-amber-300 bg-amber-50 px-2 py-0.5 text-xs text-amber-700 dark:border-amber-700 dark:bg-amber-950 dark:text-amber-400">
            {overdue} overdue
          </span>
        )}
      </Link>
    </nav>
  );
}
