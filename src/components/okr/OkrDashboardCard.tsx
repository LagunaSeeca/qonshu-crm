import Link from "next/link";
import { Target } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import type { SessionUser } from "@/lib/auth/guards";
import { can } from "@/lib/auth/guards";
import { quarterLabel } from "@/lib/fiscal-quarter";
import { getT } from "@/lib/i18n/server";
import { loadCurrentBoard, objectiveStatus } from "./load-board";
import { ScoreText, StatusPill, fmtScore } from "./okr-ui";

// Compact: no per-key-result detail. Gate and failure isolation as in OkrBoardSection.
export async function OkrDashboardCard({ user }: { user: SessionUser }) {
  if (!can(user, "view_okrs")) return null;
  const t = await getT();
  const board = await loadCurrentBoard(user);

  const title = (
    <CardTitle className="flex items-center gap-2 text-base font-semibold">
      <Target className="size-4 text-muted-foreground" aria-hidden="true" />
      {t("OKRs")}
    </CardTitle>
  );

  if (!board) {
    return (
      <Card>
        <CardHeader>{title}</CardHeader>
        <CardContent>
          <p role="alert" className="text-sm text-muted-foreground">
            {t("Couldn't load OKRs.")}{" "}
            <Link href="/dashboard" className="font-medium text-foreground underline underline-offset-4">{t("Retry")}</Link>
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
            <ScoreText text={t("Overall {score}")} score={board.score} />
          </span>
        </div>
        <p className="text-xs text-muted-foreground">{quarterLabel(quarter, t.locale)} · {t("day {day} of {total}", { day, total: quarter.daysTotal })}</p>
      </CardHeader>
      <CardContent className="space-y-3">
        {objectives.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            {t("No objectives set for this quarter.")}{" "}
            <Link href="/okrs" className="font-medium text-foreground underline underline-offset-4">{t("Set up OKRs")}</Link>
          </p>
        ) : (
          <ul className="divide-y divide-border">
            {objectives.map((o) => (
              <li key={o.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
                <span className="min-w-0 truncate font-medium">{o.name}</span>
                <span className="flex items-center gap-3">
                  <span className="tabular-nums">{fmtScore(o.score)}</span>
                  <StatusPill status={objectiveStatus(o)} t={t} />
                </span>
              </li>
            ))}
          </ul>
        )}
        <Link href="/analytics" className="inline-block text-sm font-medium underline underline-offset-4">
          {t.n(behind, "{count} key result behind", "{count} key results behind")}
        </Link>
      </CardContent>
    </Card>
  );
}
