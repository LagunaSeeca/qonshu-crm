"use client";

// THE OPTIONAL NEXT ACTIVITY (+ NOTE). A lead that sits in an OPEN stage with nothing scheduled
// against it is the pipeline's classic failure mode, so the dialog still defaults to a two-click
// confirm (Meeting, a per-kind title, the Baku date two days out) — but the owner decided the
// follow-up must not BLOCK a move, so the server no longer requires it and this dialog offers
// "Skip" (moveLeadStage in src/lib/tenant/leads.ts; POST /api/leads/[id]/move).
//
// It is shared by the board's drag-and-drop and the lead detail page's stage Select, so the two
// cannot drift apart.
//
// WON AND LOST OPEN IT TOO, in a note-only form: no follow-up fields (the server ignores
// `nextActivity` for those), just the optional note that is recorded against the stage change.
//
// ZONES. Every date/time here is BAKU WALL CLOCK, read straight off `<input type=date|time>` and
// converted with `bakuToInstant`. No `new Date(dateString)` anywhere: that parses an input value as
// UTC midnight and books the activity four hours early (see src/lib/baku-time.ts).

import React from "react";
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
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { bakuToInstant, bakuToday, fmtBaku } from "@/lib/baku-time";
import { useT } from "@/lib/i18n/client";
import { createTranslator, type MessageKey, type Translator } from "@/lib/i18n/core";
import { serverText } from "@/lib/i18n/server-text";

export type NextActivityKind = "TASK" | "CALL" | "MEETING" | "EMAIL";

/** Exactly the `nextActivity` member of POST /api/leads/[id]/move's body. */
export type NextActivityPayload = {
  kind: NextActivityKind;
  title: string;
  /** ISO instant. The END of the time box when an end time was given, otherwise the start. */
  dueAt: string;
  /** ISO instant; present only when an end time was given, and always strictly before `dueAt`. */
  startAt?: string;
};

type KindSpec = {
  kind: NextActivityKind;
  label: MessageKey;
  /** Pre-filled title. Selected on focus, so typing replaces it instead of appending to it. */
  defaultTitle: string;
  /** TASK is a to-do with a deadline, not an appointment: a date is enough. */
  needsTime: boolean;
  /** Only the two kinds that occupy a slot in the day have an end. */
  canEnd: boolean;
};

export const NEXT_ACTIVITY_KINDS: readonly KindSpec[] = [
  { kind: "CALL", label: "Call", defaultTitle: "Follow-up call", needsTime: true, canEnd: true },
  { kind: "MEETING", label: "Meeting", defaultTitle: "Follow-up meeting", needsTime: true, canEnd: true },
  { kind: "EMAIL", label: "Email", defaultTitle: "Follow-up email", needsTime: true, canEnd: false },
  { kind: "TASK", label: "Task", defaultTitle: "Follow-up task", needsTime: false, canEnd: false },
];

export const DEFAULT_NEXT_ACTIVITY_KIND: NextActivityKind = "MEETING";

export function kindSpec(kind: NextActivityKind): KindSpec {
  // The list is a closed union, so this cannot miss; the fallback only satisfies the type.
  return NEXT_ACTIVITY_KINDS.find((k) => k.kind === kind) ?? NEXT_ACTIVITY_KINDS[1];
}

/** Every default title, so `titleIsPristine` can tell "untouched" from "typed". */
const DEFAULT_TITLES = new Set(NEXT_ACTIVITY_KINDS.map((k) => k.defaultTitle));

const MS_PER_DAY = 86_400_000;

/**
 * The Baku wall-clock time a dateless activity is due at.
 *
 * NOT midnight. `bakuToInstant(date)` resolves to 00:00, the START of the day, so a TASK created
 * today was written with a deadline that had already passed — it rendered "Overdue" the moment it
 * was saved and inflated the overdue counts. A to-do dated today is due by the END of today.
 */
const END_OF_DAY = "23:59";

/**
 * The date the dialog opens on: two Baku days out. Near enough to be a real commitment, far enough
 * that the salesperson does not have to clear it before leaving the dialog.
 */
export function defaultNextActivityDate(now: Date = new Date()): string {
  return bakuToday(new Date(now.getTime() + 2 * MS_PER_DAY));
}

export type NextActivityFields = {
  kind: NextActivityKind;
  title: string;
  date: string;
  time: string;
  endTime: string;
};

export type NextActivityErrors = Partial<Record<"title" | "date" | "time" | "endTime", string>>;

/**
 * Validate the form and build the request payload. Pure, so the rules are testable without a DOM.
 *
 * `today` is passed in rather than read from the clock: "not in the past" is a now-relative fact,
 * and threading it keeps the rule deterministic in tests.
 */
