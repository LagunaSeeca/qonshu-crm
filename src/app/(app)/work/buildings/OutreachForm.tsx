"use client";

// THE OUTREACH LOG FORM — inline in the panel, not a dialog, because logging a call is the thing
// this page is used for and a second layer in front of it is friction on every single call.
//
// Method defaults to Call (the overwhelmingly common first move). Outcome has NO default on
// purpose: a pre-selected "No answer" would record a lie whenever the person forgot to choose.
// "When" is now unless edited; a future time is refused, because a planned call belongs in the
// planner and would otherwise sit on top of the log as the row's status.

import * as React from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { bakuToInstant, bakuToday, fmtBaku } from "@/lib/baku-time";
import { useT } from "@/lib/i18n/client";
import { cn } from "@/lib/utils";
import { api, failureMessage } from "./api";
import { toClientAttempt } from "./adapt";
import {
  DEFAULT_CHANNEL,
  OUTREACH_CHANNELS,
  OUTREACH_OUTCOMES,
  type OutreachChannel,
  type OutreachOutcome,
  type ProspectAttempt,
} from "./types";

function Chip({
  selected,
  onClick,
  children,
}: {
  selected: boolean;
  onClick(): void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={selected}
      onClick={onClick}
      className={cn(
        "rounded-full border px-3 py-1 text-xs font-medium transition-colors duration-150",
        "focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
        selected
          ? "border-primary bg-primary text-primary-foreground"
          : "border-border bg-background text-muted-foreground hover:bg-muted/50 hover:text-foreground",
      )}
    >
      {children}
    </button>
  );
}

export function OutreachForm({
  prospectId,
  nowIso,
  onLogged,
}: {
  prospectId: string;
  nowIso: string;
  onLogged(attempt: ProspectAttempt): void;
}) {
  const t = useT();
  const [channel, setChannel] = React.useState<OutreachChannel>(DEFAULT_CHANNEL);
  const [outcome, setOutcome] = React.useState<OutreachOutcome | "">("");
  const [note, setNote] = React.useState("");
  const [editingWhen, setEditingWhen] = React.useState(false);
  const [date, setDate] = React.useState("");
  const [time, setTime] = React.useState("");
  const [errors, setErrors] = React.useState<{ outcome?: string; when?: string; form?: string }>({});
  const [submitting, setSubmitting] = React.useState(false);

  function startEditingWhen() {
    // Seeded from the render's `now`, in Baku time, so the inputs open on "now" rather than blank.
    const now = new Date(nowIso);
    setDate(bakuToday(now));
    setTime(fmtBaku(now, "time"));
    setEditingWhen(true);
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (submitting) return;

    const next: typeof errors = {};
    if (!outcome) next.outcome = t("Choose an outcome.");

    let occurredAt: string | undefined;
    if (editingWhen) {
      try {
        occurredAt = bakuToInstant(date, time);
        // Read at SUBMIT: the form can sit open while the clock moves.
        if (new Date(occurredAt).getTime() > Date.now()) next.when = t("Outreach can't be in the future");
      } catch {
        next.when = t("Enter a valid date and time.");
      }
    }
    setErrors(next);
    if (next.outcome || next.when) return;

    setSubmitting(true);
    const res = await api("POST", `/api/prospects/${prospectId}/attempts`, {
      channel,
      outcome,
      ...(note.trim() ? { note: note.trim() } : {}),
      ...(occurredAt ? { occurredAt } : {}),
    });
    setSubmitting(false);

    if (!res.ok || !res.body) {
      setErrors({ form: failureMessage(t, res, "Couldn't log that outreach. Please try again.") });
      return;
    }
    onLogged(
      toClientAttempt({
        id: String(res.body.id),
        channel: String(res.body.channel),
        outcome: String(res.body.outcome),
        note: (res.body.note as string | null | undefined) ?? null,
        occurredAt: String(res.body.occurredAt),
      }),
    );
    setChannel(DEFAULT_CHANNEL);
    setOutcome("");
    setNote("");
    setEditingWhen(false);
    setErrors({});
  }

  return (
    <form onSubmit={handleSubmit} noValidate className="space-y-3 rounded-lg border border-border p-3">
      <div className="space-y-1.5">
        <span id="outreach-method-label" className="text-xs font-medium">
          {t("Method")}
        </span>
        <div role="radiogroup" aria-labelledby="outreach-method-label" className="flex flex-wrap gap-1.5">
          {OUTREACH_CHANNELS.map((c) => (
            <Chip key={c.value} selected={channel === c.value} onClick={() => setChannel(c.value)}>
              {t(c.label)}
            </Chip>
          ))}
        </div>
      </div>

      <div className="space-y-1.5">
        <span id="outreach-outcome-label" className="text-xs font-medium">
          {t("Outcome")}
        </span>
        <div role="radiogroup" aria-labelledby="outreach-outcome-label" className="flex flex-wrap gap-1.5">
          {OUTREACH_OUTCOMES.map((o) => (
            <Chip key={o.value} selected={outcome === o.value} onClick={() => setOutcome(o.value)}>
              {t(o.label)}
            </Chip>
          ))}
        </div>
        {errors.outcome && <p className="text-xs text-destructive">{errors.outcome}</p>}
      </div>

      <div className="space-y-1.5">
        <span className="text-xs font-medium">{t("When")}</span>
        {editingWhen ? (
          <div className="flex flex-wrap items-center gap-2">
            <Input
              type="date"
              aria-label={t("Outreach date")}
              className="w-40"
              value={date}
              onChange={(e) => setDate(e.target.value)}
            />
            <Input
              type="time"
              aria-label={t("Outreach time")}
              className="w-28"
              value={time}
              onChange={(e) => setTime(e.target.value)}
            />
            <button
              type="button"
              className="text-xs text-muted-foreground underline underline-offset-2 hover:text-foreground"
              onClick={() => {
                setEditingWhen(false);
                setErrors((prev) => ({ ...prev, when: undefined }));
              }}
            >
              {t("Use now")}
            </button>
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">
            {t("Now")}{" "}
            <button
              type="button"
              className="text-xs underline underline-offset-2 hover:text-foreground"
              onClick={startEditingWhen}
            >
              {t("Edit")}
            </button>
          </p>
        )}
        {errors.when && <p className="text-xs text-destructive">{errors.when}</p>}
      </div>

      <div className="space-y-1.5">
        <Label htmlFor="outreach-note" className="text-xs">
          {t("Note (optional)")}
        </Label>
        <Textarea
          id="outreach-note"
          rows={2}
          maxLength={2000}
          value={note}
          onChange={(e) => setNote(e.target.value)}
        />
      </div>

      {errors.form && (
        <p role="alert" className="text-xs text-destructive">
          {errors.form}
        </p>
      )}

      <Button type="submit" size="sm">
        {submitting ? t("Logging…") : t("Log outreach")}
      </Button>
    </form>
  );
}
