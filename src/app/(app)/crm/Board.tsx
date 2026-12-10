"use client";
import React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  DndContext,
  type DragEndEvent,
  useDroppable,
  useDraggable,
  useSensor,
  useSensors,
  PointerSensor,
} from "@dnd-kit/core";
import { toast } from "sonner";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import {
  LayoutGrid, List, Plus, Settings2, Phone, Clock, CalendarClock, CircleDashed,
  AlertTriangle, User as UserIcon, Lock, Contact,
} from "lucide-react";
import { fmtBaku } from "@/lib/baku-time";
import { useT } from "@/lib/i18n/client";
import { createTranslator, type Locale, type Translator } from "@/lib/i18n/core";
import { serverText, stageName } from "@/lib/i18n/server-text";
import { LeadPeople } from "./LeadPeople";
import {
  moveFailureMessage,
  moveSuccessMessage,
  NEXT_ACTIVITY_KINDS,
  NextActivityDialog,
  type NextActivityPayload,
} from "./NextActivityDialog";
import {
  ContactDialog,
  isMissingContact,
  missingContactFields,
  needsContactGate,
  parseContactRefusal,
  stageDemandsContact,
  MissingContactBadge,
  type ContactField,
  type ContactPayload,
} from "./ContactGate";
import { WonDetailsDialog, type WonDetailsPayload } from "./WonDetailsDialog";
import { MeetingDialog, stageDemandsMeeting, type MeetingPayload } from "./MeetingGate";

type Stage = {
  id: string; name: string; probability: number; type: string;
  /** This stage will not hold a lead with no contact name or phone. See ContactGate. */
  requiresContact?: boolean;
  /** This stage ("Meeting Done") needs a meeting date + note. See MeetingGate. */
  requiresMeeting?: boolean;
};
type Lead = {
  id: string;
  title: string;
  stageId: string;
  // NULLABLE, like the column: Lead.contactName became optional when the contact gate moved the
  // requirement from "always" to "in these stages".
  contactName: string | null;
  priority?: string;
  phone?: string | null;
  ownerName?: string;
  /** Everyone else on the lead. The owner is never in it. */
  assignees?: { id: string; name: string }[];
  lastActivityAt?: string | null;
  nextDate?: string | null;
  /** Newest NOTE, truncated server-side. Absent when the lead has none. */
  lastNote?: string;
  // WHOSE lead this is. The CRM read is company-wide now, so a board carries other people's
  // buildings and every card has to say who is in charge.
  teamName?: string;
  /** listLeadCards' per-row write-scope hint. A DRAWING hint: the server re-checks every move. */
  canEdit?: boolean;
  // Both come from listLeadCards and are computed ON THE SERVER at read time, which is why the
  // card's overdue state needs neither a clock read during render nor a post-mount effect: there
  // is nothing for hydration to disagree about.
  overdueTasks?: number;
  nextActivityAt?: string | null;
  // The KIND of that activity ("CALL", "MEETING", …), so the card can say what is coming up and
  // not just that something is. Optional and loosely typed because it comes off a DB enum: an
  // unrecognised value degrades to "Next" rather than mislabelling the row.
  nextActivityKind?: string | null;
};

// "CALL" -> "Call". Unknown or missing kinds fall back to "Next", which is what the card said
// before the kind was available.
const KIND_LABELS = Object.fromEntries(NEXT_ACTIVITY_KINDS.map((k) => [k.kind, k.label])) as Record<string, (typeof NEXT_ACTIVITY_KINDS)[number]["label"]>;
function nextStepLabel(kind: string | null | undefined, t: Translator): string {
  return t((kind && KIND_LABELS[kind]) || "Next");
}

// Baku-local "01 Dec 2026".
//
// This used to pass `timeZone: "UTC"`, a deliberate pin to the wrong zone: Baku is four hours
// ahead, so between 00:00 and 04:00 Baku every date on the board rendered as the day before.
function fmtDate(iso: string | null | undefined, locale: Locale): string | null {
  if (!iso) return null;
  return fmtBaku(iso, "date", locale);
}

