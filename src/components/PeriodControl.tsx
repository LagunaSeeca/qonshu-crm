"use client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { PeriodKey } from "@/lib/reports/period";

// ONE period control for Dashboard, Analytics and Reports. Presets are the server's own keys
// (src/lib/reports/period.ts), all Baku-time; the From/To pair is a CUSTOM range whose `to` is
// INCLUSIVE as typed. Views own the state and the fetch; this only renders it.

export const PERIODS: { key: Exclude<PeriodKey, "CUSTOM">; label: string }[] = [
  { key: "TODAY", label: "Today" },
  { key: "WEEK", label: "This week" },
  { key: "MONTH", label: "This month" },
  { key: "YEAR", label: "This year" },
];

/** Shown when the API answers 400 `invalid_range` (inverted or impossible dates). */
export const INVALID_RANGE_MESSAGE =
  "That date range isn't valid. Pick a From date on or before the To date. Showing the previous results.";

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
  const errId = `${idPrefix}-range-error`;
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <div role="group" aria-label="Period" className="flex flex-wrap items-center gap-1">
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
                {p.label}
              </Button>
            );
          })}
        </div>

        <div role="group" aria-label="Custom date range" className="flex flex-wrap items-center gap-1.5">
          <Label htmlFor={`${idPrefix}-from`} className="text-xs text-muted-foreground">
            From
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
            To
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
      </div>
      {error && (
        <p id={errId} role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}
