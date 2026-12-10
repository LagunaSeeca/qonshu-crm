"use client";

// THE CONTACT GATE, in one module, because exactly one rule is being mirrored in three places.
//
// THE SERVER RULE (src/lib/tenant/leads.ts, `stageDemandsContact`): a stage with
// `requiresContact` will not hold a lead whose contact name or phone is blank, and a move that
// would put one there is refused BEFORE any write with 400
// `{ error: "contact_required", message, fields: [...] }`. LOST is exempt — a lead you never
// reached is exactly the one you lose.
//
// WHY THE CLIENT ASKS FIRST ANYWAY. The order of the two dialogs is the whole point: a drag into
// "Qualified" that fails *after* the salesperson has typed a follow-up title and picked a date is
// the worst possible ordering, because the thing they must fix is not the thing they were asked
// about. So the board and the lead page both check the flag themselves and collect the contact
// BEFORE the next-activity dialog opens.
//
// THE SERVER IS STILL THE AUTHORITY. `requiresContact` travels to the browser with the stage list
// and can be stale (an admin ticks the box while a board is open). When the refusal comes back
// anyway, `parseContactRefusal` turns it back into the SAME dialog, with the server's own message
// and its `fields` mapped onto the inputs — so a stale client degrades into one extra step, never
// into a dead end.

import React from "react";
import { AlertTriangle } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useT } from "@/lib/i18n/client";
import { createTranslator, type MessageKey, type Translator } from "@/lib/i18n/core";
import { serverText } from "@/lib/i18n/server-text";

/** The two fields a `requiresContact` stage demands. Mirrors `ContactField` in leads.ts. */
export type ContactField = "contactName" | "phone";

export const CONTACT_FIELD_LABELS: Record<ContactField, MessageKey> = {
  contactName: "Contact name",
  phone: "Phone",
};

/** Only what the gate reads off a stage, so a board Stage and a detail Stage both fit. */
export type GateStage = { name: string; type: string; requiresContact?: boolean };
/** Only what the gate reads off a lead. `contactName` is NULLABLE, like the column. */
export type GateLead = { contactName?: string | null; phone?: string | null };

function blank(value?: string | null): boolean {
  return !value || value.trim() === "";
}

/** Which demanded fields this lead is currently missing, in field order. */
export function missingContactFields(lead: GateLead): ContactField[] {
  const out: ContactField[] = [];
  if (blank(lead.contactName)) out.push("contactName");
  if (blank(lead.phone)) out.push("phone");
  return out;
}

/**
 * Does this stage demand contact details? Mirrors `stageDemandsContact` in leads.ts branch for
 * branch — including the LOST exemption, which is the part that is easy to forget and would
 * otherwise put a dialog in front of every lost lead.
 */
export function stageDemandsContact(stage: Pick<GateStage, "type" | "requiresContact">): boolean {
  return !!stage.requiresContact && stage.type !== "LOST";
}

/**
 * Should the contact dialog open before this move?
 *
 * `canEdit` is part of the question: a colleague looking at someone else's lead cannot fix its
 * contact details, so putting the form in front of them would be a dead end. They never reach a
 * move either — the board does not make their cards draggable.
 */
export function needsContactGate(
  stage: Pick<GateStage, "type" | "requiresContact">,
  lead: GateLead,
  canEdit = true,
): boolean {
  return canEdit && stageDemandsContact(stage) && missingContactFields(lead).length > 0;
}

/** Is this lead grandfathered — sitting in a stage that demands contact, with none on file? */
export function isMissingContact(
  stage: Pick<GateStage, "type" | "requiresContact"> | undefined,
  lead: GateLead,
): boolean {
  return !!stage && stageDemandsContact(stage) && missingContactFields(lead).length > 0;
}

const CONTACT_FIELDS: readonly ContactField[] = ["contactName", "phone"];

function isContactField(value: unknown): value is ContactField {
  return typeof value === "string" && (CONTACT_FIELDS as readonly string[]).includes(value);
}

/**
 * A 400 `contact_required` body, read back into the dialog's own shape. Returns null for anything
 * else, so callers can keep their existing 409 / generic branches unchanged.
 *
 * Unknown entries in `fields` are dropped rather than trusted: the array drives which INPUT gets
 * the error, and an unrecognised name has no input to land on.
 */
export function parseContactRefusal(
  status: number,
  body: unknown,
  t: Translator = createTranslator("en"),
): { message: string; fields: ContactField[] } | null {
  if (status !== 400) return null;
  const b = body as { error?: unknown; message?: unknown; fields?: unknown } | null;
  if (!b || b.error !== "contact_required") return null;
  const fields = Array.isArray(b.fields) ? b.fields.filter(isContactField) : [];
  return {
    message: serverText(t, b.message, t("This stage needs the contact's name and phone number.")),
    fields,
  };
}

/** "Missing contact name", "Missing contact name and phone" — for the badge's `title`. */
export function missingContactTitle(fields: ContactField[], t: Translator = createTranslator("en")): string {
  const names = fields.map((f) => t(CONTACT_FIELD_LABELS[f]).toLowerCase());
  const list =
    names.length > 1 ? t("{first} and {last}", { first: names.slice(0, -1).join(", "), last: names[names.length - 1] }) : names[0];
  return t("This stage requires contact details — missing {list}.", { list: list ?? t("contact details") });
}

/**
 * The grandfathered-lead marker. Amber, because it is a thing to fix and not a thing that failed,
 * and it always carries the WORD so colour is never the only signal. `title` names the field, so
 * the badge answers "which bit?" without opening the lead.
 */