function priorityBadge(priority: string | undefined, t: Translator) {
  switch (priority) {
    case "HIGH":
      return <Badge variant="outline" className="text-amber-700 border-amber-300 bg-amber-50 dark:text-amber-400 dark:border-amber-700 dark:bg-amber-950 text-[11px] font-medium">{t.dyn("HIGH")}</Badge>;
    case "LOW":
      return <Badge variant="outline" className="text-slate-600 border-slate-300 bg-slate-50 dark:text-slate-400 dark:border-slate-600 dark:bg-slate-900 text-[11px] font-medium">{t.dyn("LOW")}</Badge>;
    default:
      return <Badge variant="outline" className="text-sky-700 border-sky-300 bg-sky-50 dark:text-sky-400 dark:border-sky-700 dark:bg-sky-950 text-[11px] font-medium">{t.dyn("MEDIUM")}</Badge>;
  }
}

// The amber treatment, lifted verbatim from priorityBadge's HIGH case so the board has exactly one
// alert colour. The WORD "Overdue" always ships with it: colour is never the only signal.
const OVERDUE_CLASSES = "text-amber-700 dark:text-amber-400";

// The one line that answers "what happens next on this lead?".
//
// Three states, and the muted one matters: a lead with nothing scheduled is a gap to fill, not an
// error, so it gets no alert colour — otherwise a fresh board would be a wall of amber and the
// colour would stop meaning anything.
function NextStep({ lead }: { lead: Lead }) {
  const t = useT();
  const overdue = (lead.overdueTasks ?? 0) > 0;
  if (!lead.nextActivityAt) {
    return (
      <span className="inline-flex items-center gap-1 text-muted-foreground" title={t("No next activity scheduled")}>
        <CircleDashed className="size-3 shrink-0" />
        {t("No next step")}
      </span>
    );
  }
  const label = nextStepLabel(lead.nextActivityKind, t);
  return (
    <span
      className={cn("inline-flex items-center gap-1", overdue ? OVERDUE_CLASSES : "text-foreground/80")}
      title={overdue ? t("{kind} is overdue", { kind: label }) : t("Next activity: {kind}", { kind: label })}
    >
      <CalendarClock className="size-3 shrink-0" />
      {/* The WORD "overdue" still ships with the amber: colour is never the only signal. */}
      {overdue ? `${t("{kind} overdue", { kind: label })} · ` : `${label} · `}
      {fmtBaku(lead.nextActivityAt, "dateTime", t.locale)}
    </span>
  );
}

type CardBodyProps = {
  lead: Lead;
  ghost: boolean;
  /** Set when the lead's current stage demands contact details it does not have. */
  missing: ContactField[];
};

