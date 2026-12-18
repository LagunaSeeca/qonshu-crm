import type { Prisma, PrismaClient } from "@prisma/client";
import type { SessionUser } from "@/lib/auth/guards";
import { leadScopeWhere, accountScopeWhere, planEntryScopeWhere } from "./scope";

// `name` is nullable and `email` is the fallback identity everywhere else in the app
// (leads.ts listLeadCards uses the same expression).
type NamedUser = { name: string | null; email: string | null } | null | undefined;
const displayName = (u: NamedUser): string => u?.name ?? u?.email ?? "—";

/**
 * ASSIGNEE NAMES FOR A WHOLE PAGE IN **ONE** QUERY — never one lookup per row.
 *
 * `assigneeId` is a bare column on Task / AccountTask / PlanEntry (no relation in the schema), so
 * it cannot be resolved with a relation `select` the way the parent's owner can. This takes the
 * already-merged rows, collects the distinct non-null assignee ids, and issues a single
 * `user.findMany` — skipped entirely when nothing in the list is delegated.
 *
 * Filtered by `companyId` as well as id: the assignees of in-scope rows are always in the row's
 * own company (assertAssignable), so this can only ever narrow, and it cannot be used to read a
 * name across a tenant boundary.
 *
 * `fallbackName` is the PARENT RECORD'S OWNER, already resolved through the parent relation at no
 * extra query cost. An assignee we could not resolve (deactivated and moved out of the company,
 * say) falls back to it rather than to a blank column.
 */
async function withAssigneeNames<T extends { assigneeId: string | null; fallbackName: string }>(
  db: Pick<PrismaClient, "user">,
  companyId: string,
  rows: T[],
): Promise<(Omit<T, "assigneeId" | "fallbackName"> & { assigneeName: string })[]> {
  const ids = [...new Set(rows.map((r) => r.assigneeId).filter((x): x is string => !!x))];
  const byId = new Map<string, string>();
  if (ids.length > 0) {
    const users = await db.user.findMany({
      where: { companyId, id: { in: ids } },
      select: { id: true, name: true, email: true },
    });
    for (const u of users) byId.set(u.id, displayName(u));
  }
  return rows.map(({ assigneeId, fallbackName, ...row }) => ({
    ...row,
    assigneeName: (assigneeId && byId.get(assigneeId)) || fallbackName,
  }));
}

export type WorkParentType = "LEAD" | "ACCOUNT";

// A PLANNED ITEM HAS NO PARENT. PlanEntry rows are free-standing work (its visibility comes from
// its own companyId/teamId/ownerId columns, not from a lead or an account), so a work row now has
// a third parent type and a parent id/title that can be absent. "NONE" rather than reusing one of
// the two existing values, because a consumer MUST NOT build a link for these: there is nothing to
// link to. A renderer switching on parentType therefore has to handle the no-parent case
// explicitly instead of silently producing `/crm/null`.
export type WorkTaskParentType = WorkParentType | "NONE";

export type WorkTask = {
  id: string;
  title: string;
  dueDate: Date | null;
  parentType: WorkTaskParentType;
  // Both null exactly when parentType === "NONE".
  parentId: string | null;
  parentTitle: string | null;
  // WHOSE TASK IT IS -- the assignee when the row has one, otherwise the PARENT RECORD'S OWNER
  // (the lead's owner, the account's manager, the plan entry's owner). Needed because the team
  // view (`who: "team"`) lists other people's rows, and a list of undifferentiated titles cannot
  // be acted on. Never null: "—" when the user row carries neither a name nor an email, matching
  // UpcomingMeeting.ownerName and LeadCard.ownerName, so no consumer invents its own placeholder.
  assigneeName: string;
};

export type WorkMeeting = {
  id: string;
  body: string;
  outcome: string | null;
  occurredAt: Date;
  parentType: WorkParentType;
  parentId: string;
  parentTitle: string;
};

export type MyWork = { tasks: WorkTask[]; meetings: WorkMeeting[] };

