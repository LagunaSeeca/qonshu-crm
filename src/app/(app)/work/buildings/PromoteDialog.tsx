"use client";

// PROMOTE: the one irreversible thing on this page.
//
// A prospect becomes a real lead, which means it takes a slot in the pipeline, claims the building
// and acquires an owner. Two consequences shape this dialog:
//
// 1. CONTACT NAME AND PHONE ARE REQUIRED. A lead nobody can ring is not a lead, and the server
//    refuses one (400 `contact_required`). Asking here, with the values pre-filled and editable, is
//    the difference between "fix it in two seconds" and "read an error, close the dialog, open the
//    panel, save, come back".
// 2. A STRONG WARNING NEEDS A DELIBERATE CONFIRM. Duplicate PROSPECT listings are allowed by
//    design, so a PROSPECT-only warning gets the callout and nothing more. But promoting a building
//    that is already somebody's LEAD or ACCOUNT is the moment the duplication stops being free, so
//    that case repeats the callout and gates the submit on a checkbox. It is still never blocked.
//
// The submit button is never disabled: an unchecked box or a missing phone produces an inline
// message that says which field, not a dead button that says nothing.

import * as React from "react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { bakuToday } from "@/lib/baku-time";
import { useT } from "@/lib/i18n/client";
import {
  DEFAULT_NEXT_ACTIVITY_KIND,
  buildNextActivity,
  defaultNextActivityDate,
  kindSpec,
  type NextActivityErrors,
  type NextActivityFields,
  type NextActivityPayload,
} from "../../crm/NextActivityDialog";
import { PromoteNextActivityFields } from "./PromoteNextActivityFields";
import { WarningCallout } from "./Warnings";
import { hasStrongWarning, type ProspectRow } from "./types";

export type PromotePayload = {
  /**
   * The prospect fields the dialog may have corrected. Sent as `PATCH /api/prospects/[id]` BEFORE
   * the promote, because the promote body carries only `nextActivity` — so a phone typed here has
   * to be saved on the prospect first or the server's own `contact_required` check sees the old,
   * empty value.
   */
  details: { contactName: string; phone: string; email: string | null };
  /** The lead's title. See the note on the POST in BuildingsTab: additive to the contract. */
  title: string;
  nextActivity: NextActivityPayload;
};

export type PromoteFieldErrors = Partial<Record<"contactName" | "phone" | "email" | "title", string>>;

