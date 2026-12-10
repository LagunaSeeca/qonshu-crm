"use client";

// THE MEETING GATE. A stage flagged `requiresMeeting` ("Meeting Done") will not hold a lead with no
// meeting date and meeting note; the server answers 400 otherwise. Like the contact gate, the client
// asks FIRST (so the user is never refused after typing) and sends the answers in ONE
// `PATCH /api/leads/:id` together with the new `stageId`. The server stays the authority.
//
// The same dialog doubles as the "edit meeting" form on the lead page (no stage name).

import React from "react";
import { Calendar } from "lucide-react";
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
import { BAKU_UTC_OFFSET_HOURS, bakuToInstant, fmtBaku } from "@/lib/baku-time";
import { useT } from "@/lib/i18n/client";

export type MeetingStage = { type: string; requiresMeeting?: boolean };

/** Does this stage demand a recorded meeting? Mirrors the server flag; LOST is exempt like contact. */
export function stageDemandsMeeting(stage: MeetingStage): boolean {
  return !!stage.requiresMeeting && stage.type !== "LOST";
}

/** The meeting fields as they live on the lead (all nullable, like the columns). */
export type LeadMeeting = {
  meetingAt?: string | null;
  meetingNote?: string | null;
  apartmentCount?: number | null;
  totalArea?: number | null;
  wantsHardware?: boolean | null;
  hwElevatorQty?: number | null;
  hwDoorQty?: number | null;
  hwParkingQty?: number | null;
  hardwareNote?: string | null;
};

/** What the dialog hands back: the PATCH body fragment. */
export type MeetingPayload = {
  meetingAt: string;
  meetingNote: string;
  apartmentCount: number | null;
  totalArea: number | null;
  wantsHardware: boolean;
  hwElevatorQty: number | null;
  hwDoorQty: number | null;
  hwParkingQty: number | null;
  hardwareNote: string | null;
};

export type MeetingErrors = Partial<
  Record<"date" | "time" | "note" | "apartmentCount" | "totalArea" | "hwElevatorQty" | "hwDoorQty" | "hwParkingQty", string>
>;

export type MeetingFields = {
  date: string;
  time: string;
  note: string;
  apartmentCount: string;
  totalArea: string;
  wantsHardware: boolean;
  hwElevatorQty: string;
  hwDoorQty: string;
  hwParkingQty: string;
  hardwareNote: string;
};

/** Baku wall-clock date/time parts of an ISO instant, for the date + time inputs. */
function bakuParts(iso: string | null | undefined): { date: string; time: string } {
  if (!iso) return { date: "", time: "" };
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return { date: "", time: "" };
  const s = new Date(d.getTime() + BAKU_UTC_OFFSET_HOURS * 3600_000).toISOString();
  return { date: s.slice(0, 10), time: s.slice(11, 16) };
}

const str = (n: number | null | undefined) => (n == null ? "" : String(n));

export function initialMeetingFields(m: LeadMeeting = {}): MeetingFields {
  const { date, time } = bakuParts(m.meetingAt);
  return {
    date,
    time: time || "10:00",
    note: m.meetingNote ?? "",
    apartmentCount: str(m.apartmentCount),
    totalArea: str(m.totalArea),
    wantsHardware: !!m.wantsHardware,
    hwElevatorQty: str(m.hwElevatorQty),
    hwDoorQty: str(m.hwDoorQty),
    hwParkingQty: str(m.hwParkingQty),
    hardwareNote: m.hardwareNote ?? "",
  };
}

/** Parse a blank-able non-negative number. `undefined` = invalid, null = blank. */
function parseNum(raw: string, integer: boolean): number | null | undefined {
  const s = raw.trim().replace(",", ".");
  if (s === "") return null;
  const n = Number(s);
  if (!Number.isFinite(n) || n < 0 || (integer && !Number.isInteger(n))) return undefined;
  return n;
}