// ================================================================================================
// THE ONE DEFINITION OF "OPEN WORK", shared by the /work list AND by the dashboard's
// "Open tasks" / "Overdue" tiles.
//
// WHY IT EXISTS. The dashboard and /work used to count DIFFERENT POPULATIONS, so the tile could
// never be reconciled with the list it claimed to summarize:
//   * the dashboard counted EVERY open row in scope -- for a MEMBER that included tasks on their
//     own leads that had been DELEGATED AWAY to somebody else;
//   * and for PlanEntry it counted only rows the member OWNED, so an entry an admin had assigned
//     to them was missing from the number while /work showed it;
//   * /work meanwhile showed "assigned to me, or unassigned on something I own".
// Three rules for one concept. Now there is one builder, used by both, so the number and the list
// are the SAME QUERY by construction -- a divergence is no longer expressible.
//
// SCOPE COMPOSITION -- THE PART THAT COULD LEAK. scope.ts:220-240 documents that `{ ...scope, OR }`
// or `{ ...scope, AND }` beside an accountScopeWhere object FAILS OPEN: the spread copies the
// scope's own `AND` (which carries the MEMBER membership test) and the literal's key REPLACES it,
// returning the WHOLE TEAM. Every where below therefore uses one of the two sanctioned forms only:
//   * `{ lead: leadBase }` / `{ account: acctBase }` -- the scope as a RELATION filter, and
//   * `{ AND: [leadBase, ...filters] }` -- the scope NESTED, for PlanEntry, which has no parent
//     and whose own companyId/teamId/ownerId columns ARE its authorization.
// The ownership `OR` is always a SEPARATE ELEMENT of that top-level `AND` array, never a sibling
// key of a spread scope.
// ================================================================================================

/**
 * WHOSE open work to count or list.
 *  - "me":   assigned to me, OR unassigned on a record I own. Ownership applies to every role, so
 *            a team admin's "me" is their own rows and not the team's.
 *  - "team": the caller's whole VISIBLE BOOK, with no ownership narrowing on top of the scope --
 *            which for a MEMBER is still only their own rows, because the scope says so.
 */
export type WorkAudience = "me" | "team";

export type OpenWorkWhere = {
  companyId: string;
  task: Prisma.TaskWhereInput;
  accountTask: Prisma.AccountTaskWhereInput;
  planEntry: Prisma.PlanEntryWhereInput;
};

/**
 * The WHERE clauses behind open work, one per table.
 *
 * `extra` is ANDed onto each of the three (the dashboard passes `{ dueDate: { lt: now } }` to turn
 * the open counts into overdue counts; getMyPlanned passes `{ startAt: { not: null } }`). It is
 * appended as its own element of the top-level `AND` array, so it can never clobber a scope key.
 * Both keys exist on all three tables with the same meaning, which is why one shape fits them all.
 *
 * leadScopeWhere/accountScopeWhere reject PARTNER_VIEWER, ONBOARDING and companyless/teamless
 * sessions before any query runs, so this throws for them exactly as every other tenant read does.
 */
