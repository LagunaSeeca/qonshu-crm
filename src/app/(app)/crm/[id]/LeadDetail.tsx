"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import {
  MessageSquare,
  Phone,
  Calendar,
  Mail,
  ArrowRightLeft,
  CheckCircle2,
  Circle,
  Paperclip,
  Upload,
  AlertCircle,
  Trash2,
} from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Separator } from "@/components/ui/separator";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { OwnerSelectItems } from "@/components/OwnerSelectItems";
import { PageHeader } from "@/components/PageHeader";
import { useT } from "@/lib/i18n/client";
import { createTranslator, type MessageKey, type Translator } from "@/lib/i18n/core";
import { fmtBaku } from "@/lib/baku-time";
import { rich } from "@/lib/i18n/rich";
import { serverText, stageName } from "@/lib/i18n/server-text";
import { LeadAssignees } from "./LeadAssignees";
import {
  moveFailureMessage,
  moveSuccessMessage,
  NextActivityDialog,
  type NextActivityPayload,
} from "../NextActivityDialog";
import { WonDetailsDialog, type WonDetailsPayload } from "../WonDetailsDialog";
import {
  ContactDialog,
  needsContactGate,
  parseContactRefusal,
  type ContactField,
  type ContactPayload,
} from "../ContactGate";
import { MeetingDialog, MeetingSummary, stageDemandsMeeting, type LeadMeeting, type MeetingPayload } from "../MeetingGate";

type Stage = {
  id: string; name: string; type: string;
  /** This stage will not hold a lead with no contact name or phone. See ContactGate. */
  requiresContact?: boolean;
  /** This stage ("Meeting Done") needs a meeting date + note. See MeetingGate. */
  requiresMeeting?: boolean;
};
/** Everything a move can carry beyond the stage id. An empty object is a complete answer ("skip"). */
type MovePayload = { activity?: NextActivityPayload; note?: string; wonDetails?: WonDetailsPayload };
type MoveFailure = { message: string; contactFields?: ContactField[] };
type Activity = { id: string; kind: string; body: string; outcome: string | null; occurredAt: string; authorId: string | null };
type Task = { id: string; title: string; dueDate: string | null; done: boolean };
type Attachment = { id: string; filename: string; size: number; mime: string };
type Member = { id: string; name: string };

type Lead = {
  id: string;
  title: string;
  contactName: string | null;
  email: string | null;
  phone: string | null;
  companyName: string | null;
  priority: string;
  stageId: string;
  lostReason: string | null;
  ownerId?: string;
  teamId?: string;
};

type Props = {
  lead: Lead;
  /** The lead's meeting fields. Absent until the backend sends them. */
  meeting?: LeadMeeting;
  stages: Stage[];
  activities: Activity[];
  tasks: Task[];
  attachments: Attachment[];
  members: Member[];
  /** People this viewer may reassign the lead to. Only used when `isAdmin`. */
  owners?: { id: string; name: string; teamId: string | null; teamName: string | null }[];
  /** Everyone on the lead besides its owner. */
  assignees?: Member[];
  /** People who can be added. ABSENT for a viewer who may not change the list. */
  assigneeCandidates?: Member[];
  /** SUPER_ADMIN only: the teams to choose from when the owner takes the lead THEMSELVES. */
  teams?: { id: string; name: string }[];
  /** Only admins (team admin / owner) may change the owner; a member never sees the picker. */
  isAdmin?: boolean;
  /** Owner, team admin or super admin: may delete this lead. */
  canDelete?: boolean;
  /** The owner sees several teams, so the picker groups people by team. */
  groupOwners?: boolean;
};

const ACTIVITY_KINDS = ["NOTE", "CALL", "MEETING", "EMAIL"] as const;
const PRIORITIES = ["LOW", "MEDIUM", "HIGH"] as const;
const PRIORITY_KEYS = { LOW: "Low", MEDIUM: "Medium", HIGH: "High" } as const satisfies Record<string, MessageKey>;
const ACTIVITY_KIND_KEYS = { NOTE: "Note", CALL: "Call", MEETING: "Meeting", EMAIL: "Email" } as const satisfies Record<string, MessageKey>;

function activityIcon(kind: string) {
  switch (kind) {
    case "CALL": return <Phone className="size-3.5 text-sky-600 dark:text-sky-400" />;
    case "MEETING": return <Calendar className="size-3.5 text-violet-600 dark:text-violet-400" />;
    case "EMAIL": return <Mail className="size-3.5 text-amber-600 dark:text-amber-400" />;
    case "STAGE_CHANGE": return <ArrowRightLeft className="size-3.5 text-slate-500" />;
    default: return <MessageSquare className="size-3.5 text-slate-500" />;
  }
}

