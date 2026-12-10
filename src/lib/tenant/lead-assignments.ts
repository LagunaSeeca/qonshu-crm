import type { Lead, Prisma, PrismaClient, Role } from "@prisma/client";
import { ForbiddenError, isAdmin, NotFoundError, type SessionUser } from "@/lib/auth/guards";
import { leadScopeWhere } from "./scope";

// SEVERAL PEOPLE ON ONE LEAD. The owner's words: "For one lead several people can be assigned and it
// should show who are assigned in the crm as well."
//
// THIS TABLE IS AN AUTHORIZATION INPUT, exactly like AccountAssignment (see account-assignments.ts):
// `leadScopeWhere` reads it, so one INSERT gives a person everything the owner can do with the lead
// except delete it, reassign it, or add more people. Treat every write here as a grant.
//
// Lead.ownerId stays the one person IN CHARGE and is NEVER also a row here: one source per fact. A
// row for the owner would survive the next reassignment and quietly keep the old owner's access.

export type LeadPerson = { id: string; name: string };

// The roles a lead can be shared with. ONBOARDING, SUPPORT and PARTNER_VIEWER have no CRM at all
// (leadScopeWhere throws for them), and a SUPER_ADMIN already sees every lead, so a row for any of
// them would grant nothing and only mislead the reader of the list.
const ASSIGNABLE_ROLES: readonly Role[] = ["MEMBER", "COMPANY_ADMIN"];

// THE ELIGIBILITY RULE, ONCE, as a WHERE clause, so the picker and the write cannot disagree:
// ACTIVE, same company, on the LEAD'S team, an assignable role, and not the owner. The team match is
// not cosmetic: the MEMBER scope keeps its own `teamId` key, so a cross-team row would look like a
// grant and give nothing.
function eligibleWhere(lead: { companyId: string; teamId: string; ownerId: string }): Prisma.UserWhereInput {
  return {
    companyId: lead.companyId, teamId: lead.teamId, status: "ACTIVE",
    role: { in: [...ASSIGNABLE_ROLES] }, id: { not: lead.ownerId },
  };
}

// WHO MAY CHANGE THE LIST: the lead's owner, their team admin, a super admin. An assignee works the
// lead and may not bring others onto it. For a lead the caller can already reach, so it needs only
// the owner test on top of the role.
export function canManageLeadAssignees(user: SessionUser, lead: { ownerId: string }): boolean {
  return isAdmin(user) || lead.ownerId === user.id;
}

// 404 BEFORE 403: a lead outside the caller's scope is "not found" whether or not it exists, and
// only somebody who can already open it is told that they may not change who is on it.
async function requireManageableLead(db: PrismaClient, user: SessionUser, leadId: string): Promise<Lead> {
  const lead = await db.lead.findFirst({ where: { AND: [{ id: leadId }, leadScopeWhere(user)] } });
  if (!lead) throw new NotFoundError("lead not in scope");
  if (!canManageLeadAssignees(user, lead)) {
    throw new ForbiddenError("only the owner of a lead or a team admin may change who is assigned to it");
  }
  return lead;
}

/** Everyone `assignUserToLead` would accept for this lead, the already assigned included. */
export async function listLeadAssigneeCandidates(
  db: PrismaClient, user: SessionUser, leadId: string,
): Promise<LeadPerson[]> {
  const lead = await requireManageableLead(db, user, leadId);
  return db.user.findMany({
    where: eligibleWhere(lead), orderBy: { name: "asc" }, select: { id: true, name: true },
  });
}

// Validate every id and insert the rows, in the caller's transaction. Used by createLead, where the
// lead and its assignees must appear together or not at all. `userIds` is client input: each one is
// re-read through the rule above, and a single bad one refuses the whole request. The owner's own id
// is dropped rather than refused, because a form that changes the owner last may still carry it.
export async function addLeadAssignees(
  db: Pick<PrismaClient, "user" | "leadAssignment">,
  lead: { id: string; companyId: string; teamId: string; ownerId: string },
  userIds: readonly string[],
): Promise<void> {
  const wanted = [...new Set(userIds)].filter((id) => id !== lead.ownerId);
  if (wanted.length === 0) return;
  const found = await db.user.count({ where: { AND: [eligibleWhere(lead), { id: { in: wanted } }] } });
  // One message for unknown, inactive, wrong role and wrong team, so it confirms nothing about an id
  // the caller made up.
  if (found !== wanted.length) throw new ForbiddenError("that user cannot be assigned to this lead");
  await db.leadAssignment.createMany({
    data: wanted.map((userId) => ({ companyId: lead.companyId, leadId: lead.id, userId })),
    // Assigning somebody twice is a no-op, not a conflict.
    skipDuplicates: true,
  });
}

export async function assignUserToLead(
  db: PrismaClient, user: SessionUser, leadId: string, userId: string,
): Promise<void> {
  const lead = await requireManageableLead(db, user, leadId);
  if (userId === lead.ownerId) throw new ForbiddenError("the owner already has access to this lead");
  await addLeadAssignees(db, lead, [userId]);
}