export function openWorkWhere(
  user: SessionUser,
  who: WorkAudience,
  extra?: { dueDate?: Prisma.DateTimeNullableFilter; startAt?: Prisma.DateTimeNullableFilter },
): OpenWorkWhere {
  const leadBase = leadScopeWhere(user);
  const acctBase = accountScopeWhere(user);
  const planBase = planEntryScopeWhere(user);
  const companyId = leadBase.companyId;
  const me = user.id;
  // A cancelled item is closed: it is nobody's open work.
  const open = { companyId, done: false, cancelledAt: null };
  const tail = extra ? [extra] : [];
  // "me" narrows with the SAME two arms on all three tables: delegated to me, or nobody's yet and
  // the parent is mine. MINE MEANS THE PERSON IN CHARGE, not everybody assigned to the lead: an
  // unassigned follow-up has exactly one person answerable for it, and a lead with three people on
  // it must not put the same to-do on three lists. For "team" the arms are simply absent -- the scope is the whole filter.
  const minePlan = who === "me" ? [{ OR: [{ assigneeId: me }, { assigneeId: null, ownerId: me }] }] : [];
  return {
    companyId,
    task: {
      AND: [
        { ...open, lead: leadBase },
        ...(who === "me"
          ? [{ OR: [{ assigneeId: me }, { assigneeId: null, lead: { ownerId: me } }] }]
          : []),
        ...tail,
      ],
    },
    accountTask: {
      AND: [
        { ...open, account: acctBase },
        ...(who === "me"
          ? [{ OR: [{ assigneeId: me }, { assigneeId: null, account: { accountManagerId: me } }] }]
          : []),
        ...tail,
      ],
    },
    // Its OWN scope, not the lead's: being assigned to a colleague's lead must not show their planner.
    // NESTED, never spread: `{ ...planBase, OR: [...] }` would hand a MEMBER their whole
    // team's personal planners (scope.ts).
    planEntry: { AND: [planBase, { done: false, cancelledAt: null }, ...minePlan, ...tail] },
  };
}

/**
 * THE ROWS BEHIND THE COUNT. `getOpenWork(db, user, who)` and the dashboard's open-task count read
 * the SAME `openWorkWhere(user, who)`, so `rows.length` equals the tile for every role -- that
 * equality is asserted in work.test.ts for a member, a team admin and a super admin.
 *
 * Sorted by due date, undated last (the same comparator /work already used).
 */
export async function getOpenWork(
  db: PrismaClient,
  user: SessionUser,
  who: WorkAudience,
): Promise<WorkTask[]> {
  const w = openWorkWhere(user, who);

  const [leadTasks, acctTasks, planEntries] = await Promise.all([
    db.task.findMany({
      where: w.task,
      // The fallback owner comes THROUGH THE PARENT RELATION, so the unassigned case (the common
      // one) costs no extra query at all -- the same shape getUpcomingMeetings uses.
      select: {
        id: true, title: true, dueDate: true, assigneeId: true, leadId: true,
        lead: { select: { title: true, companyName: true, owner: { select: { name: true, email: true } } } },
      },
      orderBy: { dueDate: "asc" },
    }),
    db.accountTask.findMany({
      where: w.accountTask,
      select: {
        id: true, title: true, dueDate: true, assigneeId: true, accountId: true,
        account: { select: { name: true, accountManager: { select: { name: true, email: true } } } },
      },
      orderBy: { dueDate: "asc" },
    }),
    db.planEntry.findMany({
      where: w.planEntry,
      select: {
        id: true, title: true, dueDate: true, assigneeId: true,
        owner: { select: { name: true, email: true } },
      },
      orderBy: { dueDate: "asc" },
    }),
  ]);

  const merged = [
    ...leadTasks.map((t) => ({
      id: t.id, title: t.title, dueDate: t.dueDate,
      parentType: "LEAD" as const, parentId: t.leadId, parentTitle: t.lead.companyName ?? t.lead.title,
      assigneeId: t.assigneeId, fallbackName: displayName(t.lead.owner),
    })),
    ...acctTasks.map((t) => ({
      id: t.id, title: t.title, dueDate: t.dueDate,
      parentType: "ACCOUNT" as const, parentId: t.accountId, parentTitle: t.account.name,
      assigneeId: t.assigneeId, fallbackName: displayName(t.account.accountManager),
    })),
    // No parent: nothing to select a title from, and nowhere to navigate.
    ...planEntries.map((p) => ({
      id: p.id, title: p.title, dueDate: p.dueDate,
      parentType: "NONE" as const, parentId: null, parentTitle: null,
      assigneeId: p.assigneeId, fallbackName: displayName(p.owner),
    })),
  ];

  // ONE user query for the whole list, after the merge -- never one per row.
  const named = await withAssigneeNames(db, w.companyId, merged);
  return named.sort((a, b) => {
    if (!a.dueDate && !b.dueDate) return 0;
    if (!a.dueDate) return 1;
    if (!b.dueDate) return -1;
    return a.dueDate.getTime() - b.dueDate.getTime();
  });
}

