"use client";

// THE ROW PANEL: details, then the outreach log and its history.
//
// A PROMOTED row opens read-only — no edit form, no log form, no promote, no delete — but keeps
// its whole outreach history, which is the record of how the building became a lead.

import * as React from "react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { fmtBaku } from "@/lib/baku-time";
import { useT } from "@/lib/i18n/client";
import type { MessageKey } from "@/lib/i18n/core";
import { api, failureMessage } from "./api";
import { OutreachForm } from "./OutreachForm";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "./Sheet";
import { WarningCallout } from "./Warnings";
import { channelLabel, outcomeLabel, type ProspectAttempt, type ProspectRow } from "./types";
import { phoneHref } from "./contact";

type Draft = {
  buildingName: string;
  address: string;
  contactName: string;
  phone: string;
  email: string;
  notes: string;
};

function draftOf(row: ProspectRow): Draft {
  return {
    buildingName: row.buildingName,
    address: row.address ?? "",
    contactName: row.contactName ?? "",
    phone: row.phone ?? "",
    email: row.email ?? "",
    notes: row.notes ?? "",
  };
}

function DetailsForm({ row, onSaved }: { row: ProspectRow; onSaved(patch: Partial<ProspectRow>): void }) {
  const t = useT();
  const [draft, setDraft] = React.useState<Draft>(() => draftOf(row));
  const [errors, setErrors] = React.useState<Partial<Record<keyof Draft | "form", string>>>({});
  const [saving, setSaving] = React.useState(false);
  const set = (k: keyof Draft) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
    setDraft((d) => ({ ...d, [k]: e.target.value }));

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (saving) return;
    const next: typeof errors = {};
    if (!draft.buildingName.trim()) next.buildingName = t("Enter a building name.");
    if (draft.phone.trim() && !/\d/.test(draft.phone)) next.phone = t("A phone number needs at least one digit.");
    if (draft.email.trim() && !/^\S+@\S+\.\S+$/.test(draft.email.trim())) next.email = t("Enter a valid email address.");
    setErrors(next);
    if (Object.keys(next).length > 0) return;

    setSaving(true);
    const res = await api("PATCH", `/api/prospects/${row.id}`, {
      buildingName: draft.buildingName.trim(),
      address: draft.address.trim() || null,
      contactName: draft.contactName.trim() || null,
      phone: draft.phone.trim() || null,
      email: draft.email.trim() || null,
      notes: draft.notes.trim() || null,
    });
    setSaving(false);
    if (!res.ok) {
      setErrors({ form: failureMessage(t, res, "Couldn't save the changes. Please try again.") });
      return;
    }
    onSaved({
      buildingName: draft.buildingName.trim(),
      address: draft.address.trim() || null,
      contactName: draft.contactName.trim() || null,
      phone: draft.phone.trim() || null,
      email: draft.email.trim() || null,
      notes: draft.notes.trim() || null,
    });
    setErrors({});
  }

  const field = (id: keyof Draft, label: MessageKey, type = "text") => (
    <div className="space-y-1.5">
      <Label htmlFor={`prospect-${id}`} className="text-xs">
        {t(label)}
      </Label>
      <Input
        id={`prospect-${id}`}
        type={type}
        value={draft[id]}
        aria-invalid={!!errors[id]}
        onChange={set(id)}
      />
      {errors[id] && <p className="text-xs text-destructive">{errors[id]}</p>}
    </div>
  );

  return (
    <form onSubmit={handleSubmit} noValidate className="space-y-3">
      {field("buildingName", "Building")}
      {field("address", "Address")}
      <div className="grid gap-3 sm:grid-cols-2">
        {field("contactName", "Contact name")}
        {field("phone", "Phone", "tel")}
      </div>
      {field("email", "Email", "email")}
      <div className="space-y-1.5">
        <Label htmlFor="prospect-notes" className="text-xs">
          {t("Notes")}
        </Label>
        <Textarea id="prospect-notes" rows={3} maxLength={2000} value={draft.notes} onChange={set("notes")} />
      </div>
      {errors.form && (
        <p role="alert" className="text-xs text-destructive">
          {errors.form}
        </p>
      )}
      <Button type="submit" size="sm" variant="outline">
        {saving ? t("Saving…") : t("Save details")}
      </Button>
    </form>
  );
}

function ReadOnlyDetails({ row }: { row: ProspectRow }) {
  const t = useT();
  const items: [MessageKey, React.ReactNode][] = [
    ["Address", row.address],
    ["Contact", row.contactName],
    [
      "Phone",
      row.phone ? (
        <a href={phoneHref(row.phone)} className="text-sky-700 hover:underline dark:text-sky-400">
          {row.phone}
        </a>
      ) : null,
    ],
    [
      "Email",
      row.email ? (
        <a href={`mailto:${row.email}`} className="text-sky-700 hover:underline dark:text-sky-400">
          {row.email}
        </a>
      ) : null,
    ],
    ["Notes", row.notes],
  ];
  return (
    <dl className="space-y-2 text-sm">
      {items.map(([label, value]) => (
        <div key={label} className="grid grid-cols-[5.5rem_1fr] gap-2">
          <dt className="text-muted-foreground">{t(label)}</dt>
          <dd className="min-w-0 break-words">{value || <span className="text-muted-foreground">—</span>}</dd>
        </div>
      ))}
    </dl>
  );
}

