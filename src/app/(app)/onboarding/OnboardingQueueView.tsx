import Link from "next/link";
import { ClipboardCheck } from "lucide-react";
import { createTranslator, type MessageKey, type Translator } from "@/lib/i18n/core";
import { OnboardingQueueTable } from "./OnboardingQueueTable";
import { rich } from "@/lib/i18n/rich";
import type { OnboardingQueueRow } from "@/lib/tenant/onboarding";

export type QueueStatus = "all" | "mine" | "unstaffed" | "overdue";

export const QUEUE_STATUS_OPTIONS: { value: QueueStatus; label: MessageKey }[] = [
  { value: "all", label: "All" },
  { value: "mine", label: "Mine only" },
  { value: "unstaffed", label: "No onboarding staff" },
  { value: "overdue", label: "Has overdue" },
];

export function parseQueueStatus(v: string | undefined): QueueStatus {
  return v === "mine" || v === "unstaffed" || v === "overdue" ? v : "all";
}

// Filters in memory over the service rows, then orders most-neglected first: overdue count
// descending, then lowest completion ratio, then name so the order is stable.
export function filterAndSortQueue(
  rows: OnboardingQueueRow[],
  f: { q?: string; status?: QueueStatus; team?: string },
): OnboardingQueueRow[] {
  const q = f.q?.trim().toLowerCase();
  const ratio = (r: OnboardingQueueRow) => (r.total === 0 ? 1 : r.done / r.total);
  return rows
    .filter((r) => !q || r.accountName.toLowerCase().includes(q))
    .filter((r) => !f.team || r.teamName === f.team)
    .filter((r) => f.status !== "unstaffed" || !r.hasOnboardingAssignee)
    .filter((r) => f.status !== "overdue" || r.overdueCount > 0)
    .sort(
      (a, b) =>
        b.overdueCount - a.overdueCount ||
        ratio(a) - ratio(b) ||
        a.accountName.localeCompare(b.accountName),
    );
}

// Rendered on the SERVER (it takes a function prop), so the translator is passed in, not read from
// the client context.
export function OnboardingQueueView({
  t = createTranslator("en"),
  rows,
  filtered,
  teams,
  activeTeam,
  teamHref,
}: {
  t?: Translator;
  rows: OnboardingQueueRow[];
  filtered: boolean;
  teams?: string[];
  activeTeam?: string;
  teamHref?: (team: string | null) => string;
}) {
  const unstaffed = rows.filter((r) => !r.hasOnboardingAssignee).length;
  const overdue = rows.filter((r) => r.overdueCount > 0).length;

  return (
    <div className="space-y-4">
      {teams && teams.length > 1 && teamHref && (
        <nav aria-label={t("Filter by team")} className="flex flex-wrap items-center gap-2 text-sm">
          <span className="text-muted-foreground">{t("Team")}</span>
          {[null, ...teams].map((name) => {
            const active = (name ?? undefined) === activeTeam;
            return (
              <Link
                key={name ?? "__all__"}
                href={teamHref(name)}
                aria-current={active ? "true" : undefined}
                className={`rounded-full border px-3 py-0.5 text-xs transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                  active ? "bg-primary text-primary-foreground border-primary" : "border-border hover:bg-muted/40"
                }`}
              >
                {name ?? t("All teams")}
              </Link>
            );
          })}
        </nav>
      )}

      {rows.length === 0 ? (
        <div className="flex flex-col items-center justify-center py-16 text-center rounded-lg border border-dashed border-border">
          <ClipboardCheck className="size-8 mb-2 opacity-40 text-muted-foreground" />
          <p className="text-muted-foreground text-sm">
            {filtered ? t("No buildings match these filters") : t("No buildings are mid-onboarding")}
          </p>
          <p className="text-xs text-muted-foreground mt-1">
            {filtered ? t("Try clearing the search or filters") : t("Every building in your scope has finished its checklist")}
          </p>
        </div>
      ) : (
        <>
          <p className="text-sm text-muted-foreground" aria-live="polite">
            {rich(rows.length === 1 ? t("{count} building onboarding") : t("{count} buildings onboarding"), {
              count: <span className="font-medium text-foreground tabular-nums">{rows.length}</span>,
            })}
            {unstaffed > 0 && <> · {rich(t("{count} with no onboarding staff"), { count: <span className="tabular-nums">{unstaffed}</span> })}</>}
            {overdue > 0 && <> · {rich(t("{count} with overdue steps"), { count: <span className="tabular-nums">{overdue}</span> })}</>}
            . {t("Most neglected first.")}
          </p>
          <OnboardingQueueTable rows={rows} />
        </>
      )}
    </div>
  );
}
