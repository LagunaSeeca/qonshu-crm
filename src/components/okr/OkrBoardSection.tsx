import Link from "next/link";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import type { SessionUser } from "@/lib/auth/guards";
import { can } from "@/lib/auth/guards";
import { quarterLabel } from "@/lib/fiscal-quarter";
import type { Translator } from "@/lib/i18n/core";
import { getT } from "@/lib/i18n/server";
import { loadCurrentBoard } from "./load-board";
import { OkrBoardTable } from "./OkrBoardTable";
import { SkippedAccountsBanner, ScoreText } from "./okr-ui";

function Shell({ label, t, children }: { label?: string; t: Translator; children: React.ReactNode }) {
  return (
    <section aria-labelledby="okr-board-title" className="space-y-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="okr-board-title" className="text-base font-semibold">
          {t("OKRs")}{label ? <span className="ml-2 font-normal text-muted-foreground">{label}</span> : null}
        </h2>
        <Link href="/okrs" className="text-sm font-medium underline underline-offset-4">{t("Manage OKRs")}</Link>
      </div>
      {children}
    </section>
  );
}

// Async server component. Gate first: no capability renders nothing at all. A failed load renders
// a small inline error for this section only (same degrade-don't-blank approach as the upcoming
// meetings panel); the rest of the page never depends on it.
export async function OkrBoardSection({ user }: { user: SessionUser }) {
  if (!can(user, "view_okrs")) return null;
  const t = await getT();
  const board = await loadCurrentBoard(user);

  if (!board) {
    return (
      <Shell t={t}>
        <p role="alert" className="rounded-md border border-destructive/40 bg-destructive/5 p-3 text-sm text-muted-foreground">
          {t("Couldn't load the OKR board.")}{" "}
          <Link href="/analytics" className="font-medium text-foreground underline underline-offset-4">{t("Retry")}</Link>
        </p>
      </Shell>
    );
  }

  const { quarter, objectives } = board;
  const day = Math.min(quarter.daysElapsed, quarter.daysTotal);

  return (
    <Shell t={t} label={`${quarterLabel(quarter, t.locale)} · ${t("day {day} of {total}", { day, total: quarter.daysTotal })}`}>
      {board.skippedAccounts > 0 && <SkippedAccountsBanner count={board.skippedAccounts} t={t} />}
      {objectives.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          {t("No objectives have been set for this quarter.")}{" "}
          <Link href="/okrs" className="font-medium text-foreground underline underline-offset-4">{t("Set them up on the OKRs page")}</Link>
        </p>
      ) : (
        <Card>
          <CardHeader className="border-b border-border pb-3">
            <CardTitle className="text-sm font-normal text-muted-foreground">
              <ScoreText text={t("Quarter score {score}")} score={board.score} />
            </CardTitle>
          </CardHeader>
          <CardContent className="overflow-x-auto pt-2">
            <OkrBoardTable objectives={objectives} />
          </CardContent>
        </Card>
      )}
    </Shell>
  );
}
