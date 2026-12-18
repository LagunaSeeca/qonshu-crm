import { redirect, notFound } from "next/navigation";
import { getSessionUser } from "@/lib/auth/session";
import { prisma } from "@/db/client";
import { can, isAdmin } from "@/lib/auth/guards";
import { getAccountForView, listPartnerLogins } from "@/lib/tenant/accounts";
import { canEditReadableAccount } from "@/lib/tenant/scope";
import { listAccountActivities } from "@/lib/tenant/account-activities";
import { listAccountTasks } from "@/lib/tenant/account-tasks";
import { listAsks } from "@/lib/tenant/account-asks";
import { listAccountAttachments } from "@/lib/tenant/account-attachments";
import { listOnboardingSteps, listOnboardingAssignees } from "@/lib/tenant/onboarding";
import { listAccountAssignees, listAssignmentCandidates } from "@/lib/tenant/account-assignments";
import { loadOwnerOptions, loadTeams } from "../../_lib/pickers";
import { AccountDetail } from "./AccountDetail";

// ============================ WHAT IS *NOT* FETCHED IS THE ENFORCEMENT ===========================
//
// This is a server component, so everything awaited here is serialized into the RSC payload that
// reaches the browser — whether or not any component renders it. Omitting a tab in the JSX hides
// nothing: the rows would still be in the page source. So each read below is behind the capability
// that owns the data, and a viewer without that capability gets `undefined`/`null`, never a value
// the client is merely asked not to show.
//
// The role this exists for is ONBOARDING: teamless activation staff who reach a building only
// through an AccountAssignment row. They hold `manage_onboarding` but NOT `edit_accounts` and NOT
// `view_financials`, and they must not see sales notes (which discuss pricing and internal
// opinions of the client), tasks, asks, attachments, settlements, service fees or analytics.
export default async function AccountDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await getSessionUser();
  if (!user) redirect("/login");

  const { id } = await params;

  const account = await getAccountForView(prisma, user, id);
  if (!account) notFound();

  // READING AND EDITING ARE DIFFERENT SCOPES. A team admin opens every building in the company and
  // edits only their own team's, so everything below that exists to make a change (pickers, partner
  // logins, assignment candidates) is read only when `canEdit`. The server refuses the writes anyway.
  const canEdit = canEditReadableAccount(user, account);
  const admin = isAdmin(user) && canEdit;
  // The capability gates, computed once and used both to decide what to read and to tell the
  // client what it may render.
  const canViewRecord = can(user, "edit_accounts");
  const canViewFinancials = can(user, "view_financials");
  const canManageOnboarding = can(user, "manage_onboarding");
  const canManageAssignments = canEdit && can(user, "manage_account_assignments");
  // Activation staff work the checklist without holding `edit_accounts`.
  const canEditOnboarding = canManageOnboarding && (canEdit || user.role === "ONBOARDING");

  const teams = await loadTeams(user);
  const [activities, tasks, asks, attachments, owners, partnerLogins] = await Promise.all([
    // The CRM sales record — notes, follow-ups and open requests. Gated on `edit_accounts`, which
    // is the sales side plus SUPPORT, and excludes ONBOARDING.
    canViewRecord ? listAccountActivities(prisma, user, id) : Promise.resolve([]),
    canViewRecord ? listAccountTasks(prisma, user, id) : Promise.resolve([]),
    canViewRecord ? listAsks(prisma, user, id) : Promise.resolve([]),
    // Attachments are contracts and invoices — money documents, so `view_financials`.
    canViewFinancials ? listAccountAttachments(prisma, user, id) : Promise.resolve([]),
    // Only an admin can reassign, so only an admin needs the picker list.
    admin ? loadOwnerOptions(user, teams) : Promise.resolve([]),
    // Partner-login EMAIL ADDRESSES. Minting/revoking is admin-only, and so is reading the list:
    // `listPartnerLogins` authorizes on scope alone, so without this gate anyone who could see the
    // account received the building representatives' addresses in the payload.
    admin ? listPartnerLogins(prisma, user, id) : Promise.resolve([]),
  ]);

  // The activation checklist, and who staffs the building. `listOnboardingSteps` /
  // `listAccountAssignees` both assert `manage_onboarding` themselves; the gate is repeated here so
  // a viewer without it does not take a 403 on a page they are otherwise allowed to read.
  const [onboardingSteps, onboardingAssignees, assignedStaff] = canManageOnboarding
    ? await Promise.all([
        listOnboardingSteps(prisma, user, id),
        canEditOnboarding ? listOnboardingAssignees(prisma, user, id) : Promise.resolve([]),
        listAccountAssignees(prisma, user, id),
      ])
    : [undefined, undefined, undefined];

  // `undefined`, NOT `[]`. The Assignments card reads this prop as the authorization signal:
  // undefined => read-only, [] => "you may manage, but nobody is available". Collapsing them would
  // hand management controls to a viewer who cannot use them.
  const assignmentCandidates = canManageAssignments
    ? await listAssignmentCandidates(prisma, user, id)
    : undefined;

  // The manager (and activity authors) can be someone the viewer cannot assign to — a deactivated
  // user, say — so names are looked up directly rather than taken from the picker list.
  const nameIds = [...new Set([account.accountManagerId, ...activities.map((a) => a.authorId)].filter((x): x is string => !!x))];
  const people = nameIds.length
    ? await prisma.user.findMany({ where: { id: { in: nameIds } }, select: { id: true, name: true, email: true } })
    : [];

  return (
    <AccountDetail
      account={{
        id: account.id,
        name: account.name,
        website: account.website ?? null,
        industry: account.industry ?? null,
        accountManagerId: account.accountManagerId ?? null,
        primaryContactName: account.primaryContactName ?? null,
        primaryContactEmail: account.primaryContactEmail ?? null,
        primaryContactPhone: account.primaryContactPhone ?? null,
        // What Qonshu invoices this building. Never sent without `view_financials` — the Service
        // fees tab is not rendered for such a viewer either, but it is the value in the payload,
        // not the missing tab, that would have been the leak.
        monthlyServiceFee:
          canViewFinancials && account.monthlyServiceFee ? account.monthlyServiceFee.toFixed(2) : null,
        // Same gate as the usage figures on the list: the hand-entered apartment count is one.
        manualApartmentCount: can(user, "view_usage_analytics") ? account.manualApartmentCount : undefined,
        externalPartnerKey: account.partnerLinkConfirmedAt ? account.externalPartnerKey : null,
        partnerLinkPending:
          account.externalPartnerKey !== null && account.partnerLinkConfirmedAt === null,
      }}
      members={people.map((m) => ({ id: m.id, name: m.name ?? m.email }))}
      owners={owners}
      groupOwners={user.role === "SUPER_ADMIN"}
      partnerLogins={partnerLogins}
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
      asks={asks.map((k) => ({
        id: k.id,
        title: k.title,
        detail: k.detail ?? null,
        status: k.status,
        createdAt: k.createdAt.toISOString(),
        resolvedAt: k.resolvedAt ? k.resolvedAt.toISOString() : null,
      }))}
      attachments={attachments.map((att) => ({
        id: att.id,
        filename: att.filename,
        size: att.size,
        mime: att.mime,
      }))}
      onboarding={
        onboardingSteps && onboardingAssignees
          ? {
              steps: onboardingSteps,
              assignees: onboardingAssignees,
              takesOnlinePayments: account.takesOnlinePayments ?? null,
            }
          : undefined
      }
      assignedStaff={assignedStaff}
      assignmentCandidates={assignmentCandidates}
      isAdmin={admin}
      canEdit={canEdit}
      canViewRecord={canViewRecord}
      canEditOnboarding={canEditOnboarding}
      canRecordInstalls={admin || user.role === "SUPPORT"}
      canViewFinancials={canViewFinancials}
      canManageOnboarding={canManageOnboarding}
      canManageAssignments={canManageAssignments}
      canViewSettlements={can(user, "view_settlements")}
      canWriteSettlements={can(user, "write_settlements")}
      canSeeUsageAnalytics={can(user, "view_usage_analytics")}
      canSeeMoneyAnalytics={can(user, "view_money_analytics")}
      canManagePartnerAccess={admin}
    />
  );
}
