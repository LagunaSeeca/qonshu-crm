"use client";
import { Target } from "lucide-react";
import { SortableHead, applySort, useSortState } from "@/components/ui/sortable-head";
import { useT } from "@/lib/i18n/client";
import type { OkrBoardObjectiveNoMoney, OkrBoardKeyResultNoMoney } from "@/lib/tenant/okrs";
import {
  ActualSuffix, AttainmentCell, CadenceChip, MonthCell, SourceBadge, StatusPill,
  ScoreText, WeightsWarning, fmtValue, STATUS_META,
} from "./okr-ui";

type Kr = OkrBoardKeyResultNoMoney;
type SortKey = "name" | "weight" | "target" | "month" | "expected" | "actual" | "attainment" | "status" | "source";

// Client half of the board section (the section itself is a server component, so it can only hand
// this plain objects). Sorting is WITHIN each objective: the objective rows and their order stay put.
export function OkrBoardTable({ objectives }: { objectives: OkrBoardObjectiveNoMoney[] }) {
  const t = useT();
  const sort = useSortState<SortKey>();
  const columns = {
    name: (k: Kr) => k.name,
    weight: (k: Kr) => k.weight,
    target: (k: Kr) => k.target,
    month: (k: Kr) => (k.aggregation === "LEVEL" ? null : k.monthTarget),
    expected: (k: Kr) => k.expectedToDate,
    actual: (k: Kr) => k.actual,
    attainment: (k: Kr) => k.attainment,
    status: (k: Kr) => t(STATUS_META[k.status].label),
    source: (k: Kr) => (k.isAuto ? t("Auto") : t("Manual")),
  };
  const head = "h-auto px-3 py-2 text-xs";
  return (
    <table className="w-full min-w-[60rem] text-sm">
      <thead>
        <tr className="border-b border-border text-left text-xs text-muted-foreground">
          <SortableHead sortKey="name" sort={sort} className={`${head} pl-0 pr-3`}>{t("Key result")}</SortableHead>
          <SortableHead sortKey="weight" sort={sort} align="right" className={head}>{t("Weight")}</SortableHead>
          <SortableHead sortKey="target" sort={sort} className={head}>{t("Target")}</SortableHead>
          <SortableHead sortKey="month" sort={sort} className={head}>{t("This month")}</SortableHead>
          <SortableHead sortKey="expected" sort={sort} align="right" className={head}>{t("Expected by today")}</SortableHead>
          <SortableHead sortKey="actual" sort={sort} className={head}>{t("Actual")}</SortableHead>
          <SortableHead sortKey="attainment" sort={sort} align="right" className={head}>%</SortableHead>
          <SortableHead sortKey="status" sort={sort} className={head}>{t("Status")}</SortableHead>
          <SortableHead sortKey="source" sort={sort} className={`${head} pl-3 pr-0`}>{t("Source")}</SortableHead>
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
          {applySort(obj.keyResults, columns, sort, t.locale).map((kr) => (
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
  );
}
