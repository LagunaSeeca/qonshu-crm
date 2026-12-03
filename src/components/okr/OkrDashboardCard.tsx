import Link from "next/link";
import { Target } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import type { SessionUser } from "@/lib/auth/guards";
import { can } from "@/lib/auth/guards";
import { loadCurrentBoard, objectiveStatus } from "./load-board";
import { StatusPill, fmtScore } from "./okr-ui";

// Compact: no per-key-result detail. Gate and failure isolation as in OkrBoardSection.
export async function OkrDashboardCard({ user }: { user: SessionUser }) {
  if (!can(user, "view_okrs")) return null;
  const board = await loadCurrentBoard(user);

  const title = (
    <CardTitle className="flex items-center gap-2 text-base font-semibold">
      <Target className="size-4 text-muted-foreground" aria-hidden="true" />
      OKRs
    </CardTitle>
  );

  if (!board) {
    return (
      <Card>
        <CardHeader>{title}</CardHeader>
        <CardContent>
          <p role="alert" className="text-sm text-muted-foreground">
            Couldn&apos;t load OKRs.{" "}
            <Link href="/dashboard" className="font-medium text-foreground underline underline-offset-4">Retry</Link>
          </p>
        </CardContent>
      </Card>
    );
  }

  const { quarter, objectives } = board;
  const behind = objectives.reduce((n, o) => n + o.keyResults.filter((kr) => kr.status === "behind").length, 0);
  const day = Math.min(quarter.daysElapsed, quarter.daysTotal);

  return (
    <Card>
      <CardHeader className="space-y-1">
        <div className="flex flex-wrap items-center justify-between gap-2">
          {title}
          <span className="text-sm text-muted-foreground">
            Overall <span className="font-semibold tabular-nums text-foreground">{fmtScore(board.score)}</span>
          </span>
        </div>
        <p className="text-xs text-muted-foreground">{quarter.label} · day {day} of {quarter.daysTotal}</p>
      </CardHeader>
      <CardContent className="space-y-3">
        {objectives.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            No objectives set for this quarter.{" "}
            <Link href="/okrs" className="font-medium text-foreground underline underline-offset-4">Set up OKRs</Link>
          </p>
        ) : (
          <ul className="divide-y divide-border">
            {objectives.map((o) => (
              <li key={o.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
                <span className="min-w-0 truncate font-medium">{o.name}</span>
                <span className="flex items-center gap-3">
                  <span className="tabular-nums">{fmtScore(o.score)}</span>
                  <StatusPill status={objectiveStatus(o)} />
                </span>
              </li>
            ))}
          </ul>
        )}
        <Link href="/analytics" className="inline-block text-sm font-medium underline underline-offset-4">
          {behind} key result{behind === 1 ? "" : "s"} behind
        </Link>
      </CardContent>
    </Card>
  );
}
