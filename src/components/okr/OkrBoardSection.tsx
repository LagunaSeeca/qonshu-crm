import Link from "next/link";
import { Target } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import type { SessionUser } from "@/lib/auth/guards";
import { can } from "@/lib/auth/guards";
import { quarterLabel } from "@/lib/fiscal-quarter";
import type { Translator } from "@/lib/i18n/core";
import { getT } from "@/lib/i18n/server";
import { loadCurrentBoard } from "./load-board";
import {
  ActualSuffix, AttainmentCell, CadenceChip, MonthCell, SkippedAccountsBanner, SourceBadge, StatusPill,
  ScoreText, WeightsWarning, fmtValue,
} from "./okr-ui";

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
            <table className="w-full min-w-[60rem] text-sm">
              <thead>
                <tr className="border-b border-border text-left text-xs text-muted-foreground">
                  <th className="py-2 pr-3 font-medium">{t("Key result")}</th>
                  <th className="px-3 py-2 text-right font-medium">{t("Weight")}</th>
                  <th className="px-3 py-2 font-medium">{t("Target")}</th>
                  <th className="px-3 py-2 font-medium">{t("This month")}</th>
                  <th className="px-3 py-2 text-right font-medium">{t("Expected by today")}</th>
                  <th className="px-3 py-2 font-medium">{t("Actual")}</th>
                  <th className="px-3 py-2 text-right font-medium">%</th>
                  <th className="px-3 py-2 font-medium">{t("Status")}</th>
                  <th className="py-2 pl-3 font-medium">{t("Source")}</th>
                </tr>
              </thead>
              {objectives.map((obj) => (
                <tbody key={obj.id} className="divide-y divide-border">
                  <tr className="bg-muted/40">
                    <th colSpan={9} scope="colgroup" className="px-0 py-2 text-left font-semibold">
                      <span className="inline-flex flex-wrap items-center gap-2 px-2">
                        <Target className="size-4 text-muted-foreground" aria-hidden="true" />
                        {obj.name}
                        <span className="text-sm font-normal text-muted-foreground">
                          <ScoreText text={t("score {score}")} score={obj.score} />
                        </span>
                        {obj.weightsWarning && <WeightsWarning sum={obj.weightsSum} t={t} />}
                      </span>
                    </th>
                  </tr>
                  {obj.keyResults.length === 0 && (
                    <tr><td colSpan={9} className="py-3 pr-3 text-muted-foreground">{t("No key results yet.")}</td></tr>
                  )}
                  {obj.keyResults.map((kr) => (
                    <tr key={kr.id} className="align-top">
                      <td className="py-3 pr-3 font-medium text-foreground">{kr.name}</td>
                      <td className="px-3 py-3 text-right tabular-nums">{kr.weight}%</td>
                      <td className="px-3 py-3"><CadenceChip value={kr.target} unit={kr.unit} aggregation={kr.aggregation} t={t} /></td>
                      <td className="px-3 py-3"><MonthCell kr={kr} t={t} /></td>
                      <td className="px-3 py-3 text-right tabular-nums">{kr.expectedToDate == null ? "—" : fmtValue(kr.expectedToDate, kr.unit, t.locale)}</td>
                      <td className="px-3 py-3">
                        {kr.actual == null ? (
                          <span className="text-muted-foreground">—</span>
                        ) : (
                          <span className="tabular-nums">{fmtValue(kr.actual, kr.unit, t.locale)}<ActualSuffix aggregation={kr.aggregation} t={t} /></span>
                        )}
                      </td>
                      <td className="px-3 py-3"><AttainmentCell value={kr.attainment} t={t} /></td>
                      <td className="px-3 py-3"><StatusPill status={kr.status} t={t} /></td>
                      <td className="py-3 pl-3"><SourceBadge kr={kr} t={t} /></td>
                    </tr>
                  ))}
                </tbody>
              ))}
            </table>
          </CardContent>
        </Card>
      )}
    </Shell>
  );
}
