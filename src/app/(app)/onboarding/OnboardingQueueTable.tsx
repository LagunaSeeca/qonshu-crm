"use client";
import Link from "next/link";
import { UserX } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHeader, TableRow } from "@/components/ui/table";
import { SortableHead, useTableSort } from "@/components/ui/sortable-head";
import { useT } from "@/lib/i18n/client";
import type { OnboardingQueueRow } from "@/lib/tenant/onboarding";

// Client half of the queue: the page is a server component (it passes a function prop), so the
// sortable table lives here and receives plain rows. Default order is the server's most-neglected-first.
export function OnboardingQueueTable({ rows }: { rows: OnboardingQueueRow[] }) {
  const t = useT();
  const { rows: sorted, sort } = useTableSort(rows, {
    name: (r) => r.accountName,
    team: (r) => r.teamName,
    manager: (r) => r.managerName,
    progress: (r) => (r.total === 0 ? 0 : r.done / r.total),
    next: (r) => (r.nextStepTitle ? t.dyn(r.nextStepTitle) : null),
    overdue: (r) => r.overdueCount,
  });
  return (
    <div className="rounded-lg border border-border overflow-x-auto">
      <Table>
        <TableHeader>
          <TableRow className="bg-muted/40 hover:bg-muted/40">
            <SortableHead sortKey="name" sort={sort}>{t("Building")}</SortableHead>
            <SortableHead sortKey="team" sort={sort}>{t("Team")}</SortableHead>
            <SortableHead sortKey="manager" sort={sort}>{t("Building manager")}</SortableHead>
            <SortableHead sortKey="progress" sort={sort} className="w-48">{t("Progress")}</SortableHead>
            <SortableHead sortKey="next" sort={sort}>{t("Next step")}</SortableHead>
            <SortableHead sortKey="overdue" sort={sort} align="right">{t("Overdue")}</SortableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {sorted.map((r) => {
            const pct = r.total === 0 ? 0 : Math.round((r.done / r.total) * 100);
            return (
              <TableRow key={r.accountId} className="hover:bg-muted/40 transition-colors duration-150">
                <TableCell className="font-medium">
                  <Link
                    href={`/accounts/${r.accountId}`}
                    className="text-sky-700 dark:text-sky-400 hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 rounded"
                  >
                    {r.accountName}
                  </Link>
                  {!r.hasOnboardingAssignee && (
                    <Badge
                      variant="outline"
                      className="ml-2 align-middle border-amber-500/50 text-amber-700 dark:text-amber-400"
                      title={t("No onboarding staff are assigned to this building")}
                    >
                      <UserX className="size-3" aria-hidden /> {t("No onboarding staff")}
                    </Badge>
                  )}
                </TableCell>
                <TableCell className="text-muted-foreground">{r.teamName}</TableCell>
                <TableCell className="text-muted-foreground">{r.managerName}</TableCell>
                <TableCell>
                  <div className="flex items-center gap-2">
                    <div
                      role="progressbar"
                      aria-label={t("{name} onboarding progress", { name: r.accountName })}
                      aria-valuemin={0}
                      aria-valuemax={r.total}
                      aria-valuenow={r.done}
                      className="h-1.5 flex-1 rounded-full bg-muted overflow-hidden"
                    >
                      <div className="h-full rounded-full bg-primary" style={{ width: `${pct}%` }} />
                    </div>
                    <span className="text-xs tabular-nums text-muted-foreground whitespace-nowrap">
                      {r.done}/{r.total}
                    </span>
                  </div>
                </TableCell>
                <TableCell className="max-w-64 truncate" title={r.nextStepTitle ? t.dyn(r.nextStepTitle) : undefined}>
                  {r.nextStepTitle ? t.dyn(r.nextStepTitle) : <span className="text-muted-foreground">—</span>}
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  {r.overdueCount > 0 ? (
                    <Badge variant="destructive">{t("{count} overdue", { count: t.num(r.overdueCount) })}</Badge>
                  ) : (
                    <span className="text-muted-foreground">0</span>
                  )}
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </div>
  );
}