function PriorityBadge({ priority }: { priority: string }) {
  const t = useT();
  switch (priority) {
    case "HIGH":
      return <Badge variant="outline" className="text-amber-700 border-amber-300 bg-amber-50 dark:text-amber-400 dark:border-amber-700 dark:bg-amber-950 font-medium">{t.dyn("HIGH")}</Badge>;
    case "LOW":
      return <Badge variant="outline" className="text-slate-600 border-slate-300 bg-slate-50 dark:text-slate-400 dark:border-slate-600 dark:bg-slate-900 font-medium">{t.dyn("LOW")}</Badge>;
    default:
      return <Badge variant="outline" className="text-sky-700 border-sky-300 bg-sky-50 dark:text-sky-400 dark:border-sky-700 dark:bg-sky-950 font-medium">{t.dyn("MEDIUM")}</Badge>;
  }
}

function isOverdue(dueDate: string | null, done: boolean) {
  if (!dueDate || done) return false;
  return new Date(dueDate) < new Date();
}

// Decides what toast (if any) follows a successful stage move, given the stage the lead landed
// on and whether moveLeadStage's auto-convert-to-account side effect actually succeeded. Won
// moves try to auto-create the account (see moveLeadStage in src/lib/tenant/leads.ts); the
// creation can fail and is swallowed server-side so the stage move still stands, so this page
// must surface that failure itself instead of reporting an unqualified success. Every other move
// (including LOST and any OPEN stage) keeps the existing silent-success behavior — no toast, just
// a refresh. Exported for testing.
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
        ? t('Lead marked Won, but no building was created: another salesperson already has it. Fix the building name, then use "Convert to building".')
        : t('Lead marked Won, but the building could not be created automatically. Use "Convert to building" to retry.'),
  };
}

