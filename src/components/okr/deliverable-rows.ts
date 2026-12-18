import { monthsIn, previousQuarter, type FiscalQuarter } from "@/lib/fiscal-quarter";
import { monthName, type Locale } from "@/lib/i18n/core";
import type { Aggregation, Status, Unit } from "./okr-ui";

/** What the section reads from /api/okrs. */
export type DeliverableBoard = {
  quarter: { fy: number; q: 1 | 2 | 3 | 4; daysTotal: number; daysElapsed: number; closed: boolean };
  canManage: boolean;
  autoStatus: { skippedAccounts: number };
  objectives: {
    id: string;
    name: string;
    keyResults: {
      id: string; name: string; metric: string; isAuto: boolean; unit: Unit; aggregation: Aggregation;
      target: number; baseline: number | null; actual: number | null; attainment: number | null;
      status: Status; source: "auto" | "manual" | "frozen"; featured: boolean;
    }[];
  }[];
};

export type Outcome = Status | "reached" | "not_reached";
export type DeliverableRow = DeliverableBoard["objectives"][number]["keyResults"][number] & {
  no: number;
  objective: string;
  outcome: Outcome;
};

export function quarterPhase(q: DeliverableBoard["quarter"], current: FiscalQuarter): "past" | "current" | "future" {
  const d = (q.fy - current.fy) * 4 + (q.q - current.q);
  return d < 0 ? "past" : d > 0 ? "future" : "current";
}

/** The chosen key results only; the rest stay on the OKRs page. */
export function toRows(board: DeliverableBoard, ended: boolean): DeliverableRow[] {
  let no = 0;
  return board.objectives.flatMap((o) =>
    o.keyResults.filter((kr) => kr.featured).map((kr) => {
      // `attainment` has no answer when start equals target, so compare the figures themselves then.
      const reached =
        kr.actual !== null && (kr.attainment === null ? kr.actual >= kr.target : kr.attainment >= 1);
      const outcome: Outcome = reached ? "reached" : ended && kr.actual !== null ? "not_reached" : kr.status;
      return { ...kr, no: ++no, objective: o.name, outcome };
    }),
  );
}

export function summarize(rows: DeliverableRow[]) {
  const measured = rows.filter((r) => r.attainment !== null);
  const count = (o: Outcome) => rows.filter((r) => r.outcome === o).length;
  return {
    total: rows.length,
    reached: count("reached"),
    onTrack: count("on_track"),
    atRisk: count("at_risk"),
    behind: count("behind"),
    // Each capped at 0..100%, so one big win cannot hide a miss.
    progress: measured.length
      ? measured.reduce((a, r) => a + Math.min(1, Math.max(0, r.attainment as number)), 0) / measured.length
      : null,
  };
}

/** The month the starting figure belongs to: the last one before the quarter ("Nov" for Q2). */
export function startMonth(fq: FiscalQuarter, locale: Locale): string {
  const last = monthsIn(previousQuarter(fq))[2];
  // Midday inside the month, so the UTC month is the Baku month.
  return monthName(new Date(last.end.getTime() - 12 * 3600_000).getUTCMonth(), locale, "short");
}
