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
  AlertTriangle, User as UserIcon,
} from "lucide-react";
import { fmtBaku } from "@/lib/baku-time";
import {
  MOVE_FAILED_MESSAGE,
  moveSuccessMessage,
  NEXT_ACTIVITY_KINDS,
  NextActivityDialog,
  type NextActivityPayload,
} from "./NextActivityDialog";

type Stage = { id: string; name: string; probability: number; type: string };
type Lead = {
  id: string;
  title: string;
  stageId: string;
  contactName: string;
  priority?: string;
  phone?: string | null;
  ownerName?: string;
  lastActivityAt?: string | null;
  nextDate?: string | null;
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
const KIND_LABELS: Record<string, string> = Object.fromEntries(
  NEXT_ACTIVITY_KINDS.map((k) => [k.kind, k.label]),
);
function nextStepLabel(kind?: string | null): string {
  return (kind && KIND_LABELS[kind]) || "Next";
}

// Baku-local "01 Dec 2026".
//
// This used to pass `timeZone: "UTC"`, a deliberate pin to the wrong zone: Baku is four hours
// ahead, so between 00:00 and 04:00 Baku every date on the board rendered as the day before.
function fmtDate(iso?: string | null): string | null {
  if (!iso) return null;
  return fmtBaku(iso, "date");
}

function priorityBadge(priority?: string) {
  switch (priority) {
    case "HIGH":
      return <Badge variant="outline" className="text-amber-700 border-amber-300 bg-amber-50 dark:text-amber-400 dark:border-amber-700 dark:bg-amber-950 text-[11px] font-medium">HIGH</Badge>;
    case "LOW":
      return <Badge variant="outline" className="text-slate-600 border-slate-300 bg-slate-50 dark:text-slate-400 dark:border-slate-600 dark:bg-slate-900 text-[11px] font-medium">LOW</Badge>;
    default:
      return <Badge variant="outline" className="text-sky-700 border-sky-300 bg-sky-50 dark:text-sky-400 dark:border-sky-700 dark:bg-sky-950 text-[11px] font-medium">MEDIUM</Badge>;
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
  const overdue = (lead.overdueTasks ?? 0) > 0;
  if (!lead.nextActivityAt) {
    return (
      <span className="inline-flex items-center gap-1 text-muted-foreground" title="No next activity scheduled">
        <CircleDashed className="size-3 shrink-0" />
        No next step
      </span>
    );
  }
  const label = nextStepLabel(lead.nextActivityKind);
  return (
    <span
      className={cn("inline-flex items-center gap-1", overdue ? OVERDUE_CLASSES : "text-foreground/80")}
      title={overdue ? `${label} is overdue` : `Next activity: ${label}`}
    >
      <CalendarClock className="size-3 shrink-0" />
      {/* The WORD "overdue" still ships with the amber: colour is never the only signal. */}
      {overdue ? `${label} overdue · ` : `${label} · `}
      {fmtBaku(lead.nextActivityAt, "dateTime")}
    </span>
  );
}

function LeadCard({ lead, ghost = false }: { lead: Lead; ghost?: boolean }) {
  // Drag only starts after a few px of pointer movement (see Board's PointerSensor
  // activationConstraint), so a plain click still reaches the nested <Link> below and
  // opens the lead — press-and-drag still moves the card between stages.
  const { attributes, listeners, setNodeRef, transform } = useDraggable({ id: lead.id, data: { stageId: lead.stageId } });
  const style = transform ? { transform: `translate(${transform.x}px, ${transform.y}px)`, zIndex: 50 } : undefined;
  return (
    <div
      ref={setNodeRef}
      style={style}
      {...listeners}
      {...attributes}
      className="cursor-grab active:cursor-grabbing"
    >
      <Link href={`/crm/${lead.id}`} className="block">
        <Card
          data-ghost={ghost || undefined}
          className={cn(
            "mb-2 shadow-sm hover:shadow transition-shadow duration-150 border border-border",
            // The pending-move preview: the card is already drawn in the target column, but
            // dashed and faded says "not committed". No request has been sent at this point.
            ghost && "opacity-50 border-dashed shadow-none",
          )}
        >
          <CardContent className="p-3">
            <div className="font-medium text-sm text-foreground leading-snug mb-1">{lead.title}</div>
            {/* Contact + phone on one line — phone only when present. */}
            <div className="flex items-center gap-x-2 gap-y-0.5 flex-wrap text-xs text-muted-foreground mb-2">
              <span className="inline-flex items-center gap-1 min-w-0">
                <UserIcon className="size-3 shrink-0" />
                <span className="truncate">{lead.contactName}</span>
              </span>
              {lead.phone && (
                <span className="inline-flex items-center gap-1">
                  <Phone className="size-3 shrink-0" />
                  <span className="tabular-nums">{lead.phone}</span>
                </span>
              )}
            </div>
            <div className="flex items-center justify-between gap-2">
              {priorityBadge(lead.priority)}
              {lead.ownerName && lead.ownerName !== "—" && (
                <span className="text-[11px] text-muted-foreground truncate max-w-[55%] text-right">{lead.ownerName}</span>
              )}
            </div>
            {/* Footer: what already happened, and what happens next. The next step is always
                rendered — "No next step" is information too, and the row would otherwise vanish
                exactly on the leads that need attention. */}
            <div className="flex items-center gap-x-3 gap-y-1 flex-wrap mt-2 pt-2 border-t border-border/60 text-[11px] text-muted-foreground">
              {lead.lastActivityAt && (
                <span className="inline-flex items-center gap-1" title="Last activity">
                  <Clock className="size-3 shrink-0" />
                  {fmtDate(lead.lastActivityAt)}
                </span>
              )}
              <NextStep lead={lead} />
              {/* The expected CLOSE date, which is a different thing from the next activity — kept,
                  and now prefixed, because side by side the two were indistinguishable. */}
              {lead.nextDate && (
                <span className="inline-flex items-center gap-1" title="Expected close date">
                  Close {fmtDate(lead.nextDate)}
                </span>
              )}
            </div>
          </CardContent>
        </Card>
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
  const { setNodeRef, isOver } = useDroppable({ id: stage.id });
  // Server-computed per lead, so summing here stays hydration-safe.
  const overdue = leads.reduce((n, l) => n + (l.overdueTasks ?? 0), 0);
  return (
    <div
      ref={setNodeRef}
      className={`flex-none w-64 rounded-lg border bg-muted/40 transition-colors duration-150 ${isOver ? "border-sky-400 bg-sky-50/60 dark:bg-sky-950/40" : "border-border"}`}
    >
      <div className="p-3 border-b border-border">
        <div className="flex items-center justify-between gap-2">
          <span className="font-semibold text-sm text-foreground">{stage.name}</span>
          <span className="flex items-center gap-1.5">
            {overdue > 0 && (
              <span
                className={cn("inline-flex items-center gap-0.5 text-xs tabular-nums font-medium", OVERDUE_CLASSES)}
                title={`${overdue} overdue`}
                // title is not reliably announced on a <span>, and the bare number next to the
                // lead count would be meaningless without it.
                aria-label={`${overdue} overdue`}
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
        {leads.map((l) => (
          <LeadCard key={l.id} lead={l} ghost={l.id === ghostLeadId} />
        ))}
        {leads.length === 0 && (
          <p className="text-xs text-muted-foreground text-center py-4">No leads yet</p>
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
): { variant: "success" | "warning"; message: string } | null {
  if (targetStage?.type !== "WON") return null;
  if (autoConverted) return { variant: "success", message: "Lead marked Won — account created." };
  // `building_claimed`: the building is already held by someone else, so retrying as-is will fail
  // too — point at fixing the building name first. Anything else is a generic failure.
  return {
    variant: "warning",
    message:
      reason === "building_claimed"
        ? 'Lead marked Won, but no account was created: another salesperson already has this building. Fix the building name, then use "Convert to Account".'
        : 'Lead marked Won, but the account could not be created automatically. Use "Convert to Account" to retry.',
  };
}

interface BoardProps {
  stages: Stage[];
  leads: Lead[];
  isAdmin?: boolean;
  /** Where the "Stages" link goes; the owner passes one carrying the chosen `?teamId=`. */
  stagesHref?: string;
  searchQuery?: string;
}

export function Board({ stages, leads, isAdmin, stagesHref = "/crm/stages", searchQuery }: BoardProps) {
  const router = useRouter();
  const [search, setSearch] = React.useState(searchQuery ?? "");
  // Require ~8px of pointer movement before a drag activates, so a plain click on a
  // card (which opens the lead via a nested <Link>) isn't swallowed as a drag start.
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 8 } }));

  const filteredLeads = search
    ? leads.filter(
        (l) =>
          l.title.toLowerCase().includes(search.toLowerCase()) ||
          l.contactName.toLowerCase().includes(search.toLowerCase())
      )
    : leads;

  // A drop into an OPEN stage that is waiting on its next activity. Holding it in state instead of
  // firing the request is the whole design: nothing is written until the dialog is confirmed, so
  // Cancel/Esc needs no undo — there is no server state to undo.
  const [pendingMove, setPendingMove] = React.useState<{ leadId: string; stage: Stage } | null>(null);
  const [submitting, setSubmitting] = React.useState(false);
  const [moveError, setMoveError] = React.useState<string | null>(null);

  // Posts the move and reports the outcome. `nextActivity` rides along in the SAME request as the
  // stage change: the server writes both in one transaction, so there is no window in which the
  // lead is in its new stage with nothing scheduled.
  //
  // Returns the error to show inline, or null on success.
  async function postMove(
    leadId: string,
    toStageId: string,
    nextActivity?: NextActivityPayload,
  ): Promise<string | null> {
    const res = await fetch(`/api/leads/${leadId}/move`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ toStageId, ...(nextActivity ? { nextActivity } : {}) }),
    });
    if (!res.ok) {
      // 409 building_claimed carries a message only the server can write (it names who holds the
      // building), so it is surfaced verbatim rather than flattened into the generic retry text.
      const body = (await res.json().catch(() => ({}))) as { message?: string };
      return res.status === 409 && body?.message ? body.message : MOVE_FAILED_MESSAGE;
    }
    // Body is `{ lead, autoConverted }` — see moveResultToast above for why this matters for
    // Won moves specifically.
    const { autoConverted, reason } = (await res.json()) as { autoConverted: boolean; reason?: string };
    const targetStage = stages.find((s) => s.id === toStageId);
    const outcome = moveResultToast(targetStage, autoConverted, reason);
    if (outcome?.variant === "success") toast.success(outcome.message);
    else if (outcome?.variant === "warning") toast.warning(outcome.message);
    // moveResultToast stays silent for every non-Won move; an OPEN move now has something worth
    // confirming, namely what got scheduled.
    else if (nextActivity && targetStage) toast.success(moveSuccessMessage(targetStage.name, nextActivity));
    return null;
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
    const current = leads.find((l) => l.id === leadId);
    if (current?.stageId === toStageId) return;
    const targetStage = stages.find((s) => s.id === toStageId);
    // Won and Lost are terminal: the server ignores `nextActivity` for them, and there is nothing
    // left to follow up. They keep the original fire-and-refresh path untouched.
    if (targetStage && targetStage.type !== "WON" && targetStage.type !== "LOST") {
      setMoveError(null);
      setPendingMove({ leadId, stage: targetStage });
      return;
    }
    const error = await postMove(leadId, toStageId);
    if (error) toast.error(error);
    router.refresh();
  }

  async function handleConfirmPendingMove(activity: NextActivityPayload) {
    if (!pendingMove) return;
    setSubmitting(true);
    const error = await postMove(pendingMove.leadId, pendingMove.stage.id, activity);
    setSubmitting(false);
    if (error) {
      // The dialog stays open with the typed values, and the ghost card stays in the target column
      // until the user cancels or retries — the lead has NOT moved.
      setMoveError(error);
      return;
    }
    setPendingMove(null);
    setMoveError(null);
    router.refresh();
  }

  // Where the board thinks each lead sits right now. Exactly one lead can be overridden, and only
  // while its dialog is open; `pendingMove` is cleared on cancel, so this collapses back by itself.
  const displayedLeads = pendingMove
    ? filteredLeads.map((l) =>
        l.id === pendingMove.leadId ? { ...l, stageId: pendingMove.stage.id } : l,
      )
    : filteredLeads;

  return (
    <div className="space-y-4">
      {/* Toolbar */}
      <div className="flex flex-wrap items-center gap-3">
        {/* View toggle */}
        <div className="flex items-center rounded-md border border-border bg-background overflow-hidden">
          <span className="flex items-center gap-1.5 px-3 py-1.5 text-sm font-medium bg-primary text-primary-foreground">
            <LayoutGrid className="h-3.5 w-3.5" />
            Board
          </span>
          <Link
            href="/crm/list"
            className="flex items-center gap-1.5 px-3 py-1.5 text-sm text-muted-foreground hover:text-foreground hover:bg-muted/50 transition-colors duration-150"
          >
            <List className="h-3.5 w-3.5" />
            List
          </Link>
        </div>

        {/* Search */}
        <div className="flex-1 max-w-xs">
          <Input
            aria-label="Search leads"
            placeholder="Search leads..."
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
              Stages
            </Link>
          )}
          <Link
            href="/crm/list#new"
            className={cn(buttonVariants({ size: "sm" }))}
          >
            <Plus className="h-4 w-4 mr-1.5" />
            New Lead
          </Link>
        </div>
      </div>

      {/* Kanban columns */}
      <DndContext sensors={sensors} onDragEnd={handleDragEnd}>
        <div className="flex gap-4 overflow-x-auto pb-4">
          {stages.map((stage) => (
            <Column
              key={stage.id}
              stage={stage}
              leads={displayedLeads.filter((l) => l.stageId === stage.id)}
              ghostLeadId={pendingMove?.stage.id === stage.id ? pendingMove.leadId : null}
            />
          ))}
          {stages.length === 0 && (
            <div className="flex-1 flex flex-col items-center justify-center py-16 text-center">
              <p className="text-muted-foreground text-sm mb-3">No stages configured yet.</p>
              {isAdmin && (
                <Link href={stagesHref} className={cn(buttonVariants({ variant: "outline", size: "sm" }))}>
                  Configure stages
                </Link>
              )}
            </div>
          )}
        </div>
      </DndContext>

      {/* Mounted only while a move is pending, which is also what keeps the dialog's clock reads
          (today, the default date) out of the server render. */}
      {pendingMove && (
        <NextActivityDialog
          open
          stageName={pendingMove.stage.name}
          submitting={submitting}
          error={moveError}
          onCancel={() => {
            if (submitting) return;
            // No request was ever sent, so the card simply snaps back to its original column.
            setPendingMove(null);
            setMoveError(null);
          }}
          onConfirm={handleConfirmPendingMove}
        />
      )}
    </div>
  );
}