/**
 * Cross-entity "my work": open tasks + recent meetings that are MINE.
 *  - Tasks: `getOpenWork(db, user, "me")` -- THE SHARED BUILDER the dashboard tile counts from.
 *    The rule is no longer restated here; see openWorkWhere above.
 *  - Meetings: on a lead/account I own, or authored by me (capped at 20).
 * Ownership applies to every role (a team admin's "my work" is their own, not the team's).
 *
 * THE PARENT FILTER IS THE FULL SCOPE, UNMODIFIED — leadScopeWhere/accountScopeWhere exactly as
 * they come, `ownerId`/`accountManagerId` included. It used to strip those two keys so that the
 * `assigneeId: me` / `authorId: me` arms could reach across a MEMBER's whole TEAM, and that strip
 * was a title-level leak: a member who had once been handed a task on, or had logged a meeting
 * against, a teammate's record kept reading its name LIVE from a row they 404 on. Reassignment
 * clears open task assignments (leads.ts clearUnseeableAssignees, and the mirror of it in
 * updateAccount), but AUTHORSHIP of an Activity is permanent history and nothing can clear it —
 * so the strip left `authorId: me` matching any parent in the team forever.
 *
 * It costs no legitimate row. A MEMBER is only ever an assignable assignee on a record they can
 * open (tasks.ts / account-tasks.ts assertAssignable: the owner/manager, somebody assigned to the
 * record, or a COMPANY_ADMIN of its team — nobody else), and can only author an activity on a record
 * in their scope (activities.ts / account-activities.ts both resolve the parent through
 * getLead/getAccount first). So for a MEMBER, "assigned to me" and "authored by me" already imply
 * "mine" at the moment of the write; the only rows the full filter removes are ones where that
 * stopped being true — which is precisely the leak. For a COMPANY_ADMIN and a SUPER_ADMIN the
 * scope carries no owner key at all, so admin-assigned work is untouched.
 *
 * leadScopeWhere/accountScopeWhere also reject PARTNER_VIEWER and companyless callers.
 */
export async function getMyWork(db: PrismaClient, user: SessionUser): Promise<MyWork> {
  const leadBase = leadScopeWhere(user);
  const acctBase = accountScopeWhere(user);
  const companyId = leadBase.companyId;
  const me = user.id;

  const [tasks, leadMeetings, acctMeetings] = await Promise.all([
    // ONE SHARED DEFINITION: the /work list is literally the rows the dashboard tile counts.
    getOpenWork(db, user, "me"),
    db.activity.findMany({
      where: {
        companyId, kind: "MEETING", lead: leadBase,
        OR: [{ authorId: me }, { lead: { ownerId: me } }],
      },
      include: { lead: { select: { title: true, companyName: true } } },
      orderBy: { occurredAt: "desc" },
      take: 20,
    }),
    db.accountActivity.findMany({
      where: {
        companyId, kind: "MEETING", account: acctBase,
        OR: [{ authorId: me }, { account: { accountManagerId: me } }],
      },
      include: { account: { select: { name: true } } },
      orderBy: { occurredAt: "desc" },
      take: 20,
    }),
  ]);

  const meetings: WorkMeeting[] = [
    ...leadMeetings.map((a) => ({
      id: a.id, body: a.body, outcome: a.outcome, occurredAt: a.occurredAt,
      parentType: "LEAD" as const, parentId: a.leadId, parentTitle: a.lead.companyName ?? a.lead.title,
    })),
    ...acctMeetings.map((a) => ({
      id: a.id, body: a.body, outcome: a.outcome, occurredAt: a.occurredAt,
      parentType: "ACCOUNT" as const, parentId: a.accountId, parentTitle: a.account.name,
    })),
  ]
    .sort((a, b) => b.occurredAt.getTime() - a.occurredAt.getTime())
    .slice(0, 20);

  return { tasks, meetings };
}


