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

type LeadOption = { id: string; title: string };
type AccountOption = { id: string; name: string };

// FOUR EXCLUSIVE TARGETS, one form. The segmented control is plain `aria-pressed` buttons (the
// Dashboard period group's pattern) rather than `Tabs`: these are not panels of a document, they
// are one choice that changes which fields below are required, and a tablist would promise
// arrow-key panel navigation this is not.
type Mode = "LEAD" | "ACCOUNT" | "NEW_BUILDING" | "NONE";
const MODES: readonly { key: Mode; label: string }[] = [
  { key: "LEAD", label: "Lead" },
  { key: "ACCOUNT", label: "Building" },
  { key: "NEW_BUILDING", label: "New building" },
  { key: "NONE", label: "No building" },
];

// "Meeting" is right for the three modes that have someone on the other side of it; a block of
// one's own time is not a meeting and gets an empty title with a placeholder instead.
const defaultTitle = (m: Mode) => (m === "NONE" ? "" : "Meeting");

const FORM_ID = "work-plan-entry-form";

// THE 403 IS A REAL ANSWER, NOT A GLITCH. "New building" and "No building" create work that needs
// an owning team, and a session with no team of its own (the production owner signs in AS the
// super admin) is refused fail-closed by the API. Flattened into "Please try again." that produced
// a retry loop with no explanation, so it is explained instead — using the server's own `message`
// when it sends one, and this per-mode wording when it does not.
const FORBIDDEN_FALLBACK: Record<Mode, string> = {
  LEAD: "You don't have permission to plan against that lead.",
  ACCOUNT: "You don't have permission to plan against that building.",
  NEW_BUILDING:
    "This needs an owning team and your session has none — a super admin must name the owner explicitly. Plan against an existing lead or building, or sign in as the person who will do the work.",
  NONE:
    "Your own time still has to belong to a team, and your session has none — a super admin must name the owner explicitly. Plan against an existing lead or building, or sign in as the person who will do the work.",
};