function History({
  row,
  readOnly,
  onRemoved,
}: {
  row: ProspectRow;
  readOnly: boolean;
  onRemoved(attemptId: string): void;
}) {
  const t = useT();
  const attempts = row.attempts ?? [];
  const [error, setError] = React.useState<string | null>(null);

  async function remove(a: ProspectAttempt) {
    setError(null);
    const res = await api("DELETE", `/api/prospects/${row.id}/attempts/${a.id}`);
    if (!res.ok) {
      setError(failureMessage(t, res, "Couldn't remove that attempt. Only its author can."));
      return;
    }
    onRemoved(a.id);
  }

  if (attempts.length === 0) {
    return (
      <p className="text-sm text-muted-foreground">
        {readOnly ? t("No outreach was logged before this building was promoted.") : t("No outreach logged yet. Your first call or visit will show up here.")}
      </p>
    );
  }
  return (
    <div className="space-y-2">
      <ul className="space-y-2">
        {attempts.map((a) => (
          <li key={a.id} className="rounded-lg border border-border p-2.5 text-sm">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <p className="font-medium">
                  {channelLabel(a.channel, t)} · {outcomeLabel(a.outcome, t)}
                </p>
                <p className="text-xs text-muted-foreground">{fmtBaku(a.occurredAt, "dateTime", t.locale)}</p>
              </div>
              {!readOnly && (
                <button
                  type="button"
                  className="shrink-0 text-xs text-muted-foreground underline underline-offset-2 hover:text-destructive"
                  onClick={() => remove(a)}
                  aria-label={t("Remove {channel} on {date}", { channel: channelLabel(a.channel, t), date: fmtBaku(a.occurredAt, "dateTime", t.locale) })}
                >
                  {t("Remove")}
                </button>
              )}
            </div>
            {a.note && <p className="mt-1 break-words text-xs">{a.note}</p>}
          </li>
        ))}
      </ul>
      {attempts.length !== row.attemptCount && (
        <p className="text-xs text-muted-foreground">
          {t("Showing {shown} of {total} logged attempts.", { shown: attempts.length, total: row.attemptCount })}
        </p>
      )}
      {error && (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}

export function ProspectPanel({
  row,
  nowIso,
  onClose,
  onPatch,
  onAttemptLogged,
  onAttemptRemoved,
  onDeleted,
  onPromote,
}: {
  row: ProspectRow | null;
  nowIso: string;
  onClose(): void;
  onPatch(id: string, patch: Partial<ProspectRow>): void;
  onAttemptLogged(id: string, attempt: ProspectAttempt): void;
  onAttemptRemoved(id: string, attemptId: string): void;
  onDeleted(id: string): void;
  onPromote(id: string): void;
}) {
  const t = useT();
  const [confirmDelete, setConfirmDelete] = React.useState(false);
  const [deleteError, setDeleteError] = React.useState<string | null>(null);

  // A different row starts with a clean delete confirmation.
  React.useEffect(() => {
    setConfirmDelete(false);
    setDeleteError(null);
  }, [row?.id]);

  async function handleDelete() {
    if (!row) return;
    const res = await api("DELETE", `/api/prospects/${row.id}`);
    if (!res.ok) {
      setDeleteError(failureMessage(t, res, "Couldn't delete this building. Please try again."));
      return;
    }
    onDeleted(row.id);
  }

  const promoted = !!row?.promotedLeadId;

  return (
    <Sheet open={!!row} onOpenChange={(open) => !open && onClose()}>
      <SheetContent>
        {row && (
          <>
            <SheetHeader>
              <SheetTitle>{row.buildingName}</SheetTitle>
              <SheetDescription>
                {t("in {area}", { area: row.area })}
                {promoted && row.promotedLeadId && (
                  <>
                    {" "}
                    · {t("Promoted")} →{" "}
                    <Link href={`/crm/${row.promotedLeadId}`} className="underline underline-offset-2">
                      {t("Open lead")}
                    </Link>
                  </>
                )}
              </SheetDescription>
              <WarningCallout warnings={row.warnings} />
            </SheetHeader>

            <section aria-labelledby="prospect-details-h" className="space-y-3">
              <h3 id="prospect-details-h" className="text-sm font-semibold">
                {t("Details")}
              </h3>
              {promoted ? (
                <ReadOnlyDetails row={row} />
              ) : (
                <DetailsForm key={row.id} row={row} onSaved={(patch) => onPatch(row.id, patch)} />
              )}
            </section>

            <section aria-labelledby="prospect-outreach-h" className="space-y-3">
              <h3 id="prospect-outreach-h" className="text-sm font-semibold">
                {t("Outreach")}
              </h3>
              {!promoted && (
                <OutreachForm
                  key={row.id}
                  prospectId={row.id}
                  nowIso={nowIso}
                  onLogged={(a) => onAttemptLogged(row.id, a)}
                />
              )}
              <History row={row} readOnly={promoted} onRemoved={(aid) => onAttemptRemoved(row.id, aid)} />
            </section>

            {!promoted && (
              <div className="mt-auto space-y-2 border-t border-border pt-3">
                <Button type="button" className="w-full" onClick={() => onPromote(row.id)}>
                  {t("Move to Contacted")}
                </Button>
                {confirmDelete ? (
                  <div className="flex items-center gap-2">
                    <Button type="button" variant="destructive" size="sm" onClick={handleDelete}>
                      {t("Delete building")}
                    </Button>
                    <Button type="button" variant="ghost" size="sm" onClick={() => setConfirmDelete(false)}>
                      {t("Keep it")}
                    </Button>
                  </div>
                ) : (
                  <Button type="button" variant="ghost" size="sm" onClick={() => setConfirmDelete(true)}>
                    {t("Delete…")}
                  </Button>
                )}
                {deleteError && (
                  <p role="alert" className="text-xs text-destructive">
                    {deleteError}
                  </p>
                )}
              </div>
            )}
          </>
        )}
      </SheetContent>
    </Sheet>
  );
}