/** Validate the form. Pure, so it is testable without a DOM. Error values are English keys. */
export function buildMeeting(
  f: MeetingFields,
): { ok: true; value: MeetingPayload } | { ok: false; errors: MeetingErrors } {
  const errors: MeetingErrors = {};
  let meetingAt = "";
  if (!f.date) errors.date = "Pick the meeting date.";
  else if (!f.time) errors.time = "Pick the meeting time.";
  else {
    try {
      meetingAt = bakuToInstant(f.date, f.time);
    } catch {
      errors.date = "Pick the meeting date.";
    }
  }
  const meetingNote = f.note.trim();
  if (!meetingNote) errors.note = "Write what was discussed at the meeting.";

  const apartmentCount = parseNum(f.apartmentCount, true);
  const totalArea = parseNum(f.totalArea, false);
  if (apartmentCount === undefined) errors.apartmentCount = "Enter a whole number.";
  if (totalArea === undefined) errors.totalArea = "Enter a number.";
  const qty = (raw: string, key: "hwElevatorQty" | "hwDoorQty" | "hwParkingQty") => {
    if (!f.wantsHardware) return null;
    const n = parseNum(raw, true);
    if (n === undefined) errors[key] = "Enter a whole number.";
    return n ?? null;
  };
  const hwElevatorQty = qty(f.hwElevatorQty, "hwElevatorQty");
  const hwDoorQty = qty(f.hwDoorQty, "hwDoorQty");
  const hwParkingQty = qty(f.hwParkingQty, "hwParkingQty");

  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return {
    ok: true,
    value: {
      meetingAt,
      meetingNote,
      apartmentCount: apartmentCount ?? null,
      totalArea: totalArea ?? null,
      wantsHardware: f.wantsHardware,
      hwElevatorQty,
      hwDoorQty,
      hwParkingQty,
      hardwareNote: f.wantsHardware ? f.hardwareNote.trim() || null : null,
    },
  };
}

export interface MeetingDialogProps {
  open: boolean;
  /** Set when a stage move triggered the dialog; absent when editing from the lead page. */
  stageName?: string | null;
  initial?: LeadMeeting;
  submitting: boolean;
  /** A server refusal, rendered verbatim and inline. */
  error?: string | null;
  onCancel(): void;
  onConfirm(payload: MeetingPayload): void;
}

