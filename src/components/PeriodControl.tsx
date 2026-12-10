"use client";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useT } from "@/lib/i18n/client";
import type { MessageKey } from "@/lib/i18n/core";
import { resolvePeriodPreset } from "@/lib/period-presets";
import type { PeriodKey } from "@/lib/reports/period";

// ONE period control for Dashboard, Analytics, Reports, Settlements and Service fees. Presets are
// the server's own keys (src/lib/reports/period.ts), all Baku-time; the From/To pair is a CUSTOM range whose `to` is
// INCLUSIVE as typed. Views own the state and the fetch; this only renders it.

export const PERIODS: { key: Exclude<PeriodKey, "CUSTOM">; label: MessageKey }[] = [
  { key: "TODAY", label: "Today" },
  { key: "WEEK", label: "This week" },
  { key: "MONTH", label: "This month" },
  { key: "YEAR", label: "This year" },
];

/**
 * Shown when the API answers 400 `invalid_range` (inverted or impossible dates). A dictionary key:
 * DateRangeError translates it, so callers may pass it on as it is.
 */
export const INVALID_RANGE_MESSAGE: MessageKey =
  "That date range isn't valid. Pick a From date on or before the To date. Showing the previous results.";

const rangeErrorId = (idPrefix: string) => `${idPrefix}-range-error`;

/** The From/To pair on its own, for a surface whose presets are links rather than buttons (My Work). */
export function DateRangeInputs({
  idPrefix,
  from,
  to,
  error,
  onDate,
}: {
  idPrefix: string;
  from: string;
  to: string;
  error?: string | null;
  onDate(which: "from" | "to", value: string): void;
}) {
  const t = useT();
  const errId = rangeErrorId(idPrefix);
  return (
    <div role="group" aria-label={t("Custom date range")} className="flex flex-wrap items-center gap-1.5">
      <Label htmlFor={`${idPrefix}-from`} className="text-xs text-muted-foreground">
        {t("From")}
      </Label>
      <Input
        id={`${idPrefix}-from`}
        type="date"
        value={from}
        max={to || undefined}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? errId : undefined}
        onChange={(e) => onDate("from", e.target.value)}
        className="h-7 w-36 text-xs"
      />
      <Label htmlFor={`${idPrefix}-to`} className="text-xs text-muted-foreground">
        {t("To")}
      </Label>
      <Input
        id={`${idPrefix}-to`}
        type="date"
        value={to}
        min={from || undefined}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? errId : undefined}
        onChange={(e) => onDate("to", e.target.value)}
        className="h-7 w-36 text-xs"
      />
    </div>
  );
}

export function DateRangeError({ idPrefix, error }: { idPrefix: string; error?: string | null }) {
  const t = useT();
  if (!error) return null;
  return (
    <p id={rangeErrorId(idPrefix)} role="alert" className="text-xs text-destructive">
      {t.dyn(error)}
    </p>
  );
}

type DateRange = { from: string; to: string };

/**
 * Half-typed dates for the URL-driven surfaces (FilterBar, My Work). Same rule as the fetch-driven
 * ones: nothing is applied until BOTH dates are present and valid, and an invalid pair shows the
 * inline error while the previous results stay on screen.
 *
 * `urlKey` identifies the period currently in the URL. A draft is dropped as soon as that changes,
 * so the URL's own dates win again and an old draft cannot resurface under a later preset.
 */
export function useDateRangeDraft(applied: DateRange, urlKey: string, apply: (range: DateRange) => void) {
  const [draft, setDraft] = useState<(DateRange & { error: string | null }) | null>(null);
  const [seenKey, setSeenKey] = useState(urlKey);
  if (seenKey !== urlKey) {
    setSeenKey(urlKey);
    setDraft(null);
  }
  const { from, to } = draft ?? applied;
  return {
    editing: draft !== null,
    from,
    to,
    error: draft?.error ?? null,
    reset: () => setDraft(null),
    onDate(which: "from" | "to", value: string) {
      const next = { from, to, [which]: value };
      const complete = Boolean(next.from && next.to);
      const valid = complete && isValidRange(next);
      setDraft({ ...next, error: complete && !valid ? INVALID_RANGE_MESSAGE : null });
      if (valid) apply(next);
    },
  };
}

function isValidRange(range: DateRange): boolean {
  try {
    resolvePeriodPreset({ preset: "custom", ...range });
    return true;
  } catch {
    return false;
  }
}

export function PeriodControl({
  idPrefix,
  period,
  from,
  to,
  loading,
  error,
  onPreset,
  onDate,
}: {
  /** Makes the label/input ids unique when more than one control could exist on a page. */
  idPrefix: string;
  period: PeriodKey;
  from: string;
  to: string;
  loading: boolean;
  /** Inline range error (kept out of a toast so it sits beside the inputs that caused it). */
  error?: string | null;
  onPreset(p: Exclude<PeriodKey, "CUSTOM">): void;
  onDate(which: "from" | "to", value: string): void;
}) {
  const t = useT();
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <div role="group" aria-label={t("Period")} className="flex flex-wrap items-center gap-1">
          {PERIODS.map((p) => {
            const active = period === p.key;
            return (
              <Button
                key={p.key}
                type="button"
                size="sm"
                variant={active ? "default" : "outline"}
                aria-pressed={active}
                disabled={loading}
                onClick={() => onPreset(p.key)}
              >
                {t(p.label)}
              </Button>
            );
          })}
        </div>

        <DateRangeInputs idPrefix={idPrefix} from={from} to={to} error={error} onDate={onDate} />
      </div>
      <DateRangeError idPrefix={idPrefix} error={error} />
    </div>
  );
}
