"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { CalendarPlus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
  DialogFooter,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { bakuToInstant, bakuToday } from "@/lib/baku-time";
import { useT } from "@/lib/i18n/client";
import type { MessageKey, Translator } from "@/lib/i18n/core";
import { serverText } from "@/lib/i18n/server-text";

type LeadOption = { id: string; title: string };
type AccountOption = { id: string; name: string };

// THREE EXCLUSIVE TARGETS, one form. The segmented control is plain `aria-pressed` buttons (the
// Dashboard period group's pattern) rather than `Tabs`: these are not panels of a document, they
// are one choice that changes which fields below are required, and a tablist would promise
// arrow-key panel navigation this is not.
type Mode = "LEAD" | "ACCOUNT" | "NONE";
const MODES: readonly { key: Mode; label: MessageKey }[] = [
  { key: "LEAD", label: "Lead" },
  { key: "ACCOUNT", label: "Building" },
  { key: "NONE", label: "No building" },
];

// "Meeting" is right for the three modes that have someone on the other side of it; a block of
// one's own time is not a meeting and gets an empty title with a placeholder instead.
const defaultTitle = (m: Mode, t: Translator) => (m === "NONE" ? "" : t("Meeting"));

const FORM_ID = "work-plan-entry-form";

// THE 403 IS A REAL ANSWER, NOT A GLITCH. "No building" creates work that needs
// an owning team, and a session with no team of its own (the production owner signs in AS the
// super admin) is refused fail-closed by the API. Flattened into "Please try again." that produced
// a retry loop with no explanation, so it is explained instead — using the server's own `message`
// when it sends one, and this per-mode wording when it does not.
const FORBIDDEN_FALLBACK: Record<Mode, MessageKey> = {
  LEAD: "You don't have permission to plan against that lead.",
  ACCOUNT: "You don't have permission to plan against that building.",
  NONE:
    "Your own time still has to belong to a team, and your session has none — a super admin must name the owner explicitly. Plan against an existing lead or building, or sign in as the person who will do the work.",
};

type Errors = Partial<Record<
  "leadId" | "accountId" | "title" | "date" | "from" | "to",
  string
>>;

function FieldError({ id, message }: { id: string; message?: string }) {
  if (!message) return null;
  return (
    <p id={id} className="text-xs text-destructive">
      {message}
    </p>
  );
}