type Errors = Partial<Record<
  "leadId" | "accountId" | "buildingName" | "contactName" | "title" | "date" | "from" | "to",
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
  const router = useRouter();
  const [open, setOpen] = useState(openOnMount);

  // base-ui's Select renders the SELECTED LABEL from this map, not from the chosen SelectItem's
  // children. Without `items` the trigger shows the raw value (or nothing at all).
  const leadItems = Object.fromEntries(leads.map((l) => [l.id, l.title]));
  const accountItems = Object.fromEntries(accounts.map((a) => [a.id, a.name]));

  const [mode, setMode] = useState<Mode>("LEAD");
  const [leadId, setLeadId] = useState("");
  const [accountId, setAccountId] = useState("");
  const [buildingName, setBuildingName] = useState("");
  const [contactName, setContactName] = useState("");
  const [phone, setPhone] = useState("");
  const [title, setTitle] = useState(defaultTitle("LEAD"));
  const [date, setDate] = useState(() => bakuToday());
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [notes, setNotes] = useState("");
  const [errors, setErrors] = useState<Errors>({});
  // The 409. NOT a toast: the building is held by another team and the person has to choose what
  // to do about it, so the message stays on screen next to the field that caused it.
  const [claimError, setClaimError] = useState<string | null>(null);
  // A refusal that belongs to the whole form rather than to one field — the 403 above. Kept on
  // screen next to the submit button, not toasted away: the person has to change WHAT they are
  // planning against, with the typed values still in front of them.
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const today = bakuToday();
  const pastDate = date !== "" && date < today;

  function validate(): Errors {
    const e: Errors = {};
    if (mode === "LEAD" && !leadId) e.leadId = "Select a lead.";
    if (mode === "ACCOUNT" && !accountId) e.accountId = "Select a building.";
    if (mode === "NEW_BUILDING") {
      if (!buildingName.trim()) e.buildingName = "Building name is required.";
      if (!contactName.trim()) e.contactName = "Contact name is required.";
    }
    const t = title.trim();
    if (!t) e.title = "Title is required.";
    else if (t.length > 120) e.title = "Title must be 120 characters or fewer.";
    if (!date) e.date = "Date is required.";
    if (!from) e.from = "Start time is required.";
    if (!to) e.to = "End time is required.";
    // Same date, no overnight: the API models one time box with one `dueAt`, and "23:00 to 01:00"
    // would otherwise be sent as an end BEFORE the start.
    else if (from && to <= from) e.to = "End must be after start.";
    return e;
  }

  // Validate on blur as well as on submit, but never disable the submit button: a disabled button
  // gives no reason, and the reason is the whole point.
  function revalidate(field: keyof Errors) {
    const e = validate();
    setErrors((prev) => ({ ...prev, [field]: e[field] }));
  }

  function changeMode(next: Mode, opts: { keepTitle?: boolean } = {}) {
    if (next === mode) return;
    // The title follows the mode only while it is still the mode's default, so a typed title is
    // never thrown away. `keepTitle` is the 409 escape hatch: that route keeps date, time AND
    // title, because the person already decided all three and only the building fell through.
    if (!opts.keepTitle) setTitle((t) => (t === defaultTitle(mode) ? defaultTitle(next) : t));
    setMode(next);
    setClaimError(null);
    setSaveError(null);
    setErrors({});
  }

  function reset() {
    setMode("LEAD");
    setLeadId("");
    setAccountId("");
    setBuildingName("");
    setContactName("");
    setPhone("");
    setTitle(defaultTitle("LEAD"));
    setDate(bakuToday());
    setFrom("");
    setTo("");
    setNotes("");
    setErrors({});
    setClaimError(null);
    setSaveError(null);
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const found = validate();
    setErrors(found);
    if (Object.keys(found).length > 0) return;

    setSaving(true);
    setClaimError(null);
    setSaveError(null);
    try {
      const body = {
        mode,
        leadId: mode === "LEAD" ? leadId : undefined,
        accountId: mode === "ACCOUNT" ? accountId : undefined,
        newBuilding:
          mode === "NEW_BUILDING"
            ? {
                name: buildingName.trim(),
                contactName: contactName.trim(),
                phone: phone.trim() || undefined,
              }
            : undefined,
        // A block of one's own time is a dated to-do, not a meeting; the other three modes put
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
        const message =
          typeof data?.message === "string" && data.message
            ? data.message
            : "This building is already being worked by another team.";
        // Only the new-building path can be refused for a claim (work-plan.ts), and the panel
        // lives under that field. A 409 from anywhere else has no field to sit beside.
        if (mode === "NEW_BUILDING") setClaimError(message);
        else toast.error(message);
        return;
      }
      if (!res.ok) {
        // The server's own wording wins whenever it sends one; `errorResponse` does not attach a
        // message to every class, hence the per-mode fallback.
        const body = await res.json().catch(() => null);
        const serverMessage =
          typeof body?.message === "string" && body.message ? body.message : null;
        if (res.status === 403) {
          setSaveError(serverMessage ?? FORBIDDEN_FALLBACK[mode]);
          return;
        }
        toast.error(serverMessage ?? "Failed to save the plan. Please try again.");
        return;
      }

      const data = await res.json().catch(() => null);
      if (mode === "NEW_BUILDING" && data?.attachedTo === "ACCOUNT") {
        // Not a failure and not quite what was asked for: the building is already a partner
        // account, so the entry went there and no new lead was created. `info`, not `success`.
        const acctId: string | undefined = data?.entry?.accountId;
        toast.info(
          `${data.targetName || "That building"} is already a partner account — planned on the account. No new lead was created.`,
          acctId
            ? { action: { label: "View account", onClick: () => router.push(`/accounts/${acctId}`) } }
            : undefined,
        );
      } else {
        toast.success("Planned.");
      }
      reset();
      setOpen(false);
      router.refresh();
    } catch {
      toast.error("Failed to save the plan. Please try again.");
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
            Plan
          </Button>
        }
      />
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Plan time</DialogTitle>
        </DialogHeader>
        <form onSubmit={submit} id={FORM_ID} noValidate className="space-y-4 pt-2">
          <div className="space-y-1.5">
            <span className="text-sm font-medium">Plan against</span>
            <div role="group" aria-label="Plan against" className="flex flex-wrap items-center gap-1">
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
                    {m.label}
                  </Button>
                );
              })}
            </div>
          </div>

          {mode === "LEAD" && (
            <div className="space-y-1.5">
              <Label htmlFor="pe-lead">
                Lead <span className="text-destructive">*</span>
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
                  <SelectValue placeholder="Select a lead" />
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
                Building <span className="text-destructive">*</span>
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
                  <SelectValue placeholder="Select a building" />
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

          {mode === "NEW_BUILDING" && (
            <div className="space-y-3">
              <div className="space-y-1.5">
                <Label htmlFor="pe-building">
                  Building name <span className="text-destructive">*</span>
                </Label>
                <Input
                  id="pe-building"
                  placeholder="e.g. Park Azure"
                  value={buildingName}
                  aria-invalid={!!errors.buildingName || !!claimError}
                  aria-describedby={claimError ? "pe-building-claimed" : undefined}
                  onChange={(e) => {
                    setBuildingName(e.target.value);
                    // The claim answer was about the OLD name, so it stops being true the moment
                    // the name changes.
                    setClaimError(null);
                    setErrors((p) => ({ ...p, buildingName: undefined }));
                  }}
                  onBlur={() => revalidate("buildingName")}
                />
                <FieldError id="pe-building-error" message={errors.buildingName} />
                {claimError && (
                  <div
                    id="pe-building-claimed"
                    role="alert"
                    className="rounded-lg border border-amber-300 bg-amber-50 p-2.5 text-xs text-amber-800 dark:border-amber-700 dark:bg-amber-950 dark:text-amber-200"
                  >
                    <p>{claimError}</p>
                    <button
                      type="button"
                      className="mt-1.5 font-medium underline hover:no-underline focus:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 rounded"
                      onClick={() => changeMode("NONE", { keepTitle: true })}
                    >
                      Plan without a building
                    </button>
                  </div>
                )}
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <Label htmlFor="pe-contact">
                    Contact name <span className="text-destructive">*</span>
                  </Label>
                  <Input
                    id="pe-contact"
                    value={contactName}
                    aria-invalid={!!errors.contactName}
                    onChange={(e) => {
                      setContactName(e.target.value);
                      setErrors((p) => ({ ...p, contactName: undefined }));
                    }}
                    onBlur={() => revalidate("contactName")}
                  />
                  <FieldError id="pe-contact-error" message={errors.contactName} />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="pe-phone">Phone</Label>
                  <Input
                    id="pe-phone"
                    type="tel"
                    value={phone}
                    onChange={(e) => setPhone(e.target.value)}
                  />
                </div>
              </div>
            </div>
          )}

          <div className="space-y-1.5">
            <Label htmlFor="pe-title">
              Title <span className="text-destructive">*</span>
            </Label>
            <Input
              id="pe-title"
              maxLength={120}
              placeholder={mode === "NONE" ? "e.g. Office day" : "Meeting"}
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
              Date <span className="text-destructive">*</span>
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
                This date is in the past — it will show as overdue.
              </p>
            )}
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="pe-from">
                From <span className="text-destructive">*</span>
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
                To <span className="text-destructive">*</span>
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
            <Label htmlFor="pe-notes">Notes</Label>
            <Textarea
              id="pe-notes"
              maxLength={2000}
              placeholder="Optional"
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
            Cancel
          </Button>
          <Button type="submit" form={FORM_ID} disabled={saving}>
            {saving ? "Saving…" : "Plan"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