export function buildNextActivity(
  fields: NextActivityFields,
  today: string = bakuToday(),
  now: Date = new Date(),
): { ok: true; value: NextActivityPayload } | { ok: false; errors: NextActivityErrors } {
  const spec = kindSpec(fields.kind);
  const errors: NextActivityErrors = {};

  const title = fields.title.trim();
  if (!title) errors.title = "Give the follow-up a title.";
  else if (title.length > 120) errors.title = "Keep the title under 120 characters.";

  if (!fields.date) errors.date = "Pick a date from today on";
  // Plain string comparison is correct and zone-free for zero-padded YYYY-MM-DD, which is the only
  // shape `<input type=date>` and `bakuToday` produce.
  else if (fields.date < today) errors.date = "Pick a date from today on";

  if (spec.needsTime && !fields.time) errors.time = "Pick a time.";

  const wantsEnd = spec.canEnd && !!fields.endTime;
  if (wantsEnd && fields.endTime <= fields.time) errors.endTime = "End time must be after the start.";

  if (Object.keys(errors).length > 0) return { ok: false, errors };

  // bakuToInstant throws RangeError on a malformed value. The browser only ever hands us
  // zero-padded values, but a hand-edited DOM or an exotic input shouldn't crash the board.
  try {
    // A kind with no time of its own is due at the END of the chosen day (see END_OF_DAY), not at
    // its midnight.
    const start = bakuToInstant(fields.date, spec.needsTime ? fields.time : END_OF_DAY);
    const value: NextActivityPayload = wantsEnd
      ? { kind: fields.kind, title, startAt: start, dueAt: bakuToInstant(fields.date, fields.endTime) }
      : // No end time: the activity is a point in time, so `dueAt` alone carries it. `startAt` is
        // left off rather than set equal to it — the endpoint requires `dueAt` after `startAt`.
        { kind: fields.kind, title, dueAt: start };

    // "Not in the past" has to be checked on the INSTANT, not just the calendar day: at 15:00 Baku
    // the date rule accepts today, and 10:00 today is still behind us. Only today needs the check —
    // a later date cannot be in the past, and an earlier one was already rejected above.
    if (fields.date === today && new Date(value.dueAt).getTime() <= now.getTime()) {
      // The time field is the one the person can act on; for a kind that has no time field the
      // date is the only thing left to change.
      const field = spec.needsTime ? "time" : "date";
      return {
        ok: false,
        errors: {
          [field]: spec.needsTime
            ? "That time has already passed today."
            : "Today has already ended — pick a later date.",
        },
      };
    }
    return { ok: true, value };
  } catch {
    return { ok: false, errors: { date: "Pick a date from today on" } };
  }
}

/** "Moved to Proposal Sent. Next: Call on 03 Dec 2026, 14:00." Exported for testing. */
export function moveSuccessMessage(
  stageName: string,
  activity: NextActivityPayload,
  t: Translator = createTranslator("en"),
): string {
  const spec = kindSpec(activity.kind);
  const when = fmtBaku(activity.startAt ?? activity.dueAt, spec.needsTime ? "dateTime" : "date", t.locale);
  return t("Moved to {stage}. Next: {kind} on {when}.", { stage: stageName, kind: t(spec.label), when });
}

export const MOVE_FAILED_MESSAGE: MessageKey = "Couldn't move the lead. Please try again.";

/**
 * Mirror of MOVE_NOTE_MAX in src/lib/tenant/leads.ts. NOT imported: that module pulls Prisma and
 * the file store into whatever imports it, which a client component must never do. A test pins the
 * two together (NextActivityDialog.test.tsx), so they cannot drift silently.
 */
export const MOVE_NOTE_MAX_CLIENT = 2000;

/** The message for a note that is too long, or null when it fits. Counted on the TRIMMED text, as the server does. */
export function moveNoteError(note: string, t: Translator = createTranslator("en")): string | null {
  const n = note.trim().length;
  return n > MOVE_NOTE_MAX_CLIENT
    ? t("Keep the note under {max} characters (it is {n}).", { max: MOVE_NOTE_MAX_CLIENT, n })
    : null;
}

/**
 * One specific message per refusal, shared by the board and the lead page. `serverMessage` is used
 * verbatim where only the server can write it (409 names who holds the building; 400 names the
 * rule that was broken).
 */
