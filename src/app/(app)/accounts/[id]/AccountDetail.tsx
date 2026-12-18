"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import {
  MessageSquare,
  Phone,
  Calendar,
  Mail,
  CheckCircle2,
  Circle,
  Paperclip,
  Upload,
  BarChart2,
  Landmark,
  ReceiptText,
  Boxes,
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
import { PageHeader } from "@/components/PageHeader";
import { Analytics } from "./Analytics";
import { Settlement } from "./Settlement";
import { ServiceFees } from "./ServiceFees";
import { Objects } from "./Objects";
import { AccountFields } from "./AccountFields";
import { PartnerAccess, type PartnerLogin } from "./PartnerAccess";
import { Onboarding, type OnboardingStepData } from "./Onboarding";
import { Assignments, type AssignedStaff, type AssignmentCandidate } from "./Assignments";
import { OwnerSelectItems } from "@/components/OwnerSelectItems";
import { fmtBaku } from "@/lib/baku-time";
import { useT } from "@/lib/i18n/client";
import type { MessageKey } from "@/lib/i18n/core";
import { serverText } from "@/lib/i18n/server-text";

type Activity = { id: string; kind: string; body: string; outcome: string | null; occurredAt: string; authorId: string | null };
type Task = { id: string; title: string; dueDate: string | null; done: boolean; cancelReason?: string | null };
type Ask = { id: string; title: string; detail: string | null; status: string; createdAt: string; resolvedAt: string | null };
type Attachment = { id: string; filename: string; size: number; mime: string };
type Member = { id: string; name: string };

type Account = {
  id: string;
  name: string;
  website: string | null;
  industry: string | null;
  accountManagerId: string | null;
  primaryContactName: string | null;
  primaryContactEmail: string | null;
  primaryContactPhone: string | null;
  // The CONFIRMED partner link, shown read-only (the namespace is global, so only the owner
  // may change it).
  externalPartnerKey: string | null;
  /** Apartment count entered by hand; used when the partner API lists none. `undefined` = viewer may not see usage figures. */
  manualApartmentCount?: number | null;
  // A link is recorded but not yet confirmed by the owner, so it grants nothing.
  partnerLinkPending: boolean;
  /** Agreed monthly service fee as an exact string ("1234.50"), or null. */
  monthlyServiceFee?: string | null;
};

type Props = {
  account: Account;
  members: Member[];
  activities: Activity[];
  tasks: Task[];
  asks: Ask[];
  attachments: Attachment[];
  isAdmin?: boolean;
  /** `view_settlements`: without it the Settlement tab can only 403, so it is not rendered. */
  canViewSettlements?: boolean;
  /** `write_settlements`: add/edit/delete settlement entries. */
  canWriteSettlements?: boolean;
  /** `view_usage_analytics`: without it the Analytics tab can only 403, so it is not rendered. */
  canSeeUsageAnalytics?: boolean;
  /** `view_money_analytics`: payment sections inside the Analytics tab. */
  canSeeMoneyAnalytics?: boolean;
  /** Admin-only: minting/revoking partner logins. */
  canManagePartnerAccess?: boolean;
  /** People the viewer may reassign the account to. Only used when `isAdmin`. */
  owners?: { id: string; name: string; teamId: string | null; teamName: string | null }[];
  /** The owner sees several teams, so the manager picker groups people by team. */
  groupOwners?: boolean;
  /** The building's representative logins (the "Partner access" card). */
  partnerLogins?: PartnerLogin[];
  /**
   * May change THIS building. Without it the header and contact fields are read-only and every form
   * on the tabs is gone. A team admin looking at another team's building has it false.
   */
  canEdit?: boolean;
  /**
   * May read the sales record (Activity / Tasks / Asks); without it the page does not fetch them.
   * Separate from `canEdit` because a team admin reads every building. Defaults to `canEdit`.
   */
  canViewRecord?: boolean;
  /** May work the checklist. Without it the Onboarding tab is read-only. */
  canEditOnboarding?: boolean;
  /** May log platform downloads on the Analytics tab. Defaults to `isAdmin`. */
  canRecordInstalls?: boolean;
  /**
   * `view_financials`: without it `account.monthlyServiceFee` arrives null, attachments are not
   * fetched, and the Files / Service fees tabs do not exist.
   */
  canViewFinancials?: boolean;
  /** `manage_onboarding`: the activation checklist tab and the "Assigned staff" card. */
  canManageOnboarding?: boolean;
  /** `manage_account_assignments`: may grant/revoke building access from the staff card. */
  canManageAssignments?: boolean;
  /**
   * The activation checklist. `undefined` means it was NOT read on the server (no
   * `manage_onboarding`), which is the difference between hidden and absent.
   */
  onboarding?: {
    steps: OnboardingStepData[];
    assignees: { id: string; name: string }[];
    takesOnlinePayments: boolean | null;
  };
  /** Who is assigned to this building; `undefined` when not read (no `manage_onboarding`). */
  assignedStaff?: AssignedStaff[];
  /**
   * People the viewer may ASSIGN. Passed straight through to `Assignments`, where `undefined` is
   * the read-only signal and `[]` means "you may manage, but nobody is available". Never defaulted
   * to `[]` — doing so would hand a read-only viewer the grant/revoke controls.
   */
  assignmentCandidates?: AssignmentCandidate[];
};

