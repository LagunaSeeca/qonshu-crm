import { AlertTriangle, CheckCircle2, Lock, MinusCircle, XCircle } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { DEFAULT_LOCALE, localizeNumber, type Locale, type MessageKey, type Translator } from "@/lib/i18n/core";
import { rich } from "@/lib/i18n/rich";
import { formatMoney } from "@/lib/money";
import { cn } from "@/lib/utils";

// Presentational pieces shared by /okrs, /analytics and the dashboard card, so one number never
// renders two ways. No hooks and no "use client": usable from server and client components alike.
// That is also why the translator arrives as a prop: the two sides get theirs differently.

export type Unit = "COUNT" | "PERCENT" | "MONEY";
export type Aggregation = "SUM" | "MONTHLY_RATE" | "LEVEL";
export type Status = "on_track" | "at_risk" | "behind" | "no_data";

/** The fields these components read; both the API's JSON rows and the service's rows satisfy it. */
export type OkrKrView = {
  name: string;
  isAuto: boolean;
  unit: Unit;
  aggregation: Aggregation;
  weight: number;
  target: number;
  monthTarget: number | null;
  expectedToDate: number | null;
  actual: number | null;
  attainment: number | null;
  status: Status;
  source: "auto" | "manual" | "frozen";
};

export function fmtValue(n: number, unit: Unit, locale: Locale = DEFAULT_LOCALE): string {
  if (unit === "MONEY") return formatMoney(n, { locale });
  const s = localizeNumber(n.toLocaleString("en-US", { maximumFractionDigits: 2 }), locale);
  return unit === "PERCENT" ? `${s}%` : s;
}
export const fmtPct = (n: number | null) => (n == null ? "—" : `${Math.round(n * 100)}%`);
export const fmtScore = (n: number | null) => (n == null ? "—" : `${Math.round(n * 100)}%`);

export const STATUS_META: Record<Status, { label: MessageKey; icon: typeof CheckCircle2; cls: string }> = {
  on_track: {
    label: "On track",
    icon: CheckCircle2,
    cls: "border-emerald-300 bg-emerald-50 text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950 dark:text-emerald-300",
  },
  at_risk: {
    label: "At risk",
    icon: AlertTriangle,
    cls: "border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-300",
  },
  behind: {
    label: "Behind",
    icon: XCircle,
    cls: "border-red-300 bg-red-50 text-red-800 dark:border-red-800 dark:bg-red-950 dark:text-red-300",
  },
  // Deliberately the quietest pill: most rows sit here legitimately until filled in by hand.
  no_data: { label: "No data yet", icon: MinusCircle, cls: "border-border bg-muted text-muted-foreground" },
};

export function StatusPill({ status, t }: { status: Status; t: Translator }) {
  const m = STATUS_META[status];
  const Icon = m.icon;
  return (
    <span className={cn("inline-flex items-center gap-1 whitespace-nowrap rounded-full border px-2 py-0.5 text-xs font-medium", m.cls)}>
      <Icon className="size-3.5" aria-hidden="true" />
      {t(m.label)}
    </span>
  );
}

// THE CADENCE CHIP. Quarterly totals and per-month rates must never read alike, so a target is
// only ever rendered through this component — there is no code path that prints a bare number.
/** `label` (already translated) replaces the cadence word. */
export function CadenceChip({ value, unit, aggregation, label, t }: { value: number; unit: Unit; aggregation: Aggregation; label?: string; t: Translator }) {
  const num = fmtValue(value, unit, t.locale);
  const cadence = label ?? (aggregation === "SUM" ? t("this quarter") : aggregation === "MONTHLY_RATE" ? t("per month") : null);
  const tone =
    aggregation === "SUM"
      ? "border-sky-300 bg-sky-50 text-sky-900 dark:border-sky-800 dark:bg-sky-950 dark:text-sky-200"
      : aggregation === "MONTHLY_RATE"
        ? "border-violet-300 bg-violet-50 text-violet-900 dark:border-violet-800 dark:bg-violet-950 dark:text-violet-200"
        : "border-teal-300 bg-teal-50 text-teal-900 dark:border-teal-800 dark:bg-teal-950 dark:text-teal-200";
  return (
    <span className={cn("inline-flex items-baseline gap-1.5 whitespace-nowrap rounded-md border px-2 py-0.5 text-sm tabular-nums", tone)}>
      {aggregation === "LEVEL" && !label ? (
        <>
          <span className="text-[11px] font-bold uppercase tracking-wide">{t("reach")}</span>
          <span className="font-medium">{num}</span>
        </>
      ) : (
        <>
          <span className="font-medium">{num}</span>
          <span className="text-[11px] font-bold uppercase tracking-wide">{cadence}</span>
        </>
      )}
    </span>
  );
}