export function moveFailureMessage(
  status: number,
  serverMessage?: string | null,
  t: Translator = createTranslator("en"),
): string {
  const msg = serverMessage?.trim() || null;
  const from = (fallback: MessageKey) => serverText(t, msg, t(fallback));
  switch (status) {
    case 400: return from("The server rejected this move. Check the details and try again.");
    case 401: return t("Your session has expired. Sign in again and retry.");
    case 403: return t("You don't have permission to move this lead.");
    case 404: return t("This lead or stage no longer exists. Refresh the page and try again.");
    case 409: return from("Another salesperson already has this building, so the lead cannot move.");
    default: return t(MOVE_FAILED_MESSAGE);
  }
}

export interface NextActivityDialogProps {
  open: boolean;
  /** Name of the stage being moved into, for the heading and the success toast. */
  stageName: string;
  /** The target stage's type. OPEN asks for a follow-up too; WON and LOST are note-only. */
  stageType?: "OPEN" | "WON" | "LOST";
  /** Owned by the caller, which is also what performs the request. */
  submitting: boolean;
  /** Inline failure text. A 409's server message is rendered here verbatim. */
  error?: string | null;
  onCancel(): void;
  /** `activity` is undefined for a WON/LOST move, which has no follow-up. `note` is already trimmed. */
  onConfirm(activity: NextActivityPayload | undefined, note?: string): void;
  /** Move with nothing added: no follow-up, no note. */
  onSkip(): void;
}