// Take somebody off the lead, and hand back the open work they can no longer see. One transaction:
// a person who lost the lead must not stay named on its to-dos. DONE tasks keep their assignee,
// because that is history. Removing somebody who is not assigned is a no-op.
export async function unassignUserFromLead(
  db: PrismaClient, user: SessionUser, leadId: string, userId: string,
): Promise<void> {
  const lead = await requireManageableLead(db, user, leadId);
  await db.$transaction(async (tx) => {
    const removed = await tx.leadAssignment.deleteMany({ where: { leadId: lead.id, userId } });
    if (removed.count === 0) return;
    // A team admin sees the lead through their team, not through the row, so they keep their tasks.
    const stillSees = await tx.user.count({ where: { id: userId, role: "COMPANY_ADMIN", teamId: lead.teamId } });
    if (stillSees > 0) return;
    await tx.task.updateMany({
      where: { leadId: lead.id, assigneeId: userId, done: false }, data: { assigneeId: null },
    });
  });
}

// AFTER A CHANGE OF OWNER OR TEAM, drop the rows that stopped being valid: the new owner's own row
// (one source per fact) and everybody who is not on the lead's team. Runs in the reassignment's
// transaction, before the task cleanup reads who is left.
//
// `teamId: null` is spelled out because SQL's `<>` is not true for NULL: without it a person with no
// team would keep their row.
export async function pruneLeadAssignments(
  db: Pick<PrismaClient, "leadAssignment">, lead: { id: string; ownerId: string; teamId: string },
): Promise<void> {
  await db.leadAssignment.deleteMany({
    where: {
      leadId: lead.id,
      OR: [
        { userId: lead.ownerId },
        { user: { teamId: null } },
        { user: { teamId: { not: lead.teamId } } },
      ],
    },
  });
}

// WHEN A PERSON CHANGES TEAM, their rows on the old team's leads go with it, in the same transaction
// as the move (users.ts setUserTeam). The scope's own team key already hides those leads; the rows
// are removed as well so that moving the person back does not silently restore old access, and so
// that the lead does not go on showing somebody who left. Their open tasks there are released too.
export async function pruneLeadAssignmentsOutsideTeam(
  db: Pick<PrismaClient, "leadAssignment" | "task">, moved: { userId: string; teamId: string | null },
): Promise<number> {
  const rows = await db.leadAssignment.findMany({
    where: {
      userId: moved.userId,
      ...(moved.teamId ? { lead: { teamId: { not: moved.teamId } } } : {}),
    },
    select: { id: true, leadId: true },
  });
  if (rows.length === 0) return 0;
  await db.leadAssignment.deleteMany({ where: { id: { in: rows.map((r) => r.id) } } });
  await db.task.updateMany({
    where: { leadId: { in: rows.map((r) => r.leadId) }, assigneeId: moved.userId, done: false },
    data: { assigneeId: null },
  });
  return rows.length;
}

// WHEN A LEAD BECOMES A BUILDING, the people working it keep their access: each one becomes an
// AccountAssignment. In the caller's transaction, after the account's manager and team are known.
//
// Filtered by the SAME rule that governs a hand-made building assignment (account-assignments.ts
// assertEligible): active, on the building's team, and not its manager, who already has access.
export async function carryAssigneesToAccount(
  db: Pick<PrismaClient, "leadAssignment" | "accountAssignment">,
  account: { id: string; companyId: string; teamId: string; accountManagerId: string },
  leadId: string, actorId: string,
): Promise<void> {
  const rows = await db.leadAssignment.findMany({
    where: {
      leadId,
      user: {
        companyId: account.companyId, teamId: account.teamId, status: "ACTIVE",
        role: { in: [...ASSIGNABLE_ROLES] }, id: { not: account.accountManagerId },
      },
    },
    select: { userId: true },
  });
  if (rows.length === 0) return;
  await db.accountAssignment.createMany({
    data: rows.map((r) => ({
      companyId: account.companyId, accountId: account.id, userId: r.userId, createdById: actorId,
    })),
    skipDuplicates: true,
  });
}

// WHOM THE CREATE FORM MAY OFFER. There is no lead yet, so the rule is applied per person with their
// team attached, and the form narrows to the chosen owner's team. A MEMBER gets their own team here
// (unlike listAssignableUsers, which answers "who may OWN this" and gives them only themselves).
export async function listTeamColleagues(
  db: PrismaClient, user: SessionUser,
): Promise<(LeadPerson & { teamId: string })[]> {
  const { companyId, teamId } = leadScopeWhere(user);
  const rows = await db.user.findMany({
    where: {
      companyId, status: "ACTIVE", role: { in: [...ASSIGNABLE_ROLES] },
      // `{ teamId: undefined }` would be no filter at all; a super admin gets "has a team" instead.
      teamId: teamId ?? { not: null },
    },
    orderBy: { name: "asc" }, select: { id: true, name: true, teamId: true },
  });
  return rows.map((r) => ({ id: r.id, name: r.name, teamId: r.teamId as string }));
}