export function LeadDetail({ lead, meeting = {}, stages, activities, tasks, attachments, members, owners = [], assignees = [], assigneeCandidates, teams = [], isAdmin = false, canDelete = false, groupOwners = false }: Props) {
  const t = useT();
  const router = useRouter();
  const PRIORITY_LABELS: Record<string, string> = Object.fromEntries(Object.entries(PRIORITY_KEYS).map(([k, v]) => [k, t(v)]));
  const ACTIVITY_KIND_LABELS: Record<string, string> = Object.fromEntries(Object.entries(ACTIVITY_KIND_KEYS).map(([k, v]) => [k, t(v)]));

  // Lead fields
  const [title, setTitle] = useState(lead.title);
  const [contactName, setContactName] = useState(lead.contactName ?? "");
  const [email, setEmail] = useState(lead.email ?? "");
  const [phone, setPhone] = useState(lead.phone ?? "");
  const [companyName, setCompanyName] = useState(lead.companyName ?? "");
  const [priority, setPriority] = useState(lead.priority);
  const [stageId, setStageId] = useState(lead.stageId);
  const [ownerId, setOwnerId] = useState(lead.ownerId ?? "");
  // The one owner option with no team of its own is the super admin naming THEMSELVES. A lead
  // always belongs to a team, so that choice asks for one; it defaults to the team the lead is
  // already in, which is also what the server falls back to when no teamId is posted — picking
  // the current owner again can therefore never transfer the lead as a side effect.
  const [teamChoice, setTeamChoice] = useState(lead.teamId ?? "");
  const needsTeamChoice = owners.some((o) => o.id === ownerId && o.teamId === null);
  const [saving, setSaving] = useState(false);

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    const res = await fetch(`/api/leads/${lead.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        title, contactName, email: email || null, phone: phone || null, companyName, priority,
        ...(isAdmin && ownerId && ownerId !== lead.ownerId
          ? { ownerId, ...(needsTeamChoice && teamChoice ? { teamId: teamChoice } : {}) }
          : {}),
      }),
    });
    setSaving(false);
    if (!res.ok) {
      // 409 building_claimed: another salesperson already registered that building. Show the
      // server's message as-is; the form keeps the typed name so it can be edited and resubmitted.
      const body = await res.json().catch(() => ({}));
      toast.error(res.status === 409 && body?.message ? serverText(t, body.message, t("Failed to save. Please try again.")) : t("Failed to save. Please try again."));
      return;
    }
    toast.success(t("Lead saved."));
    router.refresh();
  }

  // THE MOVE FLOW, same order as the board: contact details FIRST (a refusal after the user has
  // typed a follow-up wastes the typing), then the two Won questions for a WON stage, then the
  // note / optional follow-up dialog. Nothing is sent until the last one is confirmed or skipped.
  const [pendingStage, setPendingStage] = useState<{ stage: Stage; wonDetails?: WonDetailsPayload } | null>(null);
  const [wonAsk, setWonAsk] = useState<Stage | null>(null);
  const [contactGate, setContactGate] = useState<{
    stage: Stage; payload?: MovePayload;
    // The reason already typed for a LOST move, carried through the stale-gate retry so it is not lost.
    lostReason?: string | null;
    error?: string | null; fields?: ContactField[];
  } | null>(null);
  const [savingContact, setSavingContact] = useState(false);
  // Contact details saved from the gate in THIS session, before router.refresh() brings the
  // server's copy back; without it the gate would re-open on the move it just unblocked.
  const [savedContact, setSavedContact] = useState<{ contactName: string; phone: string } | null>(null);
  // Meeting dialog: opened by a move into a requiresMeeting stage (`stage` set) or by "Edit meeting".
  const [meetingAsk, setMeetingAsk] = useState<{ stage: Stage | null; error?: string | null } | null>(null);
  const [savingMeeting, setSavingMeeting] = useState(false);
  const [moving, setMoving] = useState(false);
  const [moveError, setMoveError] = useState<string | null>(null);

  // Posts the move. Everything rides in the SAME request as the stage change — the server writes
  // it in one transaction. Returns the failure to act on, or null on success.
  async function postMove(
    toStageId: string,
    lostReason: string | null,
    payload: MovePayload,
  ): Promise<MoveFailure | null> {
    const { activity: nextActivity, note, wonDetails } = payload;
    const res = await fetch(`/api/leads/${lead.id}/move`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        toStageId,
        lostReason,
        ...(nextActivity ? { nextActivity } : {}),
        ...(note ? { note } : {}),
        ...(wonDetails ? { wonDetails } : {}),
      }),
    });
    if (!res.ok) {
      const body = (await res.json().catch(() => ({}))) as { message?: string };
      // 400 contact_required: the client's `requiresContact` was stale. Re-routed into the contact
      // dialog rather than reported as a failure, because the user can fix it in two fields.
      const contact = parseContactRefusal(res.status, body, t);
      if (contact) return { message: contact.message, contactFields: contact.fields };
      return { message: moveFailureMessage(res.status, body?.message, t) };
    }
    // Body is `{ lead, autoConverted }` — see moveResultToast above for why this matters for
    // Won moves specifically.
    const { autoConverted, reason } = (await res.json()) as { autoConverted: boolean; reason?: string };
    const targetStage = stages.find((s) => s.id === toStageId);
    const outcome = moveResultToast(targetStage, autoConverted, reason, t);
    if (outcome?.variant === "success") toast.success(outcome.message);
    else if (outcome?.variant === "warning") toast.warning(outcome.message);
    else if (nextActivity && targetStage) toast.success(moveSuccessMessage(stageName(t, targetStage.name), nextActivity, t));
    return null;
  }

  function clearMove() {
    setPendingStage(null);
    setWonAsk(null);
    setContactGate(null);
    setMoveError(null);
  }

  /** Once the contact question is settled: the Won questions, or straight to the note dialog. */
  function continueMove(target: Stage) {
    setMoveError(null);
    if (stageDemandsMeeting(target)) setMeetingAsk({ stage: target });
    else if (target.type === "WON") setWonAsk(target);
    else setPendingStage({ stage: target });
  }

  async function handleMove(toStageId: string) {
    setStageId(toStageId);
    const target = stages.find((s) => s.id === toStageId);
    if (!target) {
      const failure = await postMove(toStageId, null, {});
      if (failure) {
        toast.error(failure.message);
        setStageId(lead.stageId);
        return;
      }
      router.refresh();
      return;
    }
    const effective = savedContact ?? lead;
    if (needsContactGate(target, effective)) {
      setContactGate({ stage: target });
      return;
    }
    continueMove(target);
  }

  async function submitPending(payload: MovePayload) {
    if (!pendingStage) return;
    const { stage } = pendingStage;
    // The prompt is asked at CONFIRM time, so cancelling the dialog does not lose a typed reason.
    const lostReason = stage.type === "LOST" ? (window.prompt(t("Reason for losing this lead?")) ?? null) : null;
    setMoving(true);
    const failure = await postMove(stage.id, lostReason, payload);
    setMoving(false);
    if (failure?.contactFields) {
      setPendingStage(null);
      setContactGate({ stage, payload, lostReason, error: failure.message, fields: failure.contactFields });
      return;
    }
    if (failure) {
      // Dialog stays open with the values kept; the Select keeps showing the target stage because
      // the lead has not moved yet and retrying is the expected next action.
      setMoveError(failure.message);
      return;
    }
    clearMove();
    router.refresh();
  }

  function handleConfirmMove(activity: NextActivityPayload | undefined, note?: string) {
    return submitPending({ activity, note, wonDetails: pendingStage?.wonDetails });
  }

  function handleSkipMove() {
    return submitPending({ wonDetails: pendingStage?.wonDetails });
  }

  function handleConfirmWon(wonDetails: WonDetailsPayload) {
    if (!wonAsk) return;
    // Nothing is sent yet: the note dialog is the last step and carries these answers along.
    setPendingStage({ stage: wonAsk, wonDetails });
    setWonAsk(null);
  }

  async function handleConfirmContact(contact: ContactPayload) {
    if (!contactGate) return;
    const { stage, payload, lostReason } = contactGate;
    setSavingContact(true);
    const res = await fetch(`/api/leads/${lead.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ contactName: contact.contactName, phone: contact.phone, ...(contact.email ? { email: contact.email } : {}) }),
    });
    setSavingContact(false);
    if (!res.ok) {
      const body = (await res.json().catch(() => ({}))) as { message?: string };
      // Inline, with the typed values still on screen. The lead has NOT moved.
      const message =
        res.status === 403 ? t("You don't have permission to edit this lead's contact details.")
        : res.status === 404 ? t("This lead no longer exists. Refresh the page.")
        : res.status === 409 && body?.message ? serverText(t, body.message, t("Couldn't save the contact details. Please try again."))
        : serverText(t, body?.message, t("Couldn't save the contact details. Please try again."));
      setContactGate({ ...contactGate, error: message, fields: [] });
      return;
    }
    setSavedContact({ contactName: contact.contactName, phone: contact.phone });
    setContactName(contact.contactName);
    setPhone(contact.phone);
    setContactGate(null);
    if (payload) {
      // Stale-gate retry: every other answer is already in hand.
      setMoving(true);
      const failure = await postMove(stage.id, lostReason ?? null, payload);
      setMoving(false);
      if (failure) {
        toast.error(failure.message);
        setStageId(lead.stageId);
        return;
      }
      clearMove();
      router.refresh();
      return;
    }
    continueMove(stage);
  }

  async function handleConfirmMeeting(payload: MeetingPayload) {
    if (!meetingAsk) return;
    const { stage } = meetingAsk;
    setSavingMeeting(true);
    const res = await fetch(`/api/leads/${lead.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...(stage ? { stageId: stage.id } : {}), ...payload }),
    });
    setSavingMeeting(false);
    if (!res.ok) {
      const body = (await res.json().catch(() => ({}))) as { message?: string };
      setMeetingAsk({ stage, error: serverText(t, body?.message, t("Couldn't save the meeting. Please try again.")) });
      return;
    }
    setMeetingAsk(null);
    toast.success(t("Meeting saved."));
    router.refresh();
  }

  function handleCancelMeeting() {
    if (savingMeeting) return;
    // A cancelled MOVE snaps the stage select back; cancelling a plain edit changes nothing.
    if (meetingAsk?.stage) setStageId(lead.stageId);
    setMeetingAsk(null);
  }

  function handleCancelMove() {
    if (moving || savingContact) return;
    clearMove();
    // Nothing was sent, so there is nothing to undo.
    setStageId(lead.stageId);
  }

  // Activities
  const [actKind, setActKind] = useState<string>("NOTE");
  const [actBody, setActBody] = useState("");
  const [actOutcome, setActOutcome] = useState("");
  const [addingActivity, setAddingActivity] = useState(false);

  async function handleAddActivity(e: React.FormEvent) {
    e.preventDefault();
    setAddingActivity(true);
    const res = await fetch(`/api/leads/${lead.id}/activities`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ kind: actKind, body: actBody, outcome: actOutcome || undefined }),
    });
    setAddingActivity(false);
    if (!res.ok) {
      toast.error(t("Failed to add activity. Please try again."));
      return;
    }
    toast.success(t("Activity added."));
    setActBody("");
    setActOutcome("");
    router.refresh();
  }

  // Tasks
  const [taskTitle, setTaskTitle] = useState("");
  const [taskDue, setTaskDue] = useState("");
  const [addingTask, setAddingTask] = useState(false);

  async function handleToggleTask(taskId: string, done: boolean) {
    const res = await fetch(`/api/leads/${lead.id}/tasks/${taskId}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ done }),
    });
    if (!res.ok) {
      toast.error(t("Failed to update task. Please try again."));
      return;
    }
    router.refresh();
  }

  async function handleAddTask(e: React.FormEvent) {
    e.preventDefault();
    setAddingTask(true);
    const res = await fetch(`/api/leads/${lead.id}/tasks`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      // <input type="date"> yields YYYY-MM-DD; the API expects a full ISO datetime.
      body: JSON.stringify({ title: taskTitle, dueDate: taskDue ? new Date(taskDue).toISOString() : undefined }),
    });
    setAddingTask(false);
    if (!res.ok) {
      toast.error(t("Failed to add task. Please try again."));
      return;
    }
    toast.success(t("Task added."));
    setTaskTitle("");
    setTaskDue("");
    router.refresh();
  }

  // Attachments
  const [uploading, setUploading] = useState(false);

  async function handleUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploading(true);
    const fd = new FormData();
    fd.append("file", file);
    const res = await fetch(`/api/leads/${lead.id}/attachments`, { method: "POST", body: fd });
    setUploading(false);
    e.target.value = "";
    if (!res.ok) {
      toast.error(t("Failed to upload attachment. Please try again."));
      return;
    }
    toast.success(t("File uploaded."));
    router.refresh();
  }

  // Manual tabs — keeps all panels in DOM so tests can find text in inactive tabs
  const [activeTab, setActiveTab] = useState<"activity" | "tasks" | "files">("activity");
  const [converting, setConverting] = useState(false);

  const memberMap = Object.fromEntries(members.map((m) => [m.id, m.name]));
  const stageItems = Object.fromEntries(stages.map((s) => [s.id, stageName(t, s.name)]));
  const currentStage = stages.find((s) => s.id === stageId);

  const [deleting, setDeleting] = useState(false);
  async function handleDelete() {
    if (!confirm(t("Delete this lead? Its activities, tasks and files will be removed. This cannot be undone."))) return;
    setDeleting(true);
    try {
      const res = await fetch("/api/leads/" + lead.id, { method: "DELETE" });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        toast.error(body.message ?? body.error ?? t("Could not delete the lead"));
        return;
      }
      toast.success(t("Lead deleted"));
      router.push("/crm");
      router.refresh();
    } finally {
      setDeleting(false);
    }
  }

  async function handleConvert() {
    setConverting(true);
    try {
      const res = await fetch("/api/accounts/from-lead", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ leadId: lead.id }),
      });
      if (!res.ok) {
        toast.error(t("Failed to convert lead"));
        return;
      }
      const created = await res.json();
      toast.success(res.status === 201 ? t("Converted to building") : t("Opening existing building"));
      router.push("/accounts/" + created.id);
    } catch {
      toast.error(t("Failed to convert lead"));
    } finally {
      setConverting(false);
    }
  }

  return (
    <div className="max-w-7xl mx-auto">
      {/* Page header */}
      <div className="mb-6">
        <PageHeader
          title={lead.title}
          subtitle={
            lead.lostReason && (
              <span className="flex items-center gap-1.5 text-destructive">
                <AlertCircle className="size-3.5" />
                {t("Lost reason: {reason}", { reason: lead.lostReason })}
              </span>
            )
          }
          action={
            <div className="flex items-center gap-2">
              {currentStage?.type === "WON" && (
                <Button size="sm" onClick={handleConvert} disabled={converting}>
                  {converting ? t("Converting…") : t("Convert to building")}
                </Button>
              )}
              {canDelete && (
                <Button size="sm" variant="destructive" onClick={handleDelete} disabled={deleting}>
                  <Trash2 className="size-3.5" />
                  {deleting ? t("Deleting…") : t("Delete lead")}
                </Button>
              )}
            </div>
          }
        />
      </div>

      {/* Two-column layout */}
      <div className="grid grid-cols-1 lg:grid-cols-[380px_1fr] gap-6 items-start">
        {/* LEFT: Lead fields card, and who is on the lead */}
        <div className="space-y-6">
        <Card>
          <CardHeader className="border-b border-border pb-4">
            <CardTitle className="text-base font-semibold">{t("Lead Details")}</CardTitle>
          </CardHeader>
          <CardContent className="pt-4">
            <form onSubmit={handleSave} className="space-y-4">
              <div className="space-y-1.5">
                <Label htmlFor="title">{t("Title")} <span className="text-destructive">*</span></Label>
                <Input id="title" value={title} onChange={(e) => setTitle(e.target.value)} required />
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="contactName">{t("Contact Name")} <span className="text-destructive">*</span></Label>
                {/* NOT required here: a contact name is optional until the lead enters a stage
                    flagged `requiresContact`, where the server enforces it and the move dialog
                    collects it. Demanding it on every edit would block a legitimate early-stage
                    save, and would make the grandfathered leads (already past such a stage with
                    an empty contact) unsaveable. */}
                <Input id="contactName" value={contactName} onChange={(e) => setContactName(e.target.value)} />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <Label htmlFor="email">{t("Email")}</Label>
                  <Input id="email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="phone">{t("Phone")}</Label>
                  <Input id="phone" value={phone} onChange={(e) => setPhone(e.target.value)} />
                </div>
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="companyName">{t("Building")} <span className="text-destructive">*</span></Label>
                <Input id="companyName" value={companyName} onChange={(e) => setCompanyName(e.target.value)} required />
              </div>

              {isAdmin && owners.length > 0 && (
                <div className="space-y-1.5">
                  <Label htmlFor="ownerId">{t("Owner")}</Label>
                  <Select items={Object.fromEntries(owners.map((o) => [o.id, o.name]))} value={ownerId} onValueChange={(val) => { if (val) setOwnerId(val); }}>
                    <SelectTrigger id="ownerId" className="w-full">
                      <SelectValue placeholder={t("Select owner…")} />
                    </SelectTrigger>
                    <SelectContent>
                      <OwnerSelectItems owners={owners} grouped={groupOwners} />
                    </SelectContent>
                  </Select>
                </div>
              )}

              {isAdmin && needsTeamChoice && teams.length > 0 && (
                <div className="space-y-1.5">
                  <Label htmlFor="ownerTeamId">{t("Team")}</Label>
                  <Select items={Object.fromEntries(teams.map((tm) => [tm.id, tm.name]))} value={teamChoice} onValueChange={(val) => { if (val) setTeamChoice(val); }}>
                    <SelectTrigger id="ownerTeamId" className="w-full">
                      <SelectValue placeholder={t("Choose a team…")} />
                    </SelectTrigger>
                    <SelectContent>
                      {teams.map((tm) => (
                        <SelectItem key={tm.id} value={tm.id}>{tm.name}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              )}

              <div className="space-y-1.5">
                <Label>{t("Priority")}</Label>
                <Select items={PRIORITY_LABELS} value={priority} onValueChange={(val) => { if (val) setPriority(val); }}>
                  <SelectTrigger className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {PRIORITIES.map((p) => (
                      <SelectItem key={p} value={p}>{PRIORITY_LABELS[p]}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-1.5">
                <Label>{t("Stage")}</Label>
                <Select items={stageItems} value={stageId} onValueChange={(val) => { if (val) handleMove(val); }}>
                  <SelectTrigger className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {stages.map((s) => (
                      <SelectItem key={s.id} value={s.id}>{stageName(t, s.name)}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {currentStage && (
                  <div className="mt-1">
                    {currentStage.type === "WON" && <Badge variant="outline" className="text-green-700 border-green-300 bg-green-50 dark:text-green-400 dark:border-green-700 dark:bg-green-950 font-medium text-xs">{t.dyn("WON")}</Badge>}
                    {currentStage.type === "LOST" && <Badge variant="outline" className="text-red-700 border-red-300 bg-red-50 dark:text-red-400 dark:border-red-700 dark:bg-red-950 font-medium text-xs">{t.dyn("LOST")}</Badge>}
                    {currentStage.type === "OPEN" && <Badge variant="outline" className="text-sky-700 border-sky-300 bg-sky-50 dark:text-sky-400 dark:border-sky-700 dark:bg-sky-950 font-medium text-xs">{t.dyn("OPEN")}</Badge>}
                  </div>
                )}
              </div>

              <Separator />

              <div className="flex items-center justify-between gap-3">
                <PriorityBadge priority={priority} />
                <Button type="submit" disabled={saving} size="sm">
                  {saving ? t("Saving…") : t("Save changes")}
                </Button>
              </div>
            </form>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="border-b border-border pb-4 flex-row items-center justify-between gap-2">
            <CardTitle className="text-base font-semibold">{t("Meeting")}</CardTitle>
            <Button type="button" variant="outline" size="sm" onClick={() => setMeetingAsk({ stage: null })}>
              {meeting.meetingAt || meeting.meetingNote ? t("Edit meeting") : t("Add meeting")}
            </Button>
          </CardHeader>
          <CardContent className="pt-4">
            <MeetingSummary meeting={meeting} />
          </CardContent>
        </Card>

        <LeadAssignees
          leadId={lead.id}
          ownerName={members.find((m) => m.id === lead.ownerId)?.name ?? owners.find((o) => o.id === lead.ownerId)?.name ?? "—"}
          assignees={assignees}
          candidates={assigneeCandidates}
        />
        </div>

        {/* RIGHT: Manual tabs — all panels stay in DOM */}
        <div className="w-full">
          {/* Tab bar */}
          <div className="inline-flex items-center justify-center rounded-lg p-[3px] bg-muted mb-4 h-8 gap-0">
            {(["activity", "tasks", "files"] as const).map((tab) => (
              <button
                key={tab}
                type="button"
                onClick={() => setActiveTab(tab)}
                className={[
                  "relative inline-flex h-[calc(100%-1px)] flex-1 items-center justify-center gap-1.5 rounded-md border border-transparent px-3 py-0.5 text-sm font-medium whitespace-nowrap transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                  activeTab === tab
                    ? "bg-background text-foreground shadow-sm dark:border-input dark:bg-input/30"
                    : "text-foreground/60 hover:text-foreground",
                ].join(" ")}
                aria-selected={activeTab === tab}
                role="tab"
              >
                {tab === "activity" ? t("Activity") : tab === "tasks" ? t("Tasks") : t("Files")}
              </button>
            ))}
          </div>

          {/* Activity panel */}
          <div hidden={activeTab !== "activity"}>
            <Card>
              <CardHeader className="border-b border-border pb-4">
                <CardTitle className="text-base font-semibold">{t("Activity Timeline")}</CardTitle>
              </CardHeader>
              <CardContent className="pt-4 space-y-4">
                {activities.length === 0 ? (
                  <div className="flex flex-col items-center justify-center py-8 text-center text-muted-foreground">
                    <MessageSquare className="size-8 mb-2 opacity-40" />
                    <p className="text-sm">{t("No activity yet")}</p>
                  </div>
                ) : (
                  <ul className="space-y-3">
                    {activities.map((a) => (
                      <li key={a.id} className="flex gap-3 text-sm">
                        <div className="mt-0.5 flex-none flex items-center justify-center size-6 rounded-full bg-muted">
                          {activityIcon(a.kind)}
                        </div>
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center gap-2 text-xs text-muted-foreground mb-0.5">
                            <span className="font-medium text-foreground">{t.dyn(a.kind)}</span>
                            <span>{fmtBaku(a.occurredAt, "date", t.locale)}</span>
                            <span>{(a.authorId ? memberMap[a.authorId] : null) ?? a.authorId ?? t("unknown")}</span>
                          </div>
                          <p className="text-foreground">{a.body}</p>
                          {a.outcome && <p className="text-muted-foreground italic text-xs mt-0.5">{t("Outcome: {outcome}", { outcome: a.outcome })}</p>}
                        </div>
                      </li>
                    ))}
                  </ul>
                )}

                <Separator />

                <form onSubmit={handleAddActivity} className="space-y-3">
                  <p className="text-sm font-medium text-foreground">{t("Add Activity")}</p>
                  <div className="space-y-1.5">
                    <Label>{t("Kind")}</Label>
                    <Select items={ACTIVITY_KIND_LABELS} value={actKind} onValueChange={(val) => { if (val) setActKind(val); }}>
                      <SelectTrigger className="w-full">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {ACTIVITY_KINDS.map((k) => (
                          <SelectItem key={k} value={k}>{ACTIVITY_KIND_LABELS[k]}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="actBody">{t("Notes")} <span className="text-destructive">*</span></Label>
                    <Textarea
                      id="actBody"
                      rows={2}
                      placeholder={t("Notes…")}
                      value={actBody}
                      onChange={(e) => setActBody(e.target.value)}
                      required
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="actOutcome">{t("Outcome (optional)")}</Label>
                    <Input
                      id="actOutcome"
                      placeholder={t("Outcome…")}
                      value={actOutcome}
                      onChange={(e) => setActOutcome(e.target.value)}
                    />
                  </div>
                  <Button type="submit" size="sm" disabled={addingActivity}>
                    {addingActivity ? t("Adding…") : t("Add activity")}
                  </Button>
                </form>
              </CardContent>
            </Card>
          </div>

          {/* Tasks panel */}
          <div hidden={activeTab !== "tasks"}>
            <Card>
              <CardHeader className="border-b border-border pb-4">
                <CardTitle className="text-base font-semibold">{t("Tasks")}</CardTitle>
              </CardHeader>
              <CardContent className="pt-4 space-y-4">
                {tasks.length === 0 ? (
                  <div className="flex flex-col items-center justify-center py-8 text-center text-muted-foreground">
                    <CheckCircle2 className="size-8 mb-2 opacity-40" />
                    <p className="text-sm">{t("No tasks yet")}</p>
                  </div>
                ) : (
                  <ul className="space-y-2">
                    {tasks.map((tk) => {
                      const overdue = isOverdue(tk.dueDate, tk.done);
                      return (
                        <li key={tk.id} className="flex items-center gap-3 text-sm">
                          <button
                            type="button"
                            className="flex-none cursor-pointer text-muted-foreground hover:text-foreground transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded"
                            onClick={() => handleToggleTask(tk.id, !tk.done)}
                            aria-label={tk.done ? t("Mark as not done") : t("Mark as done")}
                          >
                            {tk.done
                              ? <CheckCircle2 className="size-4 text-green-600 dark:text-green-400" />
                              : <Circle className="size-4" />
                            }
                          </button>
                          <span className={tk.done ? "line-through text-muted-foreground flex-1 min-w-0" : "flex-1 min-w-0 text-foreground"}>
                            {tk.title}
                          </span>
                          {tk.dueDate && (
                            <span className="text-xs text-muted-foreground ml-auto shrink-0">
                              {fmtBaku(tk.dueDate, "date", t.locale)}
                            </span>
                          )}
                          {overdue && (
                            <Badge variant="outline" className="text-amber-700 border-amber-300 bg-amber-50 dark:text-amber-400 dark:border-amber-700 dark:bg-amber-950 font-medium text-xs shrink-0">
                              {t("Overdue")}
                            </Badge>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                )}

                <Separator />

                <form onSubmit={handleAddTask} className="space-y-3">
                  <p className="text-sm font-medium text-foreground">{t("Add Task")}</p>
                  <div className="flex gap-2">
                    <div className="flex-1 space-y-1.5">
                      <Label htmlFor="taskTitle">{t("Title")} <span className="text-destructive">*</span></Label>
                      <Input
                        id="taskTitle"
                        placeholder={t("New task…")}
                        value={taskTitle}
                        onChange={(e) => setTaskTitle(e.target.value)}
                        required
                      />
                    </div>
                    <div className="space-y-1.5">
                      <Label htmlFor="taskDue">{t("Due date")}</Label>
                      <Input
                        id="taskDue"
                        type="date"
                        value={taskDue}
                        onChange={(e) => setTaskDue(e.target.value)}
                        className="w-36"
                      />
                    </div>
                  </div>
                  <Button type="submit" size="sm" disabled={addingTask}>
                    {addingTask ? t("Adding…") : t("Add task")}
                  </Button>
                </form>
              </CardContent>
            </Card>
          </div>

          {/* Files panel */}
          <div hidden={activeTab !== "files"}>
            <Card>
              <CardHeader className="border-b border-border pb-4">
                <CardTitle className="text-base font-semibold">{t("Files")}</CardTitle>
              </CardHeader>
              <CardContent className="pt-4 space-y-4">
                {attachments.length === 0 ? (
                  <div className="flex flex-col items-center justify-center py-8 text-center text-muted-foreground">
                    <Paperclip className="size-8 mb-2 opacity-40" />
                    <p className="text-sm">{t("No files yet")}</p>
                  </div>
                ) : (
                  <ul className="space-y-2">
                    {attachments.map((att) => (
                      <li key={att.id} className="flex items-center gap-3 text-sm">
                        <Paperclip className="size-4 text-muted-foreground flex-none" />
                        <a
                          href={`/api/leads/${lead.id}/attachments/${att.id}`}
                          className="text-sky-700 dark:text-sky-400 hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded flex-1 min-w-0 truncate"
                          download={att.filename}
                        >
                          {att.filename}
                        </a>
                        <span className="text-xs text-muted-foreground shrink-0">
                          {t("{size} KB", { size: t.locale === "en" ? (att.size / 1024).toFixed(1) : (att.size / 1024).toFixed(1).replace(".", ",") })}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}

                <Separator />

                <div className="space-y-2">
                  <Label htmlFor="fileUpload" className="flex items-center gap-1.5 cursor-pointer">
                    <Upload className="size-4" />
                    {t("Upload attachment")}
                  </Label>
                  <Input
                    id="fileUpload"
                    type="file"
                    onChange={handleUpload}
                    disabled={uploading}
                    className="cursor-pointer"
                  />
                  {uploading && <p className="text-xs text-muted-foreground">{t("Uploading…")}</p>}
                </div>
              </CardContent>
            </Card>
          </div>
        </div>
      </div>

      {/* THE CONTACT GATE COMES FIRST; while it is open the later dialogs stay unmounted so two
          stacked dialogs never hide which question is being asked. */}
      {contactGate && (
        <ContactDialog
          open
          stageName={stageName(t, contactGate.stage.name)}
          lead={savedContact ?? lead}
          submitting={savingContact}
          error={contactGate.error}
          errorFields={contactGate.fields}
          onCancel={handleCancelMove}
          onConfirm={handleConfirmContact}
        />
      )}

      {meetingAsk && !contactGate && (
        <MeetingDialog
          open
          stageName={meetingAsk.stage ? stageName(t, meetingAsk.stage.name) : null}
          initial={meeting}
          submitting={savingMeeting}
          error={meetingAsk.error}
          onCancel={handleCancelMeeting}
          onConfirm={handleConfirmMeeting}
        />
      )}

      {wonAsk && !contactGate && (
        <WonDetailsDialog open stageName={stageName(t, wonAsk.name)} onCancel={handleCancelMove} onConfirm={handleConfirmWon} />
      )}

      {/* Mounted only while a move is pending, so its clock reads (today, the default date) never
          happen during the server render and cannot flash on hydration. */}
      {pendingStage && !contactGate && (
        <NextActivityDialog
          open
          stageName={stageName(t, pendingStage.stage.name)}
          stageType={pendingStage.stage.type === "WON" || pendingStage.stage.type === "LOST" ? pendingStage.stage.type : "OPEN"}
          submitting={moving}
          error={moveError}
          onCancel={handleCancelMove}
          onConfirm={handleConfirmMove}
          onSkip={handleSkipMove}
        />
      )}
    </div>
  );
}