export function NextActivityDialog({
  open,
  stageName,
  stageType = "OPEN",
  submitting,
  error,
  onCancel,
  onConfirm,
  onSkip,
}: NextActivityDialogProps) {
  const t = useT();
  const noteOnly = stageType !== "OPEN";
  const [kind, setKind] = React.useState<NextActivityKind>(DEFAULT_NEXT_ACTIVITY_KIND);
  const [title, setTitle] = React.useState(() => t.dyn(kindSpec(DEFAULT_NEXT_ACTIVITY_KIND).defaultTitle));
  // Lazily initialised: `defaultNextActivityDate` reads the clock, and the dialog only mounts after
  // a drag or a Select change, i.e. well after hydration — so this can never flash a server value.
  const [date, setDate] = React.useState(() => defaultNextActivityDate());
  const [time, setTime] = React.useState("10:00");
  const [endTime, setEndTime] = React.useState("");
  const [note, setNote] = React.useState("");
  const [noteErr, setNoteErr] = React.useState<string | null>(null);
  const [errors, setErrors] = React.useState<NextActivityErrors>({});

  const spec = kindSpec(kind);
  const today = React.useMemo(() => bakuToday(), []);

  function chooseKind(next: NextActivityKind) {
    setKind(next);
    // Swap the pre-filled title along with the kind, but never overwrite something typed.
    const typed = title.trim();
    if (DEFAULT_TITLES.has(typed) || [...DEFAULT_TITLES].some((d) => t.dyn(d) === typed)) setTitle(t.dyn(kindSpec(next).defaultTitle));
    if (!kindSpec(next).canEnd) setEndTime("");
    setErrors({});
  }

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (submitting) return;
    const tooLong = moveNoteError(note, t);
    setNoteErr(tooLong);
    const cleanNote = note.trim() || undefined;
    if (noteOnly) {
      if (!tooLong) onConfirm(undefined, cleanNote);
      return;
    }
    // The clock is read HERE, at submit, not at mount: the dialog can sit open for minutes and
    // "has that time passed?" has to be answered against the moment the person pressed the button.
    const result = buildNextActivity({ kind, title, date, time, endTime }, today, new Date());
    if (!result.ok) {
      setErrors(result.errors);
      return;
    }
    setErrors({});
    if (tooLong) return;
    onConfirm(result.value, cleanNote);
  }

  return (
    <Dialog
      open={open}
      // Controlled and never closed from inside: ignoring a close request is what makes the dialog
      // undismissable while the request is in flight, and routes Esc / outside click through the
      // caller's cancel (which is also what clears the board's ghost card).
      onOpenChange={(next) => {
        if (next || submitting) return;
        onCancel();
      }}
      disablePointerDismissal={submitting}
    >
      <DialogContent showCloseButton={!submitting} className="sm:max-w-md">
        {/* noValidate: `min` on the date input still steers the native picker, but the browser's
            own validation bubble would otherwise fire FIRST and suppress this form's submit
            handler entirely — so the specified messages below would never appear. One validator,
            one wording. */}
        <form onSubmit={handleSubmit} noValidate className="grid gap-4">
          <DialogHeader>
            <DialogTitle>{noteOnly ? t("Move to {stage}", { stage: stageName }) : t("Schedule the next step")}</DialogTitle>
            <DialogDescription>
              {noteOnly
                ? t("Moving this lead to {stage}. Add a note if you like, or skip.", { stage: stageName })
                : t("Moving this lead to {stage}. Schedule a follow-up if you want one, or skip.", { stage: stageName })}
            </DialogDescription>
          </DialogHeader>

          {!noteOnly && (
            <>

          {/* Four chips, not a Select: there are only four options and the choice drives which
              fields below are even visible, so hiding them behind a popup costs a click and the
              preview of what changes. */}
          <div
            role="radiogroup"
            aria-label={t("Activity type")}
            className="flex flex-wrap gap-2"
          >
            {NEXT_ACTIVITY_KINDS.map((k) => {
              const selected = k.kind === kind;
              return (
                <button
                  key={k.kind}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  disabled={submitting}
                  onClick={() => chooseKind(k.kind)}
                  className={cn(
                    "rounded-full border px-3 py-1 text-xs font-medium transition-colors duration-150",
                    "focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:opacity-50",
                    selected
                      ? "border-primary bg-primary text-primary-foreground"
                      : "border-border bg-background text-muted-foreground hover:text-foreground hover:bg-muted/50",
                  )}
                >
                  {t(k.label)}
                </button>
              );
            })}
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="next-activity-title">{t("Title")}</Label>
            <Input
              id="next-activity-title"
              value={title}
              maxLength={160}
              disabled={submitting}
              aria-invalid={!!errors.title}
              aria-describedby={errors.title ? "next-activity-title-error" : undefined}
              // Select-on-focus is what makes the default a default and not a thing to delete.
              onFocus={(e) => e.currentTarget.select()}
              onChange={(e) => setTitle(e.target.value)}
            />
            {errors.title && (
              <p id="next-activity-title-error" className="text-xs text-destructive">{t.dyn(errors.title)}</p>
            )}
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="next-activity-date">{t("Date")}</Label>
              <Input
                id="next-activity-date"
                type="date"
                value={date}
                min={today}
                disabled={submitting}
                aria-invalid={!!errors.date}
                aria-describedby={errors.date ? "next-activity-date-error" : undefined}
                onChange={(e) => setDate(e.target.value)}
              />
              {errors.date && (
                <p id="next-activity-date-error" className="text-xs text-destructive">{t.dyn(errors.date)}</p>
              )}
            </div>

            {spec.needsTime && (
              <div className="space-y-1.5">
                <Label htmlFor="next-activity-time">{t("Time")}</Label>
                <Input
                  id="next-activity-time"
                  type="time"
                  value={time}
                  disabled={submitting}
                  aria-invalid={!!errors.time}
                  aria-describedby={errors.time ? "next-activity-time-error" : undefined}
                  onChange={(e) => setTime(e.target.value)}
                />
                {errors.time && (
                  <p id="next-activity-time-error" className="text-xs text-destructive">{t.dyn(errors.time)}</p>
                )}
              </div>
            )}

            {spec.canEnd && (
              <div className="space-y-1.5">
                <Label htmlFor="next-activity-end">{t("End time (optional)")}</Label>
                <Input
                  id="next-activity-end"
                  type="time"
                  value={endTime}
                  disabled={submitting}
                  aria-invalid={!!errors.endTime}
                  aria-describedby={errors.endTime ? "next-activity-end-error" : undefined}
                  onChange={(e) => setEndTime(e.target.value)}
                />
                {errors.endTime && (
                  <p id="next-activity-end-error" className="text-xs text-destructive">{t.dyn(errors.endTime)}</p>
                )}
              </div>
            )}
          </div>

            </>
          )}

          <div className="space-y-1.5">
            <Label htmlFor="move-note">{t("Note (optional)")}</Label>
            <Textarea
              id="move-note"
              value={note}
              rows={3}
              disabled={submitting}
              placeholder={t("Anything worth remembering about this move")}
              aria-invalid={!!noteErr}
              aria-describedby={noteErr ? "move-note-error" : undefined}
              onChange={(e) => {
                setNote(e.target.value);
                if (noteErr) setNoteErr(moveNoteError(e.target.value, t));
              }}
            />
            {noteErr && <p id="move-note-error" className="text-xs text-destructive">{noteErr}</p>}
          </div>

          {/* Failures land here, not in a toast: the values are still on screen and still editable,
              which is the whole point of keeping the dialog open. A 409 building-claim message is
              rendered verbatim because only the server knows who holds the building. */}
          {error && (
            <p role="alert" className="text-xs text-destructive">{error}</p>
          )}

          <DialogFooter>
            <Button type="button" variant="outline" disabled={submitting} onClick={onCancel}>
              {t("Cancel")}
            </Button>
            <Button type="button" variant="ghost" disabled={submitting} onClick={onSkip}>
              {t("Skip")}
            </Button>
            <Button type="submit" disabled={submitting}>
              {submitting ? t("Moving…") : t("Move lead")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