const ACTIVITY_KINDS = ["NOTE", "CALL", "MEETING", "EMAIL"] as const;
const ACTIVITY_KIND_KEYS: Record<string, MessageKey> = { NOTE: "Note", CALL: "Call", MEETING: "Meeting", EMAIL: "Email" };

function activityIcon(kind: string) {
  switch (kind) {
    case "CALL": return <Phone className="size-3.5 text-sky-600 dark:text-sky-400" />;
    case "MEETING": return <Calendar className="size-3.5 text-violet-600 dark:text-violet-400" />;
    case "EMAIL": return <Mail className="size-3.5 text-amber-600 dark:text-amber-400" />;
    default: return <MessageSquare className="size-3.5 text-slate-500" />;
  }
}

function AskStatusBadge({ status }: { status: string }) {
  const t = useT();
  if (status === "RESOLVED") {
    return <Badge variant="outline" className="text-green-700 border-green-300 bg-green-50 dark:text-green-400 dark:border-green-700 dark:bg-green-950 font-medium text-xs">{t.dyn("RESOLVED")}</Badge>;
  }
  return <Badge variant="outline" className="text-sky-700 border-sky-300 bg-sky-50 dark:text-sky-400 dark:border-sky-700 dark:bg-sky-950 font-medium text-xs">{t.dyn("OPEN")}</Badge>;
}

function isOverdue(dueDate: string | null, done: boolean) {
  if (!dueDate || done) return false;
  return new Date(dueDate) < new Date();
}

type TabKey = "activity" | "tasks" | "asks" | "onboarding" | "files" | "settlement" | "serviceFees" | "objects" | "analytics";