export function PromoteDialog({
  row,
  open,
  submitting,
  error,
  serverFieldErrors,
  nowIso,
  onCancel,
  onConfirm,
}: {
  row: ProspectRow;
  open: boolean;
  submitting: boolean;
  /** A server refusal, rendered verbatim and inline. The dialog stays open. */
  error?: string | null;
  /** `fields` from a 400 `contact_required`, mapped onto the inputs they name. */
  serverFieldErrors?: PromoteFieldErrors;
  nowIso: string;
  onCancel(): void;
  onConfirm(payload: PromotePayload): void;
}) {
  const t = useT();
  const now = React.useMemo(() => new Date(nowIso), [nowIso]);
  const today = React.useMemo(() => bakuToday(now), [now]);

  const [title, setTitle] = React.useState(row.buildingName);
  const [contactName, setContactName] = React.useState(row.contactName ?? "");
  const [phone, setPhone] = React.useState(row.phone ?? "");
  const [email, setEmail] = React.useState(row.email ?? "");
  const [activity, setActivity] = React.useState<NextActivityFields>(() => ({
    kind: DEFAULT_NEXT_ACTIVITY_KIND,
    title: t.dyn(kindSpec(DEFAULT_NEXT_ACTIVITY_KIND).defaultTitle),
    date: defaultNextActivityDate(now),
    time: "10:00",
    endTime: "",
  }));
  const [confirmed, setConfirmed] = React.useState(false);
  const [fieldErrors, setFieldErrors] = React.useState<PromoteFieldErrors>({});
  const [activityErrors, setActivityErrors] = React.useState<NextActivityErrors>({});
  const [confirmError, setConfirmError] = React.useState<string | null>(null);

  const needsConfirm = hasStrongWarning(row.warnings);
  // The server's field messages win while they are fresh: they describe the request that just
  // failed, and the local ones only appear again on the next submit.
  const shownFieldErrors = { ...serverFieldErrors, ...fieldErrors };

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (submitting) return;

    const errors: PromoteFieldErrors = {};
    if (!title.trim()) errors.title = t("Give the lead a title.");
    if (!contactName.trim()) errors.contactName = t("A lead needs a contact name.");
    if (!phone.trim()) errors.phone = t("A lead needs a phone number.");

    // The clock is read at SUBMIT, not at mount: the dialog can sit open while the chosen time
    // passes.
    const built = buildNextActivity(activity, today, new Date());

    const missingConfirm = needsConfirm && !confirmed;
    setFieldErrors(errors);
    setActivityErrors(built.ok ? {} : built.errors);
    setConfirmError(missingConfirm ? t("Tick the box to confirm you have checked with them.") : null);

    if (Object.keys(errors).length > 0 || !built.ok || missingConfirm) return;

    onConfirm({
      details: { contactName: contactName.trim(), phone: phone.trim(), email: email.trim() || null },
      title: title.trim(),
      nextActivity: built.value,
    });
  }

  return (
    <Dialog
      open={open}
      // Never closed from inside, so the dialog cannot vanish under a failed request and take the
      // typed values with it. Esc and an outside click route through the caller's cancel.
      onOpenChange={(next) => {
        if (next || submitting) return;
        onCancel();
      }}
      disablePointerDismissal={submitting}
    >
      <DialogContent showCloseButton={!submitting} className="sm:max-w-md">
        {/* noValidate + one validator: the browser's own bubble fires first otherwise and the
            messages above never appear. */}
        <form onSubmit={handleSubmit} noValidate className="grid gap-4">
          <DialogHeader>
            <DialogTitle>{t("Move to Contacted")}</DialogTitle>
            <DialogDescription>
              {t("{name} will appear in the CRM at the Contacted stage. Contact name and phone are required.", { name: row.buildingName })}
            </DialogDescription>
          </DialogHeader>

          {/* Repeated here for the two strong kinds only — see the note at the top of the file. */}
          {needsConfirm && <WarningCallout warnings={row.warnings} />}

          <div className="space-y-1.5">
            <Label htmlFor="promote-title">{t("Lead title")}</Label>
            <Input
              id="promote-title"
              value={title}
              maxLength={160}
              disabled={submitting}
              aria-invalid={!!shownFieldErrors.title}
              aria-describedby={shownFieldErrors.title ? "promote-title-error" : undefined}
              onChange={(e) => setTitle(e.target.value)}
            />
            {shownFieldErrors.title && (
              <p id="promote-title-error" className="text-xs text-destructive">
                {shownFieldErrors.title}
              </p>
            )}
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="promote-contact">{t("Contact name")} <span className="text-destructive">*</span></Label>
              <Input
                id="promote-contact"
                value={contactName}
                disabled={submitting}
                aria-invalid={!!shownFieldErrors.contactName}
                aria-describedby={shownFieldErrors.contactName ? "promote-contact-error" : undefined}
                onChange={(e) => setContactName(e.target.value)}
              />
              {shownFieldErrors.contactName && (
                <p id="promote-contact-error" className="text-xs text-destructive">
                  {shownFieldErrors.contactName}
                </p>
              )}
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="promote-phone">{t("Phone")} <span className="text-destructive">*</span></Label>
              <Input
                id="promote-phone"
                type="tel"
                value={phone}
                disabled={submitting}
                aria-invalid={!!shownFieldErrors.phone}
                aria-describedby={shownFieldErrors.phone ? "promote-phone-error" : undefined}
                onChange={(e) => setPhone(e.target.value)}
              />
              {shownFieldErrors.phone && (
                <p id="promote-phone-error" className="text-xs text-destructive">
                  {shownFieldErrors.phone}
                </p>
              )}
            </div>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="promote-email">{t("Email (optional)")}</Label>
            <Input
              id="promote-email"
              type="email"
              value={email}
              disabled={submitting}
              onChange={(e) => setEmail(e.target.value)}
            />
          </div>

          <PromoteNextActivityFields
            fields={activity}
            errors={activityErrors}
            disabled={submitting}
            today={today}
            onChange={setActivity}
          />

          {needsConfirm && (
            <div className="space-y-1.5">
              <label htmlFor="promote-confirm" className="flex items-start gap-2 text-xs">
                <input
                  id="promote-confirm"
                  type="checkbox"
                  className="mt-0.5 size-3.5 shrink-0 accent-primary"
                  checked={confirmed}
                  disabled={submitting}
                  aria-invalid={!!confirmError}
                  aria-describedby={confirmError ? "promote-confirm-error" : undefined}
                  onChange={(e) => setConfirmed(e.target.checked)}
                />
                <span>{t("I have checked with the other owner and this is still mine to take.")}</span>
              </label>
              {confirmError && (
                <p id="promote-confirm-error" className="text-xs text-destructive">
                  {confirmError}
                </p>
              )}
            </div>
          )}

          {/* Server refusals land here, never in a toast: 409 `building_claimed` in particular is
              information the viewer has to read and act on, and a toast outlives neither. */}
          {error && (
            <p role="alert" className="text-xs text-destructive">
              {error}
            </p>
          )}

          <DialogFooter>
            <Button type="button" variant="outline" disabled={submitting} onClick={onCancel}>
              {t("Cancel")}
            </Button>
            <Button type="submit">{submitting ? t("Saving…") : t("Move to Contacted")}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
