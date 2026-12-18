import { redirect, notFound } from "next/navigation";
import { getSessionUser } from "@/lib/auth/session";
import { prisma } from "@/db/client";
import { isAdmin } from "@/lib/auth/guards";
import { getLead, getLeadForView, listLeadAssignees } from "@/lib/tenant/leads";
import { canManageLeadAssignees, listLeadAssigneeCandidates } from "@/lib/tenant/lead-assignments";
import { listStages } from "@/lib/tenant/stages";
import { listActivities } from "@/lib/tenant/activities";
import { listTasks } from "@/lib/tenant/tasks";
import { listAttachments } from "@/lib/tenant/attachments";
import { loadOwnerOptions, loadTeams } from "../../_lib/pickers";
import { LeadDetail } from "./LeadDetail";
import { LeadReadOnly } from "./LeadReadOnly";
import type { LeadMeeting } from "../MeetingGate";

// Meeting columns arrive with the backend change; read loosely so this compiles either way.
function meetingOf(row: object): LeadMeeting {
  const r = row as Record<string, unknown>;
  const n = (k: string) => (typeof r[k] === "number" ? (r[k] as number) : r[k] != null ? Number(r[k]) : null);
  const d = r.meetingAt;
  return {
    meetingAt: d instanceof Date ? d.toISOString() : typeof d === "string" ? d : null,
    meetingNote: (r.meetingNote as string | null | undefined) ?? null,
    apartmentCount: n("apartmentCount"),
    totalArea: n("totalArea"),
    wantsHardware: (r.wantsHardware as boolean | null | undefined) ?? null,
    hwElevatorQty: n("hwElevatorQty"),
    hwDoorQty: n("hwDoorQty"),
    hwParkingQty: n("hwParkingQty"),
    hardwareNote: (r.hardwareNote as string | null | undefined) ?? null,
  };
}

export default async function LeadDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await getSessionUser();
  if (!user) redirect("/login");

  const { id } = await params;

  // Everyone sees the full CRM list, so everyone may OPEN a lead. Only a viewer inside the write
  // scope gets the editable page; a colleague's lead is a plain read-only card (no child records).
  const view = await getLeadForView(prisma, user, id);
  if (!view) notFound();
  if (!view.canEdit) return <LeadReadOnly lead={view} meeting={meetingOf(view)} />;

  const lead = await getLead(prisma, user, id);
  if (!lead) notFound();

  const admin = isAdmin(user);
  const teams = await loadTeams(user);
  const [stages, activities, tasks, attachments, owners, assignees, candidates] = await Promise.all([
    // The LEAD's own team pipeline: the only stages it may move between, and what makes the stage
    // picker correct for the owner (who has no team of their own).
    listStages(prisma, { companyId: lead.companyId, teamId: lead.teamId }),
    listActivities(prisma, user, id),
    listTasks(prisma, user, id),
    listAttachments(prisma, user, id),
    // Only an admin can reassign, so only an admin needs the picker list.
    admin ? loadOwnerOptions(user, teams, { includeSuperAdmins: true }) : Promise.resolve([]),
    listLeadAssignees(prisma, user, id),
    // `undefined`, not `[]`: no list means this viewer may not change who is on the lead.
    canManageLeadAssignees(user, lead) ? listLeadAssigneeCandidates(prisma, user, id) : Promise.resolve(undefined),
  ]);
  // Activity authors can be anyone who touched the lead (including people the viewer cannot assign
  // to), so their names are looked up directly rather than taken from the picker list.
  const authorIds = [...new Set([lead.ownerId, ...activities.map((a) => a.authorId)].filter((x): x is string => !!x))];
  const authors = authorIds.length
    ? await prisma.user.findMany({ where: { id: { in: authorIds } }, select: { id: true, name: true, email: true } })
    : [];

  return (
    <LeadDetail
      lead={{
        id: lead.id,
        title: lead.companyName ?? lead.title,
        contactName: lead.contactName,
        email: lead.email ?? null,
        phone: lead.phone ?? null,
        companyName: lead.companyName ?? null,
        priority: lead.priority,
        stageId: lead.stageId,
        lostReason: lead.lostReason ?? null,
        ownerId: lead.ownerId,
        teamId: lead.teamId,
      }}
      meeting={meetingOf(lead)}
      stages={stages.map((s) => ({ id: s.id, name: s.name, type: s.type, requiresContact: s.requiresContact, requiresMeeting: (s as { requiresMeeting?: boolean }).requiresMeeting }))}
      activities={activities.map((a) => ({
        id: a.id,
        kind: a.kind,
        body: a.body,
        outcome: a.outcome ?? null,
        occurredAt: a.occurredAt.toISOString(),
        authorId: a.authorId ?? null,
      }))}
      tasks={tasks.map((t) => ({
        id: t.id,
        title: t.title,
        dueDate: t.dueDate ? t.dueDate.toISOString() : null,
        done: t.done,
        cancelReason: t.cancelledAt ? t.cancelReason : null,
      }))}
      attachments={attachments.map((att) => ({
        id: att.id,
        filename: att.filename,
        size: att.size,
        mime: att.mime,
      }))}
      members={authors.map((m) => ({ id: m.id, name: m.name ?? m.email }))}
      owners={owners}
      assignees={assignees}
      assigneeCandidates={candidates}
      teams={teams}
      isAdmin={admin}
      canDelete={canManageLeadAssignees(user, lead)}
      groupOwners={user.role === "SUPER_ADMIN"}
    />
  );
}