export function AccountDetail({
  account,
  members,
  activities,
  tasks,
  asks,
  attachments,
  isAdmin = false,
  canEdit = true,
  canViewRecord = canEdit,
  canEditOnboarding = true,
  canRecordInstalls = isAdmin,
  canViewFinancials = true,
  canManageOnboarding = false,
  canManageAssignments = false,
  canViewSettlements = true,
  canWriteSettlements = false,
  canSeeUsageAnalytics = true,
  canSeeMoneyAnalytics = true,
  canManagePartnerAccess = false,
  owners = [],
  groupOwners = false,
  partnerLogins = [],
  onboarding,
  assignedStaff,
  assignmentCandidates,
}: Props) {
  const t = useT();
  const router = useRouter();
  const ACTIVITY_KIND_LABELS: Record<string, string> = Object.fromEntries(Object.entries(ACTIVITY_KIND_KEYS).map(([k, v]) => [k, t(v)]));

  // Account fields
  const [name, setName] = useState(account.name);
  const [website, setWebsite] = useState(account.website ?? "");
  const [industry, setIndustry] = useState(account.industry ?? "");
  const [manualApartments, setManualApartments] = useState(account.manualApartmentCount?.toString() ?? "");
  const [deleting, setDeleting] = useState(false);
  const [accountManagerId, setAccountManagerId] = useState(account.accountManagerId ?? "");
  const [primaryContactName, setPrimaryContactName] = useState(account.primaryContactName ?? "");
  const [primaryContactEmail, setPrimaryContactEmail] = useState(account.primaryContactEmail ?? "");
  const [primaryContactPhone, setPrimaryContactPhone] = useState(account.primaryContactPhone ?? "");
  const [saving, setSaving] = useState(false);

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    // The submit control is not rendered without `edit_accounts`, but a form can still be
    // submitted by pressing Enter in a field, so the guard lives on the handler too. (The route
    // would 403 regardless; this just avoids a pointless error toast.)
    if (!canEdit) return;
    setSaving(true);
    const res = await fetch(`/api/accounts/${account.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name,
        website: website || null,
        industry: industry || null,
        ...(account.manualApartmentCount !== undefined
          ? { manualApartmentCount: manualApartments.trim() === "" ? null : Number(manualApartments) }
          : {}),
        // Only admins may reassign; a manager's save must not carry an owner field at all.
        accountManagerId: isAdmin ? accountManagerId || undefined : undefined,
        primaryContactName: primaryContactName || null,
        primaryContactEmail: primaryContactEmail || null,
        primaryContactPhone: primaryContactPhone || null,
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
    toast.success(t("Building saved."));
    router.refresh();
  }

  async function handleDelete() {
    if (!confirm(t("Delete this building? Its activities, tasks and files will be removed. This cannot be undone."))) return;
    setDeleting(true);
    try {
      const res = await fetch(`/api/accounts/${account.id}`, { method: "DELETE" });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        toast.error(body.message ?? body.error ?? t("Could not delete the building"));
        return;
      }
      toast.success(t("Building deleted"));
      router.push("/accounts");
      router.refresh();
    } finally {
      setDeleting(false);
    }
  }

  // Activities
  const [actKind, setActKind] = useState<string>("NOTE");
  const [actBody, setActBody] = useState("");
  const [actOutcome, setActOutcome] = useState("");
  const [addingActivity, setAddingActivity] = useState(false);

  async function handleAddActivity(e: React.FormEvent) {
    e.preventDefault();
    setAddingActivity(true);
    const res = await fetch(`/api/accounts/${account.id}/activities`, {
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
    const res = await fetch(`/api/accounts/${account.id}/tasks/${taskId}`, {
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
    const res = await fetch(`/api/accounts/${account.id}/tasks`, {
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

  // Asks
  const [askTitle, setAskTitle] = useState("");
  const [askDetail, setAskDetail] = useState("");
  const [addingAsk, setAddingAsk] = useState(false);

  async function handleAskAction(askId: string, action: "resolve" | "reopen") {
    const res = await fetch(`/api/accounts/${account.id}/asks/${askId}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action }),
    });
    if (!res.ok) {
      toast.error(t("Failed to update ask. Please try again."));
      return;
    }
    toast.success(action === "resolve" ? t("Ask resolved.") : t("Ask reopened."));
    router.refresh();
  }

  async function handleAddAsk(e: React.FormEvent) {
    e.preventDefault();
    setAddingAsk(true);
    const res = await fetch(`/api/accounts/${account.id}/asks`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: askTitle, detail: askDetail || undefined }),
    });
    setAddingAsk(false);
    if (!res.ok) {
      toast.error(t("Failed to add ask. Please try again."));
      return;
    }
    toast.success(t("Ask added."));
    setAskTitle("");
    setAskDetail("");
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
    const res = await fetch(`/api/accounts/${account.id}/attachments`, { method: "POST", body: fd });
    setUploading(false);
    e.target.value = "";
    if (!res.ok) {
      toast.error(t("Failed to upload attachment. Please try again."));
      return;
    }
    toast.success(t("File uploaded."));
    router.refresh();
  }

  const memberMap = Object.fromEntries(members.map((m) => [m.id, m.name]));
  // Names for the read-only view come from `members`; the admin picker lists `owners`.
  const managerItems = Object.fromEntries([...members, ...owners].map((m) => [m.id, m.name]));

  const allTabs: { key: TabKey; label: MessageKey; disabled?: boolean }[] = [
    { key: "activity", label: "Activity" },
    { key: "tasks", label: "Tasks" },
    { key: "asks", label: "Asks" },
    { key: "onboarding", label: "Onboarding" },
    { key: "files", label: "Files" },
    { key: "settlement", label: "Settlement" },
    { key: "serviceFees", label: "Service fees" },
    { key: "objects", label: "Objects" },
    { key: "analytics", label: "Analytics" },
  ];
  // One switch, so a new tab cannot be added without deciding who sees it. Each arm names the
  // capability that also decides whether the page FETCHES the data (see page.tsx) — a tab shown
  // here with no data behind it would just be an empty panel, and data fetched for a hidden tab
  // would still ship to the browser.
  function tabVisible(key: TabKey): boolean {
    switch (key) {
      // The sales record. Notes discuss pricing and internal opinions of the client.
      case "activity":
      case "tasks":
      case "asks":
        return canViewRecord;
      case "onboarding":
        return canManageOnboarding;
      // Contracts and invoices.
      case "files":
      case "serviceFees":
        return canViewFinancials;
      case "settlement":
        return canViewSettlements;
      case "analytics":
        return canSeeUsageAnalytics;
      // Units and residents, with money already stripped by the service for a viewer without
      // `view_financials` — this is the one tab activation staff share with sales.
      case "objects":
        return true;
    }
  }
  const tabs = allTabs.filter((tb) => tabVisible(tb.key));

  // Manual tabs — keeps all panels in DOM so tests can find text in inactive tabs.
  //
  // The default is the first tab the viewer actually HAS. Activation staff (ONBOARDING) have
  // neither Activity nor most of the rest, so they land on Onboarding — the one tab their job is
  // about — rather than on an empty or missing first panel.
  const [activeTab, setActiveTab] = useState<TabKey>(
    () => (canViewRecord ? "activity" : canManageOnboarding ? "onboarding" : tabs[0]?.key ?? "objects"),
  );

  return (
    <div className="max-w-7xl mx-auto">
      {/* Page header */}
      <div className="mb-6">
        <PageHeader
          title={account.name}
          action={isAdmin ? (
            <Button variant="outline" size="sm" className="text-destructive hover:text-destructive" onClick={handleDelete} disabled={deleting}>
              <Trash2 className="size-4" />
              {deleting ? t("Deleting…") : t("Delete building")}
            </Button>
          ) : undefined}
        />
      </div>

      {/* Two-column layout */}
      <div className="grid grid-cols-1 lg:grid-cols-[380px_1fr] gap-6 items-start">
        {/* LEFT: Account fields card + custom fields (Details) card */}
        <div className="space-y-6">
        <Card>
          <CardHeader className="border-b border-border pb-4">
            <CardTitle className="text-base font-semibold">{t("Building details")}</CardTitle>
          </CardHeader>
          <CardContent className="pt-4">
            <form onSubmit={handleSave} className="space-y-4">
              <div className="space-y-1.5">
                <Label htmlFor="accName">{t("Building name")} <span className="text-destructive">*</span></Label>
                <Input id="accName" value={name} onChange={(e) => setName(e.target.value)} required readOnly={!canEdit} />
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="website">{t("Website")}</Label>
                <Input id="website" value={website} onChange={(e) => setWebsite(e.target.value)} placeholder="https://…" readOnly={!canEdit} />
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="industry">{t("Industry")}</Label>
                <Input id="industry" value={industry} onChange={(e) => setIndustry(e.target.value)} placeholder={t("e.g. SaaS")} readOnly={!canEdit} />
              </div>

              {/* Read-only by design. The external partner namespace is shared across every
                  company on the platform, so re-pointing this account at another name would pull
                  another tenant's debt, payments and unit-level owner names/phones in here.
                  Assigning/clearing is SUPER_ADMIN-only (Partner links), and
                  PATCH /api/accounts/[id] no longer accepts the field at all. */}
              <div className="space-y-1.5">
                <Label>{t("Analytics partner link")}</Label>
                <div className="rounded-lg border border-input bg-muted/40 px-2.5 py-2 text-sm">
                  {/* A PENDING link is reported as pending, never as a link. The key exists in the
                      row the moment the building is named, but it authorizes nothing until the
                      an admin confirms it — printing it as "linked" here is what would make someone
                      believe the Analytics tab is merely broken. */}
                  {account.partnerLinkPending ? (
                    <span className="text-muted-foreground">
                      {t("Awaiting owner confirmation — no partner data yet")}
                    </span>
                  ) : account.externalPartnerKey ? (
                    <span className="font-medium">{account.externalPartnerKey}</span>
                  ) : (
                    <span className="text-muted-foreground">{t("Not linked yet")}</span>
                  )}
                </div>
                <p className="text-xs text-muted-foreground">
                  {t("Confirmed by the owner — this link decides which partner's app users, payments & debt sync into this building.")}
                </p>
              </div>

              {account.manualApartmentCount !== undefined && (
                <div className="space-y-1.5">
                  <Label htmlFor="manualApartments">{t("Apartments (entered by hand)")}</Label>
                  <Input
                    id="manualApartments" type="number" inputMode="numeric" min={0} step={1}
                    value={manualApartments} onChange={(e) => setManualApartments(e.target.value)} readOnly={!canEdit}
                  />
                  <p className="text-xs text-muted-foreground">
                    {t("Shown on the Partner Buildings list only when the partner system lists no apartments for this building.")}
                  </p>
                </div>
              )}

              <div className="space-y-1.5">
                <Label>{t("Building manager")}</Label>
                {isAdmin ? (
                  <Select items={managerItems} value={accountManagerId} onValueChange={(val) => { if (val) setAccountManagerId(val); }}>
                    <SelectTrigger className="w-full">
                      <SelectValue placeholder={t("Select manager…")} />
                    </SelectTrigger>
                    <SelectContent>
                      <OwnerSelectItems owners={owners} grouped={groupOwners} />
                    </SelectContent>
                  </Select>
                ) : (
                  <div className="rounded-lg border border-input bg-muted/40 px-2.5 py-2 text-sm">
                    {managerItems[accountManagerId] ?? <span className="text-muted-foreground">—</span>}
                  </div>
                )}
              </div>

              <Separator />

              <p className="text-sm font-medium text-foreground">{t("Primary Contact")}</p>

              <div className="space-y-1.5">
                <Label htmlFor="contactName">{t("Name")}</Label>
                <Input id="contactName" value={primaryContactName} onChange={(e) => setPrimaryContactName(e.target.value)} readOnly={!canEdit} />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <Label htmlFor="contactEmail">{t("Email")}</Label>
                  <Input id="contactEmail" type="email" value={primaryContactEmail} onChange={(e) => setPrimaryContactEmail(e.target.value)} readOnly={!canEdit} />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="contactPhone">{t("Phone")}</Label>
                  <Input id="contactPhone" value={primaryContactPhone} onChange={(e) => setPrimaryContactPhone(e.target.value)} readOnly={!canEdit} />
                </div>
              </div>

              {canEdit && (
                <>
                  <Separator />

                  <div className="flex justify-end">
                    <Button type="submit" disabled={saving} size="sm">
                      {saving ? t("Saving…") : t("Save changes")}
                    </Button>
                  </div>
                </>
              )}
            </form>
          </CardContent>
        </Card>

        {/*
          canEdit makes the VALUES read-only; isAdmin governs the "Manage fields" link separately.
          An ONBOARDING user reads an assigned building's fields but cannot write them, so without
          canEdit the inputs invited an edit the route then refused.
        */}
        <AccountFields accountId={account.id} isAdmin={isAdmin && canEdit} canEdit={canEdit} canEditMoney={canViewFinancials} canPrice={canWriteSettlements} feeSyncKey={account.monthlyServiceFee ?? null} />

        {/* Who may see this building. `assignmentCandidates` is SPREAD rather than passed, so an
            absent value stays absent: `candidates={undefined}` and no `candidates` key are the
            same to React, but writing `candidates={x ?? []}` would turn a read-only card into a
            management card. */}
        {canManageOnboarding && assignedStaff && (
          <Assignments
            accountId={account.id}
            assignees={assignedStaff}
            {...(canManageAssignments && assignmentCandidates !== undefined
              ? { candidates: assignmentCandidates }
              : {})}
          />
        )}

        {canManagePartnerAccess && <PartnerAccess accountId={account.id} logins={partnerLogins} />}
        </div>

        {/* RIGHT: Manual tabs — all panels stay in DOM */}
        <div className="w-full">
          {/* Tab bar */}
          <div className="inline-flex items-center justify-center rounded-lg p-[3px] bg-muted mb-4 h-8 gap-0">
            {tabs.map((tab) => (
              <button
                key={tab.key}
                type="button"
                onClick={() => !tab.disabled && setActiveTab(tab.key)}
                disabled={tab.disabled}
                className={[
                  "relative inline-flex h-[calc(100%-1px)] flex-1 items-center justify-center gap-1.5 rounded-md border border-transparent px-3 py-0.5 text-sm font-medium whitespace-nowrap transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                  tab.disabled
                    ? "text-foreground/30 cursor-not-allowed"
                    : activeTab === tab.key
                    ? "bg-background text-foreground shadow-sm dark:border-input dark:bg-input/30"
                    : "text-foreground/60 hover:text-foreground",
                ].join(" ")}
                aria-selected={activeTab === tab.key}
                role="tab"
              >
                {tab.key === "analytics" && <BarChart2 className="size-3" />}
                {tab.key === "settlement" && <Landmark className="size-3" />}
                {tab.key === "serviceFees" && <ReceiptText className="size-3" />}
                {tab.key === "objects" && <Boxes className="size-3" />}
                {t(tab.label)}
              </button>
            ))}
          </div>

          {/* Activity panel */}
          {canViewRecord && (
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
                            {a.outcome && <p className="text-muted-foreground italic text-xs mt-0.5">{t("Outcome: {text}", { text: a.outcome })}</p>}
                          </div>
                        </li>
                      ))}
                    </ul>
                  )}

                  {canEdit && (
                    <>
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
                    </>
                  )}
                </CardContent>
              </Card>
            </div>
          )}

          {/* Tasks panel */}
          {canViewRecord && (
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
                      {tasks.map((task) => {
                        const cancelled = !task.done && task.cancelReason != null;
                        const overdue = !cancelled && isOverdue(task.dueDate, task.done);
                        return (
                          <li key={task.id} className="flex items-center gap-3 text-sm">
                            <button
                              type="button"
                              className="flex-none cursor-pointer text-muted-foreground hover:text-foreground transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded"
                              disabled={!canEdit}
                              onClick={() => handleToggleTask(task.id, !task.done)}
                              aria-label={task.done ? t("Mark as not done") : t("Mark as done")}
                            >
                              {task.done
                                ? <CheckCircle2 className="size-4 text-green-600 dark:text-green-400" />
                                : <Circle className="size-4" />
                              }
                            </button>
                            <span className={task.done || cancelled ? "line-through text-muted-foreground flex-1 min-w-0" : "flex-1 min-w-0 text-foreground"}>
                              {task.title}
                            {cancelled && <span className="block text-xs">{t("Cancelled")}: {task.cancelReason}</span>}
                            </span>
                            {task.dueDate && (
                              <span className="text-xs text-muted-foreground ml-auto shrink-0">
                                {fmtBaku(task.dueDate, "date", t.locale)}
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

                  {canEdit && (
                    <>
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
                    </>
                  )}
                </CardContent>
              </Card>
            </div>
          )}

          {/* Asks panel */}
          {canViewRecord && (
            <div hidden={activeTab !== "asks"}>
              <Card>
                <CardHeader className="border-b border-border pb-4">
                  <CardTitle className="text-base font-semibold">{t("Asks")}</CardTitle>
                </CardHeader>
                <CardContent className="pt-4 space-y-4">
                  {asks.length === 0 ? (
                    <div className="flex flex-col items-center justify-center py-8 text-center text-muted-foreground">
                      <MessageSquare className="size-8 mb-2 opacity-40" />
                      <p className="text-sm">{t("No asks yet")}</p>
                    </div>
                  ) : (
                    <ul className="space-y-3">
                      {asks.map((ask) => (
                        <li key={ask.id} className="text-sm border border-border rounded-md p-3 space-y-2">
                          <div className="flex items-start justify-between gap-2">
                            <div className="flex-1 min-w-0">
                              <span className="font-medium text-foreground">{ask.title}</span>
                              {ask.detail && <p className="text-muted-foreground text-xs mt-0.5">{ask.detail}</p>}
                            </div>
                            <AskStatusBadge status={ask.status} />
                          </div>
                          <div className="flex items-center gap-2">
                            {!canEdit ? null : ask.status === "OPEN" ? (
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                onClick={() => handleAskAction(ask.id, "resolve")}
                                className="h-6 px-2 text-xs"
                              >
                                {t("Resolve")}
                              </Button>
                            ) : (
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                onClick={() => handleAskAction(ask.id, "reopen")}
                                className="h-6 px-2 text-xs"
                              >
                                {t("Reopen")}
                              </Button>
                            )}
                            <span className="text-xs text-muted-foreground">
                              {fmtBaku(ask.createdAt, "date", t.locale)}
                            </span>
                          </div>
                        </li>
                      ))}
                    </ul>
                  )}

                  {canEdit && (
                    <>
                    <Separator />

                    <form onSubmit={handleAddAsk} className="space-y-3">
                      <p className="text-sm font-medium text-foreground">{t("Add Ask")}</p>
                      <div className="space-y-1.5">
                        <Label htmlFor="askTitle">{t("Title")} <span className="text-destructive">*</span></Label>
                        <Input
                          id="askTitle"
                          placeholder={t("What are you asking for…")}
                          value={askTitle}
                          onChange={(e) => setAskTitle(e.target.value)}
                          required
                        />
                      </div>
                      <div className="space-y-1.5">
                        <Label htmlFor="askDetail">{t("Detail (optional)")}</Label>
                        <Textarea
                          id="askDetail"
                          rows={2}
                          placeholder={t("More context…")}
                          value={askDetail}
                          onChange={(e) => setAskDetail(e.target.value)}
                        />
                      </div>
                      <Button type="submit" size="sm" disabled={addingAsk}>
                        {addingAsk ? t("Adding…") : t("Add ask")}
                      </Button>
                    </form>
                    </>
                  )}
                </CardContent>
              </Card>
            </div>
          )}

          {/* Files panel */}
          {canViewFinancials && (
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
                            href={`/api/accounts/${account.id}/attachments/${att.id}`}
                            className="text-sky-700 dark:text-sky-400 hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded flex-1 min-w-0 truncate"
                            download={att.filename}
                          >
                            {att.filename}
                          </a>
                          <span className="text-xs text-muted-foreground shrink-0">
                            {(att.size / 1024).toFixed(1)} KB
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}

                  {canEdit && <Separator />}

                  {canEdit && <div className="space-y-2">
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
                  </div>}
                </CardContent>
              </Card>
            </div>
          )}

          {/* Settlement panel */}
          {canViewSettlements && (
            <div hidden={activeTab !== "settlement"}>
              <Settlement accountId={account.id} canWrite={canWriteSettlements} />
            </div>
          )}

          {/* Onboarding panel — the ONLY server-rendered copy of checklist progress on this page.
              `Onboarding` keeps its own state and does NOT call router.refresh() after a write, so
              a second server-rendered progress figure elsewhere here would go stale after the
              first tick. */}
          {canManageOnboarding && onboarding && (
            <div hidden={activeTab !== "onboarding"}>
              <Onboarding
                accountId={account.id}
                initialSteps={onboarding.steps}
                assignees={onboarding.assignees}
                initialTakesOnlinePayments={onboarding.takesOnlinePayments}
                canEdit={canEditOnboarding}
              />
            </div>
          )}

          {/* Service fees panel — what Qonshu invoices this building. `view_financials`. */}
          {canViewFinancials && (
            <div hidden={activeTab !== "serviceFees"}>
              <ServiceFees accountId={account.id} isAdmin={isAdmin} canPrice={canWriteSettlements} initialRate={account.monthlyServiceFee ?? null} />
            </div>
          )}

          {/* Objects panel */}
          <div hidden={activeTab !== "objects"}>
            <Objects accountId={account.id} />
          </div>

          {/* Analytics panel */}
          {canSeeUsageAnalytics && (
            <div hidden={activeTab !== "analytics"}>
              <Analytics accountId={account.id} isAdmin={canRecordInstalls} canSeeMoney={canSeeMoneyAnalytics} />
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