export function MissingContactBadge({ fields, className }: { fields: ContactField[]; className?: string }) {
  const t = useT();
  if (fields.length === 0) return null;
  const title = missingContactTitle(fields, t);
  return (
    <Badge
      variant="outline"
      title={title}
      aria-label={title}
      className={[
        "gap-1 text-amber-700 border-amber-300 bg-amber-50",
        "dark:text-amber-400 dark:border-amber-700 dark:bg-amber-950",
        "text-[11px] font-medium",
        className ?? "",
      ].join(" ")}
    >
      <AlertTriangle className="size-3 shrink-0" aria-hidden />
      {t("Missing contact")}
    </Badge>
  );
}

export type ContactPayload = { contactName: string; phone: string; email: string | null };

export type ContactErrors = Partial<Record<"contactName" | "phone", string>>;

/** Validate the two demanded fields. Pure, so the rule is testable without a DOM. */
export function buildContact(fields: { contactName: string; phone: string; email: string }):
  | { ok: true; value: ContactPayload }
  | { ok: false; errors: ContactErrors } {
  const errors: ContactErrors = {};
  const contactName = fields.contactName.trim();
  const phone = fields.phone.trim();
  if (!contactName) errors.contactName = "Who is the contact at this building?";
  if (!phone) errors.phone = "A phone number is required for this stage.";
  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return { ok: true, value: { contactName, phone, email: fields.email.trim() || null } };
}

export interface ContactDialogProps {
  open: boolean;
  /**
   * The stage this is being collected FOR. Present when a move triggered the dialog, absent when
   * the owner opened it from the "Missing contact" badge on a lead that is already in the stage.
   */
  stageName?: string | null;
  lead: GateLead;
  submitting: boolean;
  /** A server refusal, rendered verbatim: only the server knows which stage demanded what. */
  error?: string | null;
  /** The refusal's `fields`, mapped onto the inputs. */
  errorFields?: ContactField[];
  onCancel(): void;
  onConfirm(contact: ContactPayload): void;
}

export function ContactDialog({
  open,
  stageName,
  lead,
  submitting,
  error,
  errorFields = [],
  onCancel,
  onConfirm,
}: ContactDialogProps) {
  const t = useT();
  // Seeded from whatever IS on file: usually one of the two is already filled, and retyping it
  // would be the dialog's own fault.
  const [contactName, setContactName] = React.useState(lead.contactName ?? "");
  const [phone, setPhone] = React.useState(lead.phone ?? "");
  const [email, setEmail] = React.useState("");
  const [errors, setErrors] = React.useState<ContactErrors>({});

  // The server's `fields` become field errors, and they must not outlive the next submit — so they
  // are merged at render rather than pushed into state.
  const shown: ContactErrors = { ...errors };
  for (const f of errorFields) {
    shown[f] ??= "Required to enter this stage.";
  }

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (submitting) return;
    const result = buildContact({ contactName, phone, email });
    if (!result.ok) {
      setErrors(result.errors);
      return;
    }
    setErrors({});
    onConfirm(result.value);
  }

  return (
    <Dialog
      open={open}
      // Controlled and never closed from inside, so the dialog cannot be dismissed mid-request and
      // Esc / outside click route through the caller's cancel (which also clears the ghost card).
      onOpenChange={(next) => {
        if (next || submitting) return;
        onCancel();
      }}
      disablePointerDismissal={submitting}
    >
      <DialogContent showCloseButton={!submitting} className="sm:max-w-md">
        {/* noValidate: the browser's own bubble would fire first and suppress this submit handler,
            making every message below dead code. One validator, one wording. */}
        <form onSubmit={handleSubmit} noValidate className="grid gap-4">
          <DialogHeader>
            <DialogTitle>{t("Add contact details")}</DialogTitle>
            <DialogDescription>
              {stageName
                ? t("{stage} needs a contact name and a phone number before a lead can sit there.", { stage: stageName })
                : t("This stage needs a contact name and a phone number.")}
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-1.5">
            <Label htmlFor="gate-contact-name">
              {t("Contact name")} <span className="text-destructive">*</span>
            </Label>
            <Input
              id="gate-contact-name"
              value={contactName}
              disabled={submitting}
              aria-invalid={!!shown.contactName}
              aria-describedby={shown.contactName ? "gate-contact-name-error" : undefined}
              onChange={(e) => setContactName(e.target.value)}
            />
            {shown.contactName && (
              <p id="gate-contact-name-error" className="text-xs text-destructive">{t.dyn(shown.contactName)}</p>
            )}
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="gate-contact-phone">
              {t("Phone")} <span className="text-destructive">*</span>
            </Label>
            <Input
              id="gate-contact-phone"
              value={phone}
              disabled={submitting}
              aria-invalid={!!shown.phone}
              aria-describedby={shown.phone ? "gate-contact-phone-error" : undefined}
              onChange={(e) => setPhone(e.target.value)}
            />
            {shown.phone && (
              <p id="gate-contact-phone-error" className="text-xs text-destructive">{t.dyn(shown.phone)}</p>
            )}
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="gate-contact-email">{t("Email (optional)")}</Label>
            <Input
              id="gate-contact-email"
              type="email"
              value={email}
              disabled={submitting}
              onChange={(e) => setEmail(e.target.value)}
            />
          </div>

          {/* Inline, never a toast: the typed values stay on screen and stay editable. */}
          {error && <p role="alert" className="text-xs text-destructive">{error}</p>}

          <DialogFooter>
            <Button type="button" variant="outline" disabled={submitting} onClick={onCancel}>
              {t("Cancel")}
            </Button>
            {/* Never disabled: a dead submit button is indistinguishable from a broken one. */}
            <Button type="submit">{submitting ? t("Saving…") : t("Save and continue")}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