// ================================================================================================
// THE READ BEHIND THE "Planned" CARD -- my open work that has a START TIME.
//
// IT LIVES HERE, BESIDE getMyWork, AND THAT IS THE POINT. It was written in the UI layer
// (src/app/(app)/work/_lib/planned.ts) as a verbatim copy of getMyWork's scope and ownership rules
// because the agent that wrote it had no access to this directory -- which left the "my work" rule
// in two places with nothing holding the copy to the original. That is exactly how the leak
// documented at the top of getMyWork happened. One module, one rule, one test file.
//
// Why not getMyWork itself: its WorkTask carries no `startAt`, and the planner's whole point is the
// time box ("10:00-11:00"). Why not getUpcomingMeetings: that is the caller's whole VISIBLE BOOK (a
// team admin sees the team's) and it is bounded `dueDate >= now`, so it can show neither "mine
// only" nor the overdue group this card leads with.
//
// OWNERSHIP AND SCOPE ARE getMyWork'S, NOT LOOSENED: the same two OR arms (assigned to me, or
// unassigned on something I own) and the same scope objects. In particular the PlanEntry read nests
// `planEntryScopeWhere` under `AND` with the OR beside it there -- `{ ...scope, OR: [...] }` fails open
// and would hand a MEMBER their whole team's planner (scope.ts). planEntryScopeWhere also
// refuses PARTNER_VIEWER, ONBOARDING and a companyless session before any query runs.
// ================================================================================================

export type PlannedItem = {
  id: string;
  title: string;
  startAt: Date | null;
  dueDate: Date | null;
  parentType: WorkTaskParentType;
  parentId: string | null;
  parentTitle: string | null;
};

/**
 * My open work that has a START TIME — the planner's rows, overdue ones included (there is no
 * lower bound on the date here; the card groups them itself).
 */
export async function getMyPlanned(
  db: PrismaClient, user: SessionUser, who: WorkAudience = "me",
): Promise<PlannedItem[]> {
  // A row with no `startAt` is a plain to-do, not a planned block of time: it belongs in the Tasks
  // card, and showing it here would mean rendering a time range that does not exist. Everything
  // else -- scope, the two ownership arms, `done: false` -- is openWorkWhere's, not restated here:
  // this card IS getMyWork's rows restricted to `startAt != null`, and that is now true by
  // construction rather than by two copies of the rule agreeing.
  // `who: "team"` is the admin's read: the scope alone (a MEMBER's scope is still only their own).
  const w = openWorkWhere(user, who, { startAt: { not: null } });

  const [leadRows, acctRows, planRows] = await Promise.all([
    db.task.findMany({
      where: w.task,
      select: {
        id: true, title: true, startAt: true, dueDate: true, leadId: true,
        lead: { select: { title: true, companyName: true } },
      },
      orderBy: { startAt: "asc" },
    }),
    db.accountTask.findMany({
      where: w.accountTask,
      select: {
        id: true, title: true, startAt: true, dueDate: true, accountId: true,
        account: { select: { name: true } },
      },
      orderBy: { startAt: "asc" },
    }),
    db.planEntry.findMany({
      where: w.planEntry,
      select: { id: true, title: true, startAt: true, dueDate: true },
      orderBy: { startAt: "asc" },
    }),
  ]);

  return [
    ...leadRows.map((t) => ({
      id: t.id, title: t.title, startAt: t.startAt, dueDate: t.dueDate,
      parentType: "LEAD" as const, parentId: t.leadId,
      parentTitle: t.lead.companyName ?? t.lead.title,
    })),
    ...acctRows.map((t) => ({
      id: t.id, title: t.title, startAt: t.startAt, dueDate: t.dueDate,
      parentType: "ACCOUNT" as const, parentId: t.accountId, parentTitle: t.account.name,
    })),
    ...planRows.map((p) => ({
      id: p.id, title: p.title, startAt: p.startAt, dueDate: p.dueDate,
      parentType: "NONE" as const, parentId: null, parentTitle: null,
    })),
  ].sort((a, b) => (a.startAt?.getTime() ?? 0) - (b.startAt?.getTime() ?? 0));
}