// Just the card. Deliberately knows nothing about dragging, so the owned and read-only wrappers
// below cannot drift into looking different for any reason other than the lock itself.
function LeadCardBody({ lead, ghost, missing }: CardBodyProps) {
  const t = useT();
  const readOnly = lead.canEdit === false;
  return (
    <Card
      data-ghost={ghost || undefined}
      data-readonly={readOnly || undefined}
      className={cn(
        "mb-2 shadow-sm hover:shadow transition-shadow duration-150 border border-border",
        // A colleague's card is visibly quieter but NOT faded: this is a card you are meant to be
        // able to read — knowing a building is already being worked is the whole point of the
        // company-wide board. Opacity would make the title the hardest part to read.
        readOnly && "bg-muted/30",
        // The pending-move preview: the card is already drawn in the target column, but
        // dashed and faded says "not committed". No request has been sent at this point.
        ghost && "opacity-50 border-dashed shadow-none",
      )}
    >
      <CardContent className="p-3">
        <div className="font-medium text-sm text-foreground leading-snug mb-1">{lead.title}</div>
        {/* Contact + phone on one line — phone only when present. */}
        <div className="flex items-center gap-x-2 gap-y-0.5 flex-wrap text-xs text-muted-foreground mb-2">
          {lead.contactName ? (
            <span className="inline-flex items-center gap-1 min-w-0">
              <UserIcon className="size-3 shrink-0" />
              <span className="truncate">{lead.contactName}</span>
            </span>
          ) : null}
          {lead.phone && (
            <span className="inline-flex items-center gap-1">
              <Phone className="size-3 shrink-0" />
              <span className="tabular-nums">{lead.phone}</span>
            </span>
          )}
          {/* Grandfathered: already in a stage that now demands contact details. */}
          <MissingContactBadge fields={missing} />
        </div>
        <div className="flex items-center justify-between gap-2">
          {priorityBadge(lead.priority, t)}
          {lead.ownerName && lead.ownerName !== "—" && (
            <span className="text-[11px] text-muted-foreground max-w-[55%] text-right"><LeadPeople ownerName={lead.ownerName} assignees={lead.assignees} /></span>
          )}
        </div>
        {lead.lastNote && (
          <p className="mt-2 text-xs text-muted-foreground line-clamp-2 break-words" title={lead.lastNote}>
            {lead.lastNote}
          </p>
        )}
        {/* Footer: what already happened, and what happens next. The next step is always
            rendered — "No next step" is information too, and the row would otherwise vanish
            exactly on the leads that need attention. */}
        <div className="flex items-center gap-x-3 gap-y-1 flex-wrap mt-2 pt-2 border-t border-border/60 text-[11px] text-muted-foreground">
          {lead.lastActivityAt && (
            <span className="inline-flex items-center gap-1" title={t("Last activity")}>
              <Clock className="size-3 shrink-0" />
              {fmtDate(lead.lastActivityAt, t.locale)}
            </span>
          )}
          <NextStep lead={lead} />
          {/* The expected CLOSE date, which is a different thing from the next activity — kept,
              and now prefixed, because side by side the two were indistinguishable. */}
          {lead.nextDate && (
            <span className="inline-flex items-center gap-1" title={t("Expected close date")}>
              {t("Close {date}", { date: fmtDate(lead.nextDate, t.locale) ?? "" })}
            </span>
          )}
        </div>
        {/* READ-ONLY FOOTER. Who to go and talk to, in one chip, in the slate badge style the
            board already uses for "neutral fact". */}
        {readOnly && (
          <div className="mt-2">
            <Badge
              variant="outline"
              className="gap-1 text-slate-600 border-slate-300 bg-slate-50 dark:text-slate-400 dark:border-slate-600 dark:bg-slate-900 text-[11px] font-medium max-w-full"
            >
              <Lock className="size-3 shrink-0" aria-hidden />
              <span className="truncate">
                {t("Owned by {name}", { name: lead.ownerName ?? "—" })}
                {lead.teamName ? ` · ${t("Team {name}", { name: lead.teamName })}` : ""}
              </span>
            </Badge>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

// A lead this viewer owns (or administers): draggable.
//
// Drag only starts after a few px of pointer movement (see Board's PointerSensor
// activationConstraint), so a plain click still reaches the nested <Link> and opens the lead —
// press-and-drag still moves the card between stages.
function DraggableLeadCard(props: CardBodyProps) {
  const { attributes, listeners, setNodeRef, transform } = useDraggable({
    id: props.lead.id,
    data: { stageId: props.lead.stageId },
  });
  const style = transform ? { transform: `translate(${transform.x}px, ${transform.y}px)`, zIndex: 50 } : undefined;
  return (
    <div ref={setNodeRef} style={style} {...listeners} {...attributes} className="cursor-grab active:cursor-grabbing">
      <Link href={`/crm/${props.lead.id}`} className="block">
        <LeadCardBody {...props} />
      </Link>
    </div>
  );
}

// A colleague's lead: NO useDraggable AT ALL.
//
// Not "draggable with a not-allowed cursor". A disabled-looking drag handle is a lie on a mouse
// and invisible on a touch screen, where there is no cursor to change — the card would simply
// come loose and snap back with no explanation. Attaching no listeners means the card behaves
// exactly like what it is: a link you can read and open.
function StaticLeadCard(props: CardBodyProps) {
  return (
    <div className="cursor-pointer">
      <Link href={`/crm/${props.lead.id}`} className="block">
        <LeadCardBody {...props} />
      </Link>
    </div>
  );
}

function Column({
  stage,
  leads,
  ghostLeadId,
}: {
  stage: Stage;
  leads: Lead[];
  /** The lead being previewed into this column by an unconfirmed move, if any. */
  ghostLeadId?: string | null;
}) {
  const t = useT();
  const { setNodeRef, isOver } = useDroppable({ id: stage.id });
  // Server-computed per lead, so summing here stays hydration-safe.
  const overdue = leads.reduce((n, l) => n + (l.overdueTasks ?? 0), 0);
  const demandsContact = stageDemandsContact(stage);
  return (
    <div
      ref={setNodeRef}
      className={`flex-none w-64 rounded-lg border bg-muted/40 transition-colors duration-150 ${isOver ? "border-sky-400 bg-sky-50/60 dark:bg-sky-950/40" : "border-border"}`}
    >
      <div className="p-3 border-b border-border">
        <div className="flex items-center justify-between gap-2">
          <span className="font-semibold text-sm text-foreground inline-flex items-center gap-1.5 min-w-0">
            <span className="truncate">{stageName(t, stage.name)}</span>
            {/* Says WHY a drop here might be refused, before it is. */}
            {demandsContact && (
              <span
                className="shrink-0"
                title={t("Needs contact details: a lead cannot move here without a contact name and phone number.")}
              >
                <Contact className="size-3.5 text-muted-foreground" aria-label={t("Needs contact details")} />
              </span>
            )}
          </span>
          <span className="flex items-center gap-1.5">
            {overdue > 0 && (
              <span
                className={cn("inline-flex items-center gap-0.5 text-xs tabular-nums font-medium", OVERDUE_CLASSES)}
                title={t("{count} overdue", { count: overdue })}
                // title is not reliably announced on a <span>, and the bare number next to the
                // lead count would be meaningless without it.
                aria-label={t("{count} overdue", { count: overdue })}
              >
                <AlertTriangle className="size-3 shrink-0" aria-hidden />
                {overdue}
              </span>
            )}
            <Badge variant="secondary" className="text-xs tabular-nums font-medium">{leads.length}</Badge>
          </span>
        </div>
      </div>
      <div className="p-3 min-h-[60px]">
        {leads.map((l) => {
          const props: CardBodyProps = {
            lead: l,
            ghost: l.id === ghostLeadId,
            missing: demandsContact ? missingContactFields(l) : [],
          };
          return l.canEdit === false
            ? <StaticLeadCard key={l.id} {...props} />
            : <DraggableLeadCard key={l.id} {...props} />;
        })}
        {leads.length === 0 && (
          <p className="text-xs text-muted-foreground text-center py-4">{t("No leads yet")}</p>
        )}
      </div>
    </div>
  );
}

// Decides what toast (if any) follows a successful move, given the stage the lead landed on and
// whether moveLeadStage's auto-convert-to-account side effect actually succeeded. Won moves try
// to auto-create the account (see moveLeadStage in src/lib/tenant/leads.ts); the creation can
// fail and is swallowed server-side so the stage move still stands, so the board must surface
// that failure itself instead of reporting an unqualified success. Every other move (including
// LOST and any OPEN stage) keeps the existing silent-success behavior — no toast, just a refresh.
// Exported for testing.
export function moveResultToast(
  targetStage: Pick<Stage, "type"> | undefined,
  autoConverted: boolean,
  reason?: string,
  t: Translator = createTranslator("en"),
): { variant: "success" | "warning"; message: string } | null {
  if (targetStage?.type !== "WON") return null;
  if (autoConverted) return { variant: "success", message: t("Lead marked Won — building created.") };
  // `building_claimed`: the building is already held by someone else, so retrying as-is will fail
  // too — point at fixing the building name first. Anything else is a generic failure.
  return {
    variant: "warning",
    message:
      reason === "building_claimed"
        ? t("Lead marked Won, but no building was created: another salesperson already has it. Fix the building name, then use \"Convert to building\".")
        : t("Lead marked Won, but the building could not be created automatically. Use \"Convert to building\" to retry."),
  };
}

/** Everything a move can carry beyond the stage id. An empty object is a complete answer ("skip"). */
type MovePayload = { activity?: NextActivityPayload; note?: string; wonDetails?: WonDetailsPayload };

/** A failed move. `contactFields` present means the SERVER refused for want of contact details. */
type MoveFailure = { message: string; contactFields?: ContactField[] };

interface BoardProps {
  stages: Stage[];
  leads: Lead[];
  isAdmin?: boolean;
  /** Where the "Stages" link goes; carries the chosen `?teamId=`. */
  stagesHref?: string;
  searchQuery?: string;
  /** Rendered in the toolbar. Server-built so the URL stays the single source of truth. */
  teamSwitcher?: React.ReactNode;
  mineChip?: React.ReactNode;
  /** Shown above the columns — e.g. the "All teams" fallback note. */
  note?: React.ReactNode;
}

export function Board({
  stages, leads, isAdmin, stagesHref = "/crm/stages", searchQuery,
  teamSwitcher, mineChip, note,
}: BoardProps) {
  const t = useT();
  const router = useRouter();
  const [search, setSearch] = React.useState(searchQuery ?? "");
  // Require ~8px of pointer movement before a drag activates, so a plain click on a
  // card (which opens the lead via a nested <Link>) isn't swallowed as a drag start.
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 8 } }));

  // Contact details saved from the gate dialog in THIS session, before `router.refresh()` brings
  // the server's copy back. Without it the gate would re-open on the very move it just unblocked.
  const [contactPatch, setContactPatch] = React.useState<Record<string, { contactName: string; phone: string }>>({});
  const patchedLeads = React.useMemo(
    () => leads.map((l) => (contactPatch[l.id] ? { ...l, ...contactPatch[l.id] } : l)),
    [leads, contactPatch],
  );

  const filteredLeads = search
    ? patchedLeads.filter(
        (l) =>
          l.title.toLowerCase().includes(search.toLowerCase()) ||
          (l.contactName ?? "").toLowerCase().includes(search.toLowerCase())
      )
    : patchedLeads;

  // A drop into an OPEN stage that is waiting on its next activity. Holding it in state instead of
  // firing the request is the whole design: nothing is written until the dialog is confirmed, so
  // Cancel/Esc needs no undo — there is no server state to undo.
  const [pendingMove, setPendingMove] = React.useState<{ leadId: string; stage: Stage; wonDetails?: WonDetailsPayload } | null>(null);
  // A drop into a WON stage, waiting on the two Won questions (which come BEFORE the note dialog).
  const [wonAsk, setWonAsk] = React.useState<{ leadId: string; stage: Stage } | null>(null);
  const [submitting, setSubmitting] = React.useState(false);
  const [moveError, setMoveError] = React.useState<string | null>(null);

  // THE CONTACT GATE, and it opens BEFORE `pendingMove` — a move refused after the follow-up was
  // typed asks about the wrong thing. `activity` is set only on the stale-data path, where the
  // server refused a move that already carried every answer: the move is then retried with that
  // payload, so the typed values are not thrown away.
  const [contactGate, setContactGate] = React.useState<{
    leadId: string;
    stage: Stage;
    payload?: MovePayload;
    error?: string | null;
    fields?: ContactField[];
  } | null>(null);
  const [savingContact, setSavingContact] = React.useState(false);
  // A drop into a requiresMeeting stage, waiting on the meeting answers. One PATCH carries the
  // stageId and the meeting fields together, so nothing is written until it is confirmed.
  const [meetingAsk, setMeetingAsk] = React.useState<{ leadId: string; stage: Stage; error?: string | null } | null>(null);
  const [savingMeeting, setSavingMeeting] = React.useState(false);

  // Posts the move and reports the outcome. `nextActivity` rides along in the SAME request as the
  // stage change: the server writes both in one transaction, so there is no window in which the
  // lead is in its new stage with nothing scheduled.
  //
  // Returns the failure to act on, or null on success.
  async function postMove(
    leadId: string,
    toStageId: string,
    payload: MovePayload,
  ): Promise<MoveFailure | null> {
    const { activity: nextActivity, note, wonDetails } = payload;
    const res = await fetch(`/api/leads/${leadId}/move`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        toStageId,
        ...(nextActivity ? { nextActivity } : {}),
        ...(note ? { note } : {}),
        ...(wonDetails ? { wonDetails } : {}),
      }),
    });
    if (!res.ok) {
      const body = (await res.json().catch(() => ({}))) as { message?: string };
      // 400 contact_required: the client's `requiresContact` was stale (an admin ticked the box
      // while this board was open). Re-routed into the contact dialog rather than reported as a
      // failure, because it names something the user can fix in two fields.
      const contact = parseContactRefusal(res.status, body, t);
      if (contact) return { message: contact.message, contactFields: contact.fields };
      // One specific message per status. 409 building_claimed and a 400 rule text come from the
      // server (only it knows who holds the building / which rule), so they are used verbatim.
      return { message: moveFailureMessage(res.status, body?.message, t) };
    }
    // Body is `{ lead, autoConverted }` — see moveResultToast above for why this matters for
    // Won moves specifically.
    const { autoConverted, reason } = (await res.json()) as { autoConverted: boolean; reason?: string };
    const targetStage = stages.find((s) => s.id === toStageId);
    const outcome = moveResultToast(targetStage, autoConverted, reason, t);
    if (outcome?.variant === "success") toast.success(outcome.message);
    else if (outcome?.variant === "warning") toast.warning(outcome.message);
    // moveResultToast stays silent for every non-Won move; an OPEN move now has something worth
    // confirming, namely what got scheduled.
    else if (nextActivity && targetStage) toast.success(moveSuccessMessage(stageName(t, targetStage.name), nextActivity, t));
    return null;
  }

  /**
   * Everything after the contact question is settled. `payload` is set only when every other
   * question has already been answered (the stale-contact retry); otherwise the Won questions and
   * the note/follow-up dialog are asked first.
   */
  async function continueMove(leadId: string, stage: Stage, payload?: MovePayload) {
    if (!payload) {
      setMoveError(null);
      if (stageDemandsMeeting(stage)) setMeetingAsk({ leadId, stage });
      else if (stage.type === "WON") setWonAsk({ leadId, stage });
      else setPendingMove({ leadId, stage });
      return;
    }
    const failure = await postMove(leadId, stage.id, payload);
    if (failure?.contactFields) {
      setPendingMove(null);
      setContactGate({ leadId, stage, payload, error: failure.message, fields: failure.contactFields });
      return;
    }
    if (failure) {
      toast.error(failure.message);
      return;
    }
    setPendingMove(null);
    setMoveError(null);
    router.refresh();
  }

  async function handleDragEnd(event: DragEndEvent) {
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    const leadId = String(active.id);
    const toStageId = String(over.id);
    // DROPPED BACK WHERE IT CAME FROM. The guard above compares the LEAD id to the COLUMN id, so
    // it can never be equal and never catches this. Without this check, picking a card up and
    // changing your mind opened the un-skippable next-activity dialog, and confirming wrote a
    // "Moved from New to New" activity plus a task nobody asked for.
    const current = patchedLeads.find((l) => l.id === leadId);
    if (!current || current.stageId === toStageId) return;
    const targetStage = stages.find((s) => s.id === toStageId);
    if (!targetStage) return;
    // THE CONTACT GATE FIRST. Asking for a date and a title and then refusing the move over a
    // missing phone number is the one ordering guaranteed to waste the typing.
    if (needsContactGate(targetStage, current, current.canEdit !== false)) {
      setContactGate({ leadId, stage: targetStage });
      return;
    }
    await continueMove(leadId, targetStage);
  }

  async function handleConfirmContact(contact: ContactPayload) {
    if (!contactGate) return;
    const { leadId, stage, payload } = contactGate;
    setSavingContact(true);
    const res = await fetch(`/api/leads/${leadId}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ contactName: contact.contactName, phone: contact.phone, ...(contact.email ? { email: contact.email } : {}) }),
    });
    setSavingContact(false);
    if (!res.ok) {
      const body = (await res.json().catch(() => ({}))) as { message?: string };
      // Inline, with the typed values still on screen. The lead has NOT moved.
      setContactGate({ ...contactGate, error: serverText(t, body?.message, t("Couldn't save the contact details. Please try again.")), fields: [] });
      return;
    }
    setContactPatch((prev) => ({ ...prev, [leadId]: { contactName: contact.contactName, phone: contact.phone } }));
    setContactGate(null);
    await continueMove(leadId, stage, payload);
  }

  async function handleConfirmMeeting(meeting: MeetingPayload) {
    if (!meetingAsk) return;
    const { leadId, stage } = meetingAsk;
    setSavingMeeting(true);
    const res = await fetch(`/api/leads/${leadId}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ stageId: stage.id, ...meeting }),
    });
    setSavingMeeting(false);
    if (!res.ok) {
      const body = (await res.json().catch(() => ({}))) as { message?: string };
      // Inline, typed values kept. The lead has NOT moved.
      setMeetingAsk({ ...meetingAsk, error: serverText(t, body?.message, t("Couldn't save the meeting. Please try again.")) });
      return;
    }
    setMeetingAsk(null);
    router.refresh();
  }

  // Sends the move once every question is answered. A failure leaves the dialog open with its
  // values and the ghost card in place — the lead has NOT moved.
  async function submitPendingMove(payload: MovePayload) {
    if (!pendingMove) return;
    setSubmitting(true);
    const failure = await postMove(pendingMove.leadId, pendingMove.stage.id, payload);
    setSubmitting(false);
    if (failure?.contactFields) {
      // Stale `requiresContact`. The whole payload rides along so the move can be retried the
      // moment the contact is saved — nothing typed is lost.
      const { leadId, stage } = pendingMove;
      setPendingMove(null);
      setContactGate({ leadId, stage, payload, error: failure.message, fields: failure.contactFields });
      return;
    }
    if (failure) {
      setMoveError(failure.message);
      return;
    }
    setPendingMove(null);
    setMoveError(null);
    router.refresh();
  }

  function handleConfirmPendingMove(activity: NextActivityPayload | undefined, note?: string) {
    return submitPendingMove({ activity, note, wonDetails: pendingMove?.wonDetails });
  }

  function handleSkipPendingMove() {
    return submitPendingMove({ wonDetails: pendingMove?.wonDetails });
  }

  function handleConfirmWon(wonDetails: WonDetailsPayload) {
    if (!wonAsk) return;
    // Nothing is sent yet: the note dialog is the last step, and it carries these answers along.
    setPendingMove({ leadId: wonAsk.leadId, stage: wonAsk.stage, wonDetails });
    setWonAsk(null);
  }

  // Where the board thinks each lead sits right now. Exactly one lead can be overridden, and only
  // while one of its dialogs is open; both states are cleared on cancel, so this collapses back by
  // itself.
  const preview = pendingMove ?? wonAsk ?? contactGate ?? meetingAsk;
  const displayedLeads = preview
    ? filteredLeads.map((l) => (l.id === preview.leadId ? { ...l, stageId: preview.stage.id } : l))
    : filteredLeads;
  const gateLead = contactGate ? patchedLeads.find((l) => l.id === contactGate.leadId) : undefined;

  return (
    <div className="space-y-4">
      {/* Toolbar */}
      <div className="flex flex-wrap items-center gap-3">
        {/* View toggle */}
        <div className="flex items-center rounded-md border border-border bg-background overflow-hidden">
          <span className="flex items-center gap-1.5 px-3 py-1.5 text-sm font-medium bg-primary text-primary-foreground">
            <LayoutGrid className="h-3.5 w-3.5" />
            {t("Board")}
          </span>
          <Link
            href="/crm/list"
            className="flex items-center gap-1.5 px-3 py-1.5 text-sm text-muted-foreground hover:text-foreground hover:bg-muted/50 transition-colors duration-150"
          >
            <List className="h-3.5 w-3.5" />
            {t("List")}
          </Link>
        </div>

        {mineChip}
        {teamSwitcher}

        {/* Search */}
        <div className="flex-1 max-w-xs">
          <Input
            aria-label={t("Search leads")}
            placeholder={t("Search leads...")}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="h-8 text-sm"
          />
        </div>

        <div className="ml-auto flex items-center gap-2">
          {isAdmin && (
            <Link
              href={stagesHref}
              className={cn(buttonVariants({ variant: "ghost", size: "sm" }), "text-muted-foreground")}
            >
              <Settings2 className="h-4 w-4 mr-1.5" />
              {t("Stages")}
            </Link>
          )}
          <Link
            href="/crm/list#new"
            className={cn(buttonVariants({ size: "sm" }))}
          >
            <Plus className="h-4 w-4 mr-1.5" />
            {t("New Lead")}
          </Link>
        </div>
      </div>

      {note}

      {/* Kanban columns */}
      <DndContext sensors={sensors} onDragEnd={handleDragEnd}>
        <div className="flex gap-4 overflow-x-auto pb-4">
          {stages.map((stage) => (
            <Column
              key={stage.id}
              stage={stage}
              leads={displayedLeads.filter((l) => l.stageId === stage.id)}
              ghostLeadId={preview?.stage.id === stage.id ? preview.leadId : null}
            />
          ))}
          {stages.length === 0 && (
            <div className="flex-1 flex flex-col items-center justify-center py-16 text-center">
              <p className="text-muted-foreground text-sm mb-3">{t("No stages configured yet.")}</p>
              {isAdmin && (
                <Link href={stagesHref} className={cn(buttonVariants({ variant: "outline", size: "sm" }))}>
                  {t("Configure stages")}
                </Link>
              )}
            </div>
          )}
        </div>
      </DndContext>

      {/* THE CONTACT GATE COMES FIRST, and while it is open the next-activity dialog stays
          unmounted — two stacked dialogs would hide which question is actually being asked. */}
      {contactGate && (
        <ContactDialog
          open
          stageName={stageName(t, contactGate.stage.name)}
          lead={gateLead ?? {}}
          submitting={savingContact}
          error={contactGate.error}
          errorFields={contactGate.fields}
          onCancel={() => {
            if (savingContact) return;
            // Nothing was written: no PATCH, no move. The card snaps back on its own because the
            // preview override goes with this state.
            setContactGate(null);
          }}
          onConfirm={handleConfirmContact}
        />
      )}

      {/* Mounted only while a move is pending, which is also what keeps the dialog's clock reads
          (today, the default date) out of the server render. */}
      {meetingAsk && !contactGate && (
        <MeetingDialog
          open
          stageName={stageName(t, meetingAsk.stage.name)}
          submitting={savingMeeting}
          error={meetingAsk.error}
          onCancel={() => { if (!savingMeeting) setMeetingAsk(null); }}
          onConfirm={handleConfirmMeeting}
        />
      )}

      {wonAsk && !contactGate && (
        <WonDetailsDialog
          open
          stageName={stageName(t, wonAsk.stage.name)}
          onCancel={() => setWonAsk(null)}
          onConfirm={handleConfirmWon}
        />
      )}

      {pendingMove && !contactGate && (
        <NextActivityDialog
          open
          stageName={stageName(t, pendingMove.stage.name)}
          stageType={pendingMove.stage.type === "WON" || pendingMove.stage.type === "LOST" ? pendingMove.stage.type : "OPEN"}
          submitting={submitting}
          error={moveError}
          onCancel={() => {
            if (submitting) return;
            // No request was ever sent, so the card simply snaps back to its original column.
            setPendingMove(null);
            setMoveError(null);
          }}
          onConfirm={handleConfirmPendingMove}
          onSkip={handleSkipPendingMove}
        />
      )}
    </div>
  );
}

// Re-exported so the list view and the lead page can mark the same grandfathered leads without
// each importing the gate module separately.
export { isMissingContact };