export function MeetingDialog({ open, stageName, initial, submitting, error, onCancel, onConfirm }: MeetingDialogProps) {
  const t = useT();
  const [f, setF] = React.useState<MeetingFields>(() => initialMeetingFields(initial));
  const [errors, setErrors] = React.useState<MeetingErrors>({});
  const set = <K extends keyof MeetingFields>(k: K, v: MeetingFields[K]) => setF((p) => ({ ...p, [k]: v }));

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (submitting) return;
    const r = buildMeeting(f);
    if (!r.ok) {
      setErrors(r.errors);
      return;
    }
    setErrors({});
    onConfirm(r.value);
  }

  const err = (k: keyof MeetingErrors, id: string) =>
    errors[k] ? (
      <p id={`${id}-error`} className="text-xs text-destructive">{t.dyn(errors[k] as string)}</p>
    ) : null;
  const inv = (k: keyof MeetingErrors, id: string) => ({
    "aria-invalid": !!errors[k],
    "aria-describedby": errors[k] ? `${id}-error` : undefined,
  });

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (next || submitting) return;
        onCancel();
      }}
      disablePointerDismissal={submitting}
    >
      <DialogContent showCloseButton={!submitting} className="sm:max-w-lg max-h-[90vh] overflow-y-auto">
        <form onSubmit={handleSubmit} noValidate className="grid gap-4">
          <DialogHeader>
            <DialogTitle>{stageName ? t("Meeting Done") : t("Edit meeting")}</DialogTitle>
            <DialogDescription>
              {stageName
                ? t("{stage} needs the meeting date and a note before a lead can sit there.", { stage: stageName })
                : t("Meeting date, note and what you learned about the building.")}
            </DialogDescription>
          </DialogHeader>

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="meeting-date">{t("Meeting date")} <span className="text-destructive">*</span></Label>
              <Input id="meeting-date" type="date" value={f.date} disabled={submitting}
                {...inv("date", "meeting-date")} onChange={(e) => set("date", e.target.value)} />
              {err("date", "meeting-date")}
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="meeting-time">{t("Meeting time")} <span className="text-destructive">*</span></Label>
              <Input id="meeting-time" type="time" value={f.time} disabled={submitting}
                {...inv("time", "meeting-time")} onChange={(e) => set("time", e.target.value)} />
              {err("time", "meeting-time")}
            </div>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="meeting-note">{t("Meeting note")} <span className="text-destructive">*</span></Label>
            <Textarea id="meeting-note" rows={3} value={f.note} disabled={submitting}
              {...inv("note", "meeting-note")} onChange={(e) => set("note", e.target.value)} />
            {err("note", "meeting-note")}
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="meeting-apartments">{t("Apartment count")}</Label>
              <Input id="meeting-apartments" inputMode="numeric" value={f.apartmentCount} disabled={submitting}
                {...inv("apartmentCount", "meeting-apartments")} onChange={(e) => set("apartmentCount", e.target.value)} />
              {err("apartmentCount", "meeting-apartments")}
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="meeting-area">{t("Total area (m²)")}</Label>
              <Input id="meeting-area" inputMode="decimal" value={f.totalArea} disabled={submitting}
                {...inv("totalArea", "meeting-area")} onChange={(e) => set("totalArea", e.target.value)} />
              {err("totalArea", "meeting-area")}
            </div>
          </div>

          <label htmlFor="meeting-hardware" className="flex items-center gap-2 text-sm">
            <input id="meeting-hardware" type="checkbox" className="size-3.5 accent-primary" checked={f.wantsHardware}
              disabled={submitting} onChange={(e) => set("wantsHardware", e.target.checked)} />
            <span>{t("Wants hardware")}</span>
          </label>

          {f.wantsHardware && (
            <div className="grid gap-3 sm:grid-cols-3">
              <div className="space-y-1.5">
                <Label htmlFor="meeting-elevator">{t("Elevator qty")}</Label>
                <Input id="meeting-elevator" inputMode="numeric" value={f.hwElevatorQty} disabled={submitting}
                  {...inv("hwElevatorQty", "meeting-elevator")} onChange={(e) => set("hwElevatorQty", e.target.value)} />
                {err("hwElevatorQty", "meeting-elevator")}
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="meeting-door">{t("Entrance door qty")}</Label>
                <Input id="meeting-door" inputMode="numeric" value={f.hwDoorQty} disabled={submitting}
                  {...inv("hwDoorQty", "meeting-door")} onChange={(e) => set("hwDoorQty", e.target.value)} />
                {err("hwDoorQty", "meeting-door")}
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="meeting-parking">{t("Parking barrier qty")}</Label>
                <Input id="meeting-parking" inputMode="numeric" value={f.hwParkingQty} disabled={submitting}
                  {...inv("hwParkingQty", "meeting-parking")} onChange={(e) => set("hwParkingQty", e.target.value)} />
                {err("hwParkingQty", "meeting-parking")}
              </div>
              <div className="space-y-1.5 sm:col-span-3">
                <Label htmlFor="meeting-hwnote">{t("Hardware note")}</Label>
                <Textarea id="meeting-hwnote" rows={2} value={f.hardwareNote} disabled={submitting}
                  onChange={(e) => set("hardwareNote", e.target.value)} />
              </div>
            </div>
          )}

          {error && <p role="alert" className="text-xs text-destructive">{error}</p>}

          <DialogFooter>
            <Button type="button" variant="outline" disabled={submitting} onClick={onCancel}>{t("Cancel")}</Button>
            <Button type="submit">
              {submitting ? t("Saving…") : stageName ? t("Save and continue") : t("Save meeting")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Read-only meeting facts, shared by the lead page and the colleague's read-only page. */
export function MeetingSummary({ meeting }: { meeting: LeadMeeting }) {
  const t = useT();
  const has = !!(meeting.meetingAt || meeting.meetingNote);
  if (!has) {
    return (
      <p className="flex items-center gap-2 text-sm text-muted-foreground">
        <Calendar className="size-4 shrink-0" aria-hidden />
        {t("No meeting recorded yet.")}
      </p>
    );
  }
  const hw: string[] = [];
  if (meeting.hwElevatorQty != null) hw.push(t("Elevators: {n}", { n: t.num(meeting.hwElevatorQty) }));
  if (meeting.hwDoorQty != null) hw.push(t("Entrance doors: {n}", { n: t.num(meeting.hwDoorQty) }));
  if (meeting.hwParkingQty != null) hw.push(t("Parking barriers: {n}", { n: t.num(meeting.hwParkingQty) }));
  const rows: [string, React.ReactNode][] = [
    [t("Meeting date"), meeting.meetingAt ? fmtBaku(meeting.meetingAt, "dateTime", t.locale) : null],
    [t("Meeting note"), meeting.meetingNote ? <span className="whitespace-pre-wrap break-words">{meeting.meetingNote}</span> : null],
    [t("Apartment count"), meeting.apartmentCount != null ? t.num(meeting.apartmentCount) : null],
    [t("Total area (m²)"), meeting.totalArea != null ? t.num(meeting.totalArea) : null],
    [t("Wants hardware"), meeting.wantsHardware == null ? null : meeting.wantsHardware ? t("Yes") : t("No")],
  ];
  if (meeting.wantsHardware) {
    rows.push([t("Hardware"), hw.length ? hw.join(" · ") : null]);
    rows.push([t("Hardware note"), meeting.hardwareNote ? <span className="whitespace-pre-wrap break-words">{meeting.hardwareNote}</span> : null]);
  }
  return (
    <dl className="grid grid-cols-[120px_1fr] gap-x-3 gap-y-2 text-sm">
      {rows.map(([label, value]) => (
        <div key={label} className="contents">
          <dt className="text-muted-foreground">{label}</dt>
          <dd className="min-w-0">{value ?? "—"}</dd>
        </div>
      ))}
    </dl>
  );
}