export type UpcomingMeeting = {
  id: string;
  title: string;
  startAt: Date | null;
  dueDate: Date | null;
  parentType: WorkTaskParentType;
  parentId: string | null;
  parentTitle: string | null;
  // WHOSE MEETING IT IS -- the assignee when the row has one, otherwise the record's owner (the
  // lead's owner, the account's manager, the plan entry's owner). The dashboard panel renders this
  // as an owner column for admins, whose "upcoming meetings" span their whole team.
  //
  // Never null: "—" when the user row carries neither a name nor an email, matching LeadCard's
  // ownerName, so no consumer has to invent a placeholder of its own.
  ownerName: string;
};

/**
 * The dashboard's "next meetings": open MEETING-kind planned items still in the future, across all
 * three tables, soonest first.
 *
 * DELIBERATELY NOT PART OF getDashboardStats. reports.ts reuses getDashboardStats for its own
 * roll-up and would inherit these three reads on every report render, for a list no report shows.
 * The dashboard page calls this alongside the stats instead.
 *
 * COST: three indexed `findMany`s with `take: limit`, scoped THROUGH THE PARENT RELATION
 * (`{ lead: ... }` / `{ account: ... }`) rather than by sending an id `IN` list back to Postgres --
 * the same shape dashboard.ts uses, and for the same two reasons: an org-wide id list is a huge
 * bind-parameter payload, and the filtering is work the database can do itself. There is no
 * per-account fan-out here and no partner-API call of any kind: the dashboard already issues up to
 * ~600 upstream partner calls per render, and this must add nothing to that.
 *
 * SCOPE, not ownership: unlike getMyWork this is the caller's whole visible book (a team admin sees
 * their team's upcoming meetings). leadScopeWhere/accountScopeWhere still refuse PARTNER_VIEWER,
 * ONBOARDING and companyless callers, and for a MEMBER the scope is their own rows anyway.
 */