export function PlanEntry({
  leads,
  accounts,
  openOnMount = false,
}: {
  leads: LeadOption[];
  accounts: AccountOption[];
  // `?plan=1` arrives from the Dashboard's empty state. Read once, as the initial state of `open`,
  // so a `router.refresh()` after a save does not re-open the dialog.
  openOnMount?: boolean;
}) {
  const t = useT();
  const router = useRouter();
  const [open, setOpen] = useState(openOnMount);

  // base-ui's Select renders the SELECTED LABEL from this map, not from the chosen SelectItem's
  // children. Without `items` the trigger shows the raw value (or nothing at all).
  const leadItems = Object.fromEntries(leads.map((l) => [l.id, l.title]));
  const accountItems = Object.fromEntries(accounts.map((a) => [a.id, a.name]));

  const [mode, setMode] = useState<Mode>("LEAD");
  const [leadId, setLeadId] = useState("");
  const [accountId, setAccountId] = useState("");
  const [title, setTitle] = useState(() => defaultTitle("LEAD", t));
  const [date, setDate] = useState(() => bakuToday());
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [notes, setNotes] = useState("");
  const [errors, setErrors] = useState<Errors>({});
  // A refusal that belongs to the whole form rather than to one field — the 403 above. Kept on
  // screen next to the submit button, not toasted away: the person has to change WHAT they are
  // planning against, with the typed values still in front of them.
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const today = bakuToday();
  const pastDate = date !== "" && date < today;

  function validate(): Errors {
    const e: Errors = {};
    if (mode === "LEAD" && !leadId) e.leadId = t("Select a lead.");
    if (mode === "ACCOUNT" && !accountId) e.accountId = t("Select a building.");
    const trimmed = title.trim();
    if (!trimmed) e.title = t("Title is required.");
    else if (trimmed.length > 120) e.title = t("Title must be 120 characters or fewer.");
    if (!date) e.date = t("Date is required.");
    if (!from) e.from = t("Start time is required.");
    if (!to) e.to = t("End time is required.");
    // Same date, no overnight: the API models one time box with one `dueAt`, and "23:00 to 01:00"
    // would otherwise be sent as an end BEFORE the start.
    else if (from && to <= from) e.to = t("End must be after start.");
    return e;
  }

  // Validate on blur as well as on submit, but never disable the submit button: a disabled button
  // gives no reason, and the reason is the whole point.
  function revalidate(field: keyof Errors) {
    const e = validate();
    setErrors((prev) => ({ ...prev, [field]: e[field] }));
  }

  function changeMode(next: Mode) {
    if (next === mode) return;
    // The title follows the mode only while it is still the mode's default, so a typed title is
    // never thrown away.
    setTitle((cur) => (cur === defaultTitle(mode, t) ? defaultTitle(next, t) : cur));
    setMode(next);
    setSaveError(null);
    setErrors({});
  }

  function reset() {
    setMode("LEAD");
    setLeadId("");
    setAccountId("");
    setTitle(defaultTitle("LEAD", t));
    setDate(bakuToday());
    setFrom("");
    setTo("");
    setNotes("");
    setErrors({});
    setSaveError(null);
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const found = validate();
    setErrors(found);
    if (Object.keys(found).length > 0) return;

    setSaving(true);
    setSaveError(null);
    try {
      const body = {
        mode,
        leadId: mode === "LEAD" ? leadId : undefined,
        accountId: mode === "ACCOUNT" ? accountId : undefined,
        // A block of one's own time is a dated to-do, not a meeting; the other two modes put
        // someone in a room. Both carry a start and an end either way.
        kind: mode === "NONE" ? "TASK" : "MEETING",
        title: title.trim(),
        // NEVER `new Date(date)`: that reads the picker's value as UTC midnight and books every
        // plan four hours early. bakuToInstant reads it as Baku wall clock.
        startAt: bakuToInstant(date, from),
        dueAt: bakuToInstant(date, to),
        notes: notes.trim() || undefined,
      };

      const res = await fetch("/api/work/plan", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });

      if (res.status === 409) {
        // The per-caller message from building-claim.ts, rendered VERBATIM. It is deliberately
        // narrow (holder name and team, no record id, no link) because the holder is out of this
        // person's scope, so it is not parsed, extended or linkified here.
        const data = await res.json().catch(() => null);
        toast.error(serverText(t, data?.message, t("This building is already being worked by another team.")));
        return;
      }
      if (!res.ok) {
        // The server's own wording wins whenever it sends one; `errorResponse` does not attach a
        // message to every class, hence the per-mode fallback.
        const body = await res.json().catch(() => null);
        if (res.status === 403) {
          setSaveError(serverText(t, body?.message, t(FORBIDDEN_FALLBACK[mode])));
          return;
        }
        toast.error(serverText(t, body?.message, t("Failed to save the plan. Please try again.")));
        return;
      }

      toast.success(t("Planned."));
      reset();
      setOpen(false);
      router.refresh();
    } catch {
      toast.error(t("Failed to save the plan. Please try again."));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger
        render={
          <Button size="sm">
            <CalendarPlus className="h-4 w-4 mr-1.5" />
            {t("Plan")}
          </Button>
        }
      />
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t("Plan time")}</DialogTitle>
        </DialogHeader>
        <form onSubmit={submit} id={FORM_ID} noValidate className="space-y-4 pt-2">
          <div className="space-y-1.5">
            <span className="text-sm font-medium">{t("Plan against")}</span>
            <div role="group" aria-label={t("Plan against")} className="flex flex-wrap items-center gap-1">
              {MODES.map((m) => {
                const active = mode === m.key;
                return (
                  <Button
                    key={m.key}
                    type="button"
                    size="sm"
                    variant={active ? "default" : "outline"}
                    aria-pressed={active}
                    onClick={() => changeMode(m.key)}
                  >
                    {t(m.label)}
                  </Button>
                );
              })}
            </div>
          </div>

          {mode === "LEAD" && (
            <div className="space-y-1.5">
              <Label htmlFor="pe-lead">
                {t("Lead")} <span className="text-destructive">*</span>
              </Label>
              <Select
                items={leadItems}
                value={leadId}
                onValueChange={(v) => {
                  setLeadId(v ?? "");
                  setErrors((p) => ({ ...p, leadId: undefined }));
                }}
              >
                <SelectTrigger id="pe-lead" className="w-full" aria-invalid={!!errors.leadId}>
                  <SelectValue placeholder={t("Select a lead")} />
                </SelectTrigger>
                <SelectContent>
                  {leads.map((l) => (
                    <SelectItem key={l.id} value={l.id}>{l.title}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <FieldError id="pe-lead-error" message={errors.leadId} />
            </div>
          )}

          {mode === "ACCOUNT" && (
            <div className="space-y-1.5">
              <Label htmlFor="pe-account">
                {t("Building")} <span className="text-destructive">*</span>
              </Label>
              <Select
                items={accountItems}
                value={accountId}
                onValueChange={(v) => {
                  setAccountId(v ?? "");
                  setErrors((p) => ({ ...p, accountId: undefined }));
                }}
              >
                <SelectTrigger id="pe-account" className="w-full" aria-invalid={!!errors.accountId}>
                  <SelectValue placeholder={t("Select a building")} />
                </SelectTrigger>
                <SelectContent>
                  {accounts.map((a) => (
                    <SelectItem key={a.id} value={a.id}>{a.name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <FieldError id="pe-account-error" message={errors.accountId} />
            </div>
          )}

          <div className="space-y-1.5">
            <Label htmlFor="pe-title">
              {t("Title")} <span className="text-destructive">*</span>
            </Label>
            <Input
              id="pe-title"
              maxLength={120}
              placeholder={mode === "NONE" ? t("e.g. Office day") : t("Meeting")}
              value={title}
              aria-invalid={!!errors.title}
              onChange={(e) => {
                setTitle(e.target.value);
                setErrors((p) => ({ ...p, title: undefined }));
              }}
              onBlur={() => revalidate("title")}
            />
            <FieldError id="pe-title-error" message={errors.title} />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="pe-date">
              {t("Date")} <span className="text-destructive">*</span>
            </Label>
            <Input
              id="pe-date"
              type="date"
              value={date}
              aria-invalid={!!errors.date}
              onChange={(e) => {
                setDate(e.target.value);
                setErrors((p) => ({ ...p, date: undefined }));
              }}
              onBlur={() => revalidate("date")}
            />
            <FieldError id="pe-date-error" message={errors.date} />
            {/* A past date is ALLOWED — logging something that already happened is normal — but
                say what it will look like afterwards rather than letting it surprise them. */}
            {pastDate && !errors.date && (
              <p className="text-xs text-muted-foreground">
                {t("This date is in the past — it will show as overdue.")}
              </p>
            )}
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="pe-from">
                {t("From")} <span className="text-destructive">*</span>
              </Label>
              <Input
                id="pe-from"
                type="time"
                value={from}
                aria-invalid={!!errors.from}
                onChange={(e) => {
                  setFrom(e.target.value);
                  setErrors((p) => ({ ...p, from: undefined }));
                }}
                onBlur={() => revalidate("from")}
              />
              <FieldError id="pe-from-error" message={errors.from} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="pe-to">
                {t("To")} <span className="text-destructive">*</span>
              </Label>
              <Input
                id="pe-to"
                type="time"
                value={to}
                aria-invalid={!!errors.to}
                onChange={(e) => {
                  setTo(e.target.value);
                  setErrors((p) => ({ ...p, to: undefined }));
                }}
                onBlur={() => revalidate("to")}
              />
              <FieldError id="pe-to-error" message={errors.to} />
            </div>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="pe-notes">{t("Notes")}</Label>
            <Textarea
              id="pe-notes"
              maxLength={2000}
              placeholder={t("Optional")}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
            />
          </div>
          {saveError && (
            <p role="alert" className="text-xs text-destructive">
              {saveError}
            </p>
          )}
        </form>
        <DialogFooter className="pt-2">
          <Button variant="outline" type="button" onClick={() => setOpen(false)} disabled={saving}>
            {t("Cancel")}
          </Button>
          <Button type="submit" form={FORM_ID} disabled={saving}>
            {saving ? t("Saving…") : t("Plan")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