export function ActualSuffix({ aggregation, t }: { aggregation: Aggregation; t: Translator }) {
  const suffix = aggregation === "SUM" ? t("so far") : aggregation === "MONTHLY_RATE" ? t("per month so far") : t("now");
  return <span className="ml-1 text-[11px] text-muted-foreground">{suffix}</span>;
}

export function SourceBadge({ kr, t }: { kr: Pick<OkrKrView, "isAuto" | "source">; t: Translator }) {
  return (
    <span className="inline-flex items-center gap-1">
      <Badge variant="outline" className="text-xs">{kr.isAuto ? t("Auto") : t("Manual")}</Badge>
      {kr.source === "frozen" && (
        <Badge variant="outline" className="gap-1 text-xs">
          <Lock className="size-3" aria-hidden="true" />
          {t("Frozen")}
        </Badge>
      )}
    </span>
  );
}

// This month's slice of the target. Only a quarterly total has a distinct monthly slice; a monthly
// rate IS the monthly figure (already shown in the target chip) and a level has no monthly share.
export function MonthCell({ kr, t }: { kr: OkrKrView; t: Translator }) {
  if (kr.aggregation === "SUM" && kr.monthTarget != null) {
    return <CadenceChip value={kr.monthTarget} unit={kr.unit} aggregation="SUM" label={t("this month")} t={t} />;
  }
  if (kr.aggregation === "MONTHLY_RATE") {
    return <CadenceChip value={kr.monthTarget ?? kr.target} unit={kr.unit} aggregation="MONTHLY_RATE" t={t} />;
  }
  return <span className="text-muted-foreground" aria-label={t("Not applicable")}>—</span>;
}

// Attainment is a fraction and is NOT capped (1.3 = 130%). The number is always the true figure;
// only the bar is clamped to its track, and an overshoot gets a quiet "ahead" marker. null = no
// data and renders a dash, never 0%.
export function AttainmentCell({ value, t }: { value: number | null; t: Translator }) {
  if (value == null) return <span className="text-muted-foreground" aria-label={t("No data")}>—</span>;
  const width = Math.min(1, Math.max(0, value)) * 100;
  const over = value > 1;
  return (
    <div className="flex items-center justify-end gap-2">
      <div className="h-1.5 w-16 shrink-0 overflow-hidden rounded-full bg-muted" aria-hidden="true">
        <div className={cn("h-full rounded-full", over ? "bg-emerald-600" : "bg-accent")} style={{ width: `${width}%` }} />
      </div>
      <span className="min-w-[3.25rem] text-right tabular-nums">
        {fmtPct(value)}
        {over && <span className="sr-only"> {t("(above target)")}</span>}
      </span>
    </div>
  );
}

export function WeightsWarning({ sum, t }: { sum: number; t: Translator }) {
  return (
    <p className="flex items-center gap-1.5 text-xs text-amber-800 dark:text-amber-300">
      <AlertTriangle className="size-3.5 shrink-0" aria-hidden="true" />
      {t("Weights total {sum}%, not 100%. The score still calculates, but check the weights.", { sum: Math.round(sum) })}
    </p>
  );
}

export function SkippedAccountsBanner({ count, t }: { count: number; t: Translator }) {
  return (
    <div role="alert" className="flex items-start gap-2 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-200">
      <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
      <p>
        <span className="font-semibold">
          {t.n(count, "{count} building could not be reached.", "{count} buildings could not be reached.")}
        </span>{" "}
        {t("Automatic figures leave them out, so they are incomplete and may read lower than the real numbers.")}
      </p>
    </div>
  );
}

/** "Quarter score 80%": the label and the figure as one sentence, the figure in bold. */
export function ScoreText({ text, score }: { text: string; score: number | null }) {
  return rich(text, { score: <span className="font-semibold tabular-nums text-foreground">{fmtScore(score)}</span> });
}