export async function getUpcomingMeetings(
  db: PrismaClient,
  user: SessionUser,
  opts: { limit?: number } = {},
): Promise<UpcomingMeeting[]> {
  const limit = opts.limit ?? 5;
  const leadBase = leadScopeWhere(user);
  const acctBase = accountScopeWhere(user);
  const planBase = planEntryScopeWhere(user);
  const companyId = leadBase.companyId;
  const now = new Date();
  // `dueDate: { gte: now }` already excludes nulls, so an undated plan is never "upcoming".
  const planned = { kind: "MEETING" as const, done: false, cancelledAt: null, dueDate: { gte: now } };

  const [leadRows, acctRows, planRows] = await Promise.all([
    db.task.findMany({
      where: { companyId, lead: leadBase, ...planned },
      // The OWNER NAME COMES THROUGH THE PARENT RELATION -- `lead.owner` / `account.accountManager`
      // / `planEntry.owner` -- so the unassigned case (the common one) costs NO extra query at all.
      select: {
        id: true, title: true, startAt: true, dueDate: true, assigneeId: true, leadId: true,
        lead: { select: { title: true, companyName: true, owner: { select: { name: true, email: true } } } },
      },
      orderBy: { dueDate: "asc" },
      take: limit,
    }),
    db.accountTask.findMany({
      where: { companyId, account: acctBase, ...planned },
      select: {
        id: true, title: true, startAt: true, dueDate: true, assigneeId: true, accountId: true,
        account: { select: { name: true, accountManager: { select: { name: true, email: true } } } },
      },
      orderBy: { dueDate: "asc" },
      take: limit,
    }),
    // Flat scope + AND, exactly as in getMyWork: never `{ ...planBase, OR: [...] }`.
    db.planEntry.findMany({
      where: { AND: [planBase, planned] },
      select: {
        id: true, title: true, startAt: true, dueDate: true, assigneeId: true,
        owner: { select: { name: true, email: true } },
      },
      orderBy: { dueDate: "asc" },
      take: limit,
    }),
  ]);

  const merged = [
    ...leadRows.map((t) => ({
      id: t.id, title: t.title, startAt: t.startAt, dueDate: t.dueDate,
      parentType: "LEAD" as const, parentId: t.leadId, parentTitle: t.lead.companyName ?? t.lead.title,
      assigneeId: t.assigneeId, fallbackName: displayName(t.lead.owner),
    })),
    ...acctRows.map((t) => ({
      id: t.id, title: t.title, startAt: t.startAt, dueDate: t.dueDate,
      parentType: "ACCOUNT" as const, parentId: t.accountId, parentTitle: t.account.name,
      assigneeId: t.assigneeId, fallbackName: displayName(t.account.accountManager),
    })),
    ...planRows.map((p) => ({
      id: p.id, title: p.title, startAt: p.startAt, dueDate: p.dueDate,
      parentType: "NONE" as const, parentId: null, parentTitle: null,
      assigneeId: p.assigneeId, fallbackName: displayName(p.owner),
    })),
  ]
    // Each read took `limit` of its own, so the merged list is re-sorted and cut back to `limit`:
    // the soonest `limit` meetings overall, whichever table they came from.
    .sort((a, b) => (a.dueDate?.getTime() ?? 0) - (b.dueDate?.getTime() ?? 0))
    .slice(0, limit);

  // ASSIGNEE NAMES: ONE query for the WHOLE page, and only after the slice -- so the id list is at
  // most `limit` long (5 by default), never an org-wide `IN`. The batching, the company filter and
  // the owner fallback all live in `withAssigneeNames` (top of this file), shared with getOpenWork
  // so there is one implementation of "whose row is this" rather than two that can drift.
  const named = await withAssigneeNames(db, companyId, merged);
  // The field is called `ownerName` on this DTO and `assigneeName` on WorkTask; same value.
  return named.map(({ assigneeName, ...row }) => ({ ...row, ownerName: assigneeName }));
}

/**
 * HOW MANY OF THE CALLER'S MEETINGS ARE OVERDUE -- open MEETING-kind rows whose end has passed,
 * across the same three tables and under the same scope as getUpcomingMeetings.
 *
 * WHY IT EXISTS: the dashboard's "N overdue" line beneath the upcoming-meetings panel was reading
 * `stats.activity.overdueTasks`, which counts EVERY overdue task (plain to-dos, calls, emails,
 * account tasks). A meetings panel that reports the to-do backlog is simply the wrong number.
 *
 * Same cost discipline as getUpcomingMeetings: three indexed `count`s scoped THROUGH THE PARENT
 * RELATION, no id `IN` list, no per-account fan-out, no partner-API call -- and deliberately NOT
 * part of getDashboardStats, which reports.ts reuses.
 */
export async function countOverdueMeetings(
  db: PrismaClient,
  user: SessionUser,
  now: Date = new Date(),
): Promise<number> {
  const leadBase = leadScopeWhere(user);
  const acctBase = accountScopeWhere(user);
  const planBase = planEntryScopeWhere(user);
  const companyId = leadBase.companyId;
  // The same definition of overdue as tasks.ts isOverdue: open, dated, and the END of the box is
  // strictly in the past. `dueDate: { lt: now }` already excludes nulls, so an undated meeting is
  // never overdue.
  const late = { kind: "MEETING" as const, done: false, cancelledAt: null, dueDate: { lt: now } };

  const [leadCount, acctCount, planCount] = await Promise.all([
    db.task.count({ where: { companyId, lead: leadBase, ...late } }),
    db.accountTask.count({ where: { companyId, account: acctBase, ...late } }),
    db.planEntry.count({ where: { AND: [planBase, late] } }),
  ]);
  return leadCount + acctCount + planCount;
}
