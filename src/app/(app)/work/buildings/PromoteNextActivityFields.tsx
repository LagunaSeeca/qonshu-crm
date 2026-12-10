"use client";

// THE NEXT-ACTIVITY FIELDS, A SECOND TIME.
//
// DUPLICATION, KNOWINGLY. src/app/(app)/crm/NextActivityDialog.tsx already renders exactly this
// body, and the right answer is one shared `NextActivityFields` component extracted from it. That
// file is being edited by another work stream as this page is written, so it is left untouched and
// the JSX is repeated here instead. THE VALIDATION IS NOT REPEATED: `buildNextActivity`,
// `NEXT_ACTIVITY_KINDS` and `kindSpec` are imported from that module, so the two forms cannot
// disagree about what a valid follow-up is — only about markup. Consolidating the markup is a
// follow-up, and when it happens this file should disappear rather than be kept in step.
//
// IDS ARE PREFIXED `promote-`. The crm dialog uses bare `next-activity-*` ids; a lead detail page
// that ever rendered both would have duplicate ids, which breaks every <label for> on the page and
// makes getByLabelText ambiguous in tests.

import * as React from "react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useT } from "@/lib/i18n/client";
import { cn } from "@/lib/utils";
import {
  NEXT_ACTIVITY_KINDS,
  kindSpec,
  type NextActivityErrors,
  type NextActivityFields,
  type NextActivityKind,
} from "../../crm/NextActivityDialog";

export function PromoteNextActivityFields({
  fields,
  errors,
  disabled,
  today,
  onChange,
}: {
  fields: NextActivityFields;
  errors: NextActivityErrors;
  disabled?: boolean;
  /** Baku today, as `<input type=date>` wants it — resolved once by the caller. */
  today: string;
  onChange(next: NextActivityFields): void;
}) {
  const t = useT();
  const spec = kindSpec(fields.kind);

  function chooseKind(kind: NextActivityKind) {
    const nextSpec = kindSpec(kind);
    onChange({
      ...fields,
      kind,
      // Swap the pre-filled title with the kind, but never overwrite something typed.
      title: NEXT_ACTIVITY_KINDS.some((k) => t.dyn(k.defaultTitle) === fields.title.trim())
        ? t.dyn(nextSpec.defaultTitle)
        : fields.title,
      endTime: nextSpec.canEnd ? fields.endTime : "",
    });
  }

  return (
    <div className="space-y-3">
      <div role="radiogroup" aria-label={t("Next activity type")} className="flex flex-wrap gap-2">
        {NEXT_ACTIVITY_KINDS.map((k) => {
          const selected = k.kind === fields.kind;
          return (
            <button
              key={k.kind}
              type="button"
              role="radio"
              aria-checked={selected}
              disabled={disabled}
              onClick={() => chooseKind(k.kind)}
              className={cn(
                "rounded-full border px-3 py-1 text-xs font-medium transition-colors duration-150",
                "focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:opacity-50",
                selected
                  ? "border-primary bg-primary text-primary-foreground"
                  : "border-border bg-background text-muted-foreground hover:bg-muted/50 hover:text-foreground",
              )}
            >
              {t.dyn(k.label)}
            </button>
          );
        })}
      </div>

      <div className="space-y-1.5">
        <Label htmlFor="promote-activity-title">{t("Next activity")}</Label>
        <Input
          id="promote-activity-title"
          value={fields.title}
          maxLength={160}
          disabled={disabled}
          aria-invalid={!!errors.title}
          aria-describedby={errors.title ? "promote-activity-title-error" : undefined}
          onFocus={(e) => e.currentTarget.select()}
          onChange={(e) => onChange({ ...fields, title: e.target.value })}
        />
        {errors.title && (
          <p id="promote-activity-title-error" className="text-xs text-destructive">
            {t.dyn(errors.title)}
          </p>
        )}
      </div>

      <div className="grid grid-cols-2 gap-3">
        <div className="space-y-1.5">
          <Label htmlFor="promote-activity-date">{t("Date")}</Label>
          <Input
            id="promote-activity-date"
            type="date"
            value={fields.date}
            min={today}
            disabled={disabled}
            aria-invalid={!!errors.date}
            aria-describedby={errors.date ? "promote-activity-date-error" : undefined}
            onChange={(e) => onChange({ ...fields, date: e.target.value })}
          />
          {errors.date && (
            <p id="promote-activity-date-error" className="text-xs text-destructive">
              {t.dyn(errors.date)}
            </p>
          )}
        </div>

        {spec.needsTime && (
          <div className="space-y-1.5">
            <Label htmlFor="promote-activity-time">{t("Time")}</Label>
            <Input
              id="promote-activity-time"
              type="time"
              value={fields.time}
              disabled={disabled}
              aria-invalid={!!errors.time}
              aria-describedby={errors.time ? "promote-activity-time-error" : undefined}
              onChange={(e) => onChange({ ...fields, time: e.target.value })}
            />
            {errors.time && (
              <p id="promote-activity-time-error" className="text-xs text-destructive">
                {t.dyn(errors.time)}
              </p>
            )}
          </div>
        )}

        {spec.canEnd && (
          <div className="space-y-1.5">
            <Label htmlFor="promote-activity-end">{t("End time (optional)")}</Label>
            <Input
              id="promote-activity-end"
              type="time"
              value={fields.endTime}
              disabled={disabled}
              aria-invalid={!!errors.endTime}
              aria-describedby={errors.endTime ? "promote-activity-end-error" : undefined}
              onChange={(e) => onChange({ ...fields, endTime: e.target.value })}
            />
            {errors.endTime && (
              <p id="promote-activity-end-error" className="text-xs text-destructive">
                {t.dyn(errors.endTime)}
              </p>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
