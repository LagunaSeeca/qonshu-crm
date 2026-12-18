import type { Prisma, PrismaClient } from "@prisma/client";
import { can, type SessionUser } from "@/lib/auth/guards";
import { BAKU_UTC_OFFSET_HOURS } from "@/lib/baku-time";
import {
  isClosed, workStatus,
  type WorkBoard, type WorkBoardItem, type WorkItemType, type WorkSource, type WorkStatus, type WorkWindow,
} from "@/lib/work-board-types";
import { canWriteParentTasks } from "./work-status";
import { leadScopeWhere, accountScopeWhere, planEntryScopeWhere } from "./scope";

// THE WORK BOARD READ: tasks, planned meetings, building plans and logged meetings for one date
// window, each with a derived status and the person responsible. Contract: src/lib/work-board-types.ts.
//
// SCOPE COMPOSITION (read the long comments in work.ts / scope.ts before touching a WHERE here).
// Every filter below is either `{ lead: leadBase }` / `{ account: acctBase }` (the scope as a RELATION
// filter) or an element of a top-level `AND: [...]` array. The member narrowing `OR` and the window
// `OR` are always SEPARATE ELEMENTS of that array, never keys beside a spread scope: a spread would
// replace the scope's own `AND` (the MEMBER membership test) and hand back a whole team's rows.
//
// WHO SEES WHAT. A MEMBER sees only work they are responsible for -- the same two arms as
// openWorkWhere "me" (assigned to me, or unassigned on something I own); for a logged meeting, one
// they authored or one on a record they own; for a plan, their own (planEntryScopeWhere already pins
// ownerId). A team admin sees their team, the super admin the company: the scope is the whole filter.

/** With no date window, logged meetings are history without end; keep the newest this many. */
export const LOGGED_MEETING_CAP = 200;

const DAY_MS = 86_400_000;
const OFFSET_MS = BAKU_UTC_OFFSET_HOURS * 3_600_000;

/** The instant Baku midnight starts the day `t` falls in (Baku has a fixed offset, no DST). */
function bakuDayStart(t: Date): number {
  return Math.floor((t.getTime() + OFFSET_MS) / DAY_MS) * DAY_MS - OFFSET_MS;
}

type NamedUser = { name: string | null; email: string | null } | null | undefined;
const displayName = (u: NamedUser): string => u?.name ?? u?.email ?? "—";

// A row's place on the time axis, before it becomes a card. `start`/`end` are instants; for a plan
// `end` is already the EXCLUSIVE end of its last Baku day.
type Span = { start: number | null; end: number | null; endInclusive: boolean };

function inWindow(span: Span, completedAt: Date | null, done: boolean, w: NonNullable<WorkWindow>): boolean {
  const from = w.from.getTime();
  const to = w.to.getTime();
  const { start, end } = span;
  if (start == null && end == null) {
    // Undated: only a finished one with a completion moment belongs anywhere.
    return done && completedAt != null && completedAt.getTime() >= from && completedAt.getTime() < to;
  }
  const s = start ?? end!;
  const e = end ?? start!;
  // [s, e] against [from, to). A plan's `e` is an exclusive end, so it must be strictly after `from`.
  return s < to && (span.endInclusive ? e >= from : e > from);
}

export async function getWorkBoard(
  db: PrismaClient, user: SessionUser, window: WorkWindow, now: Date = new Date(),
): Promise<WorkBoard> {
  const leadBase = leadScopeWhere(user);
  const acctBase = accountScopeWhere(user);
  const planBase = planEntryScopeWhere(user);
  const companyId = leadBase.companyId;
  const me = user.id;
  const isMember = user.role === "MEMBER";

  // ---- SQL prefilters. Supersets of what the JS pass keeps (it is the exact test); they exist so a
  // year of history is not loaded to draw one week. Null window: no date filter at all.
  // Only keys both Task and AccountTask have, so one shape fits both (and PlanEntry's own below).
  type DatedWhere = Prisma.TaskWhereInput & Prisma.AccountTaskWhereInput;
  const taskWindow = (): DatedWhere[] => {
    if (!window) return [];
    const { from, to } = window;
    return [{
      OR: [
        { startAt: { lt: to }, dueDate: { gte: from } },
        { startAt: null, dueDate: { gte: from, lt: to } },
        { dueDate: null, startAt: { gte: from, lt: to } },
        // OUTSIDE candidates: open and overdue, or open and undated.
        { done: false, dueDate: { lt: now } },
        { done: false, startAt: null, dueDate: null },
      ],
    }];
  };

  const memberTaskArms = isMember
    ? [{ OR: [{ assigneeId: me }, { assigneeId: null, lead: { ownerId: me } }] }] : [];
  const memberAcctArms = isMember
    ? [{ OR: [{ assigneeId: me }, { assigneeId: null, account: { accountManagerId: me } }] }] : [];
  const memberPlanArms = isMember
    ? [{ OR: [{ assigneeId: me }, { assigneeId: null, ownerId: me }] }] : [];

  const plannerWindow: Prisma.PlanEntryWhereInput[] = window
    ? [{
      OR: [
        { startAt: { lt: window.to }, dueDate: { gte: window.from } },
        { startAt: null, dueDate: { gte: window.from, lt: window.to } },
        { dueDate: null, startAt: { gte: window.from, lt: window.to } },
        { done: false, dueDate: { lt: now } },
        { done: false, startAt: null, dueDate: null },
        { done: true, startAt: null, dueDate: null, completedAt: { gte: window.from, lt: window.to } },
      ],
    }]
    : [];

  const DAY = DAY_MS;
  const planWindow: Prisma.ProspectPlanWhereInput[] = window
    ? [{
      OR: [
        { startDate: { lt: window.to }, endDate: { gte: new Date(window.from.getTime() - DAY) } },
        { startDate: null }, { endDate: null },
        { completedAt: null, endDate: { lt: now } },
        { completedAt: { gte: window.from, lt: window.to } },
      ],
    }]
    : [];

  const meetingWhere = <T extends Prisma.ActivityWhereInput & Prisma.AccountActivityWhereInput>(
    parent: "lead" | "account", base: unknown, ownerKey: "ownerId" | "accountManagerId",
  ): T => ({
    AND: [
      { companyId, kind: "MEETING", sourceTaskId: null, [parent]: base },
      ...(isMember ? [{ OR: [{ authorId: me }, { [parent]: { [ownerKey]: me } }] }] : []),
      ...(window ? [{ occurredAt: { gte: window.from, lt: window.to } }] : []),
    ],
  }) as T;
  const meetingTake = window ? undefined : LOGGED_MEETING_CAP;

  const [tasks, acctTasks, entries, plans, leadMeetings, acctMeetings] = await Promise.all([
    db.task.findMany({
      where: { AND: [{ companyId, lead: leadBase }, ...memberTaskArms, ...taskWindow()] },
      select: {
        id: true, title: true, kind: true, startAt: true, dueDate: true, notes: true, done: true,
        startedAt: true, cancelledAt: true, cancelReason: true, assigneeId: true, leadId: true,
        lead: { select: { title: true, companyName: true, ownerId: true } },
      },
    }),
    db.accountTask.findMany({
      where: { AND: [{ companyId, account: acctBase }, ...memberAcctArms, ...taskWindow()] },
      select: {
        id: true, title: true, kind: true, startAt: true, dueDate: true, notes: true, done: true,
        startedAt: true, cancelledAt: true, cancelReason: true, assigneeId: true, accountId: true,
        account: { select: { name: true, accountManagerId: true } },
      },
    }),
    db.planEntry.findMany({
      where: { AND: [planBase, ...memberPlanArms, ...plannerWindow] },
      select: {
        id: true, title: true, kind: true, startAt: true, dueDate: true, notes: true, done: true,
        completedAt: true, startedAt: true, cancelledAt: true, cancelReason: true, assigneeId: true, ownerId: true,
      },
    }),
    db.prospectPlan.findMany({
      where: { AND: [planBase, ...planWindow] },
      select: {
        id: true, name: true, areaName: true, startDate: true, endDate: true, notes: true, ownerId: true,
        startedAt: true, completedAt: true, cancelledAt: true, cancelReason: true,
        prospects: { select: { id: true, buildingName: true, promotedLeadId: true }, orderBy: { buildingName: "asc" } },
      },
    }),
    db.activity.findMany({
      where: meetingWhere("lead", leadBase, "ownerId"),
      select: {
        id: true, body: true, outcome: true, occurredAt: true, authorId: true, leadId: true,
        lead: { select: { title: true, companyName: true, ownerId: true } },
      },
      orderBy: { occurredAt: "desc" }, take: meetingTake,
    }),
    db.accountActivity.findMany({
      where: meetingWhere("account", acctBase, "accountManagerId"),
      select: {
        id: true, body: true, outcome: true, occurredAt: true, authorId: true, accountId: true,
        account: { select: { name: true, accountManagerId: true } },
      },
      orderBy: { occurredAt: "desc" }, take: meetingTake,
    }),
  ]);

  // ---- PEOPLE AND NAMES: ONE user query for the people list AND every name on the page.
  const wanted = new Set<string>([me]);
  const add = (id: string | null | undefined) => { if (id) wanted.add(id); };
  for (const t of tasks) { add(t.assigneeId); add(t.lead.ownerId); }
  for (const t of acctTasks) { add(t.assigneeId); add(t.account.accountManagerId); }
  for (const e of entries) { add(e.assigneeId); add(e.ownerId); }
  for (const p of plans) add(p.ownerId);
  for (const a of leadMeetings) { add(a.authorId); add(a.lead.ownerId); }
  for (const a of acctMeetings) { add(a.authorId); add(a.account.accountManagerId); }

  const peopleScope: Prisma.UserWhereInput = isMember
    ? { id: me }
    : user.role === "SUPER_ADMIN"
      ? { companyId, status: "ACTIVE", role: { in: ["COMPANY_ADMIN", "MEMBER"] } }
      : { companyId, teamId: user.teamId!, status: "ACTIVE", role: { in: ["COMPANY_ADMIN", "MEMBER"] } };
  const users = await db.user.findMany({
    where: { companyId, OR: [{ id: { in: [...wanted] } }, peopleScope] },
    select: { id: true, name: true, email: true, role: true, status: true, teamId: true },
  });
  const nameOf = new Map(users.map((u) => [u.id, displayName(u)]));
  const people = (isMember
    ? users.filter((u) => u.id === me)
    : users.filter((u) =>
      u.status === "ACTIVE" && (u.role === "COMPANY_ADMIN" || u.role === "MEMBER")
      && (user.role === "SUPER_ADMIN" || u.teamId === user.teamId)))
    .map((u) => ({ id: u.id, name: displayName(u) }))
    .sort((a, b) => a.name.localeCompare(b.name));

  // ---- CLASSIFY. One pass: build each card, decide window membership, and count what the window
  // leaves out (open AND overdue, or open AND undated).
  const nowMs = now.getTime();
  const items: WorkBoardItem[] = [];
  // One bucket per person, type and status; flattened to the non-zero rows at the end.
  const outsideMap = new Map<string, { personId: string | null; type: WorkItemType; status: WorkStatus; overdue: number; undated: number }>();
  const bump = (it: WorkBoardItem, k: "overdue" | "undated") => {
    const key = `${it.personId}|${it.type}|${it.status}`;
    const row = outsideMap.get(key) ?? { personId: it.personId, type: it.type, status: it.status, overdue: 0, undated: 0 };
    row[k]++; outsideMap.set(key, row);
  };

  function place(
    item: WorkBoardItem, span: Span, completedAt: Date | null,
  ) {
    const done = isClosed(item.status);
    const hasDates = span.start != null || span.end != null;
    if (!window || inWindow(span, completedAt, done, window)) { items.push(item); return; }
    if (done) return;
    if (!hasDates) bump(item, "undated");
    else if (item.overdue) bump(item, "overdue");
  }

  const iso = (t: number | null) => (t == null ? null : new Date(t).toISOString());
  const taskType = (kind: string): WorkItemType => (kind === "MEETING" ? "MEETING" : "TASK");

  type TaskLike = {
    id: string; title: string; kind: "TASK" | "CALL" | "MEETING" | "EMAIL"; startAt: Date | null;
    dueDate: Date | null; notes: string | null; done: boolean; startedAt: Date | null; assigneeId: string | null;
    cancelledAt: Date | null; cancelReason: string | null;
  };
  function taskItem(
    source: WorkSource, t: TaskLike, ownerId: string | null,
    parent: WorkBoardItem["parent"], canEdit: boolean, completedAt: Date | null,
  ) {
    const personId = t.assigneeId ?? ownerId;
    const status = workStatus(t);
    place({
      key: `${source}-${t.id}`, source, id: t.id, type: taskType(t.kind), kind: t.kind, title: t.title,
      status, cancelReason: status === "CANCELLED" ? t.cancelReason : null,
      overdue: !isClosed(status) && t.dueDate != null && t.dueDate.getTime() < nowMs,
      personId, personName: personId ? nameOf.get(personId) ?? "—" : "—",
      startAt: t.startAt?.toISOString() ?? null, dueAt: t.dueDate?.toISOString() ?? null,
      notes: t.notes, parent, areaName: null, buildings: [], canEdit,
    }, { start: t.startAt?.getTime() ?? null, end: t.dueDate?.getTime() ?? null, endInclusive: true }, completedAt ?? t.cancelledAt);
  }

  for (const t of tasks) {
    taskItem("LEAD_TASK", t, t.lead.ownerId,
      { type: "LEAD", id: t.leadId, title: t.lead.companyName ?? t.lead.title },
      // getLead(leadScopeWhere) is the write gate and the rows above were read through that scope;
      // the route-level role list (work-status.ts) is the rest.
      canWriteParentTasks(user), null);
  }
  // toggleAccountTask = assertCan(edit_accounts) + getWritableAccount (accountScopeWhere, as read).
  const canEditAccounts = can(user, "edit_accounts") && canWriteParentTasks(user);
  for (const t of acctTasks) {
    taskItem("ACCOUNT_TASK", t, t.account.accountManagerId,
      { type: "ACCOUNT", id: t.accountId, title: t.account.name }, canEditAccounts, null);
  }
  for (const e of entries) {
    taskItem("PLAN_ENTRY", e, e.ownerId, null, true, e.completedAt);
  }

  for (const p of plans) {
    const status = workStatus({ done: p.completedAt != null, startedAt: p.startedAt, cancelledAt: p.cancelledAt });
    const first = p.startDate ?? p.endDate;
    const last = p.endDate ?? p.startDate;
    // endDate is an inclusive last DAY, stored as Baku midnight of that day (the form sends
    // bakuToInstant(date)). The plan runs to the END of that day; tolerate a stored time of day.
    const start = first ? bakuDayStart(first) : null;
    const endExclusive = last ? bakuDayStart(last) + DAY : null;
    place({
      key: `BUILDING_PLAN-${p.id}`, source: "BUILDING_PLAN", id: p.id, type: "PLAN", kind: null,
      title: p.name, status, cancelReason: status === "CANCELLED" ? p.cancelReason : null,
      overdue: !isClosed(status) && endExclusive != null && endExclusive <= nowMs,
      personId: p.ownerId, personName: nameOf.get(p.ownerId) ?? "—",
      startAt: iso(start), dueAt: p.endDate ? iso(bakuDayStart(p.endDate)) : iso(start),
      notes: p.notes, parent: null, areaName: p.areaName,
      buildings: p.prospects.map((b) => ({ id: b.id, name: b.buildingName, leadId: b.promotedLeadId })),
      canEdit: true,
    }, { start, end: endExclusive, endInclusive: false }, p.completedAt ?? p.cancelledAt);
  }

  // Logged meetings are DONE history on one instant; already windowed in SQL (or capped when not).
  const logged: WorkBoardItem[] = [
    ...leadMeetings.map((a) => loggedItem(a.id, a.body, a.outcome, a.occurredAt, a.authorId ?? a.lead.ownerId,
      { type: "LEAD", id: a.leadId, title: a.lead.companyName ?? a.lead.title })),
    ...acctMeetings.map((a) => loggedItem(a.id, a.body, a.outcome, a.occurredAt, a.authorId ?? a.account.accountManagerId,
      { type: "ACCOUNT", id: a.accountId, title: a.account.name })),
  ];
  function loggedItem(
    id: string, body: string, outcome: string | null, at: Date, personId: string | null, parent: WorkBoardItem["parent"],
  ): WorkBoardItem {
    return {
      key: `LOGGED_MEETING-${id}`, source: "LOGGED_MEETING", id, type: "MEETING", kind: "MEETING",
      title: body, status: "DONE", cancelReason: null, overdue: false,
      personId, personName: personId ? nameOf.get(personId) ?? "—" : "—",
      startAt: at.toISOString(), dueAt: at.toISOString(), notes: outcome, parent,
      areaName: null, buildings: [], canEdit: false,
    };
  }
  logged.sort((a, b) => b.startAt!.localeCompare(a.startAt!));
  items.push(...(window ? logged : logged.slice(0, LOGGED_MEETING_CAP)));

  // Soonest first; undated last; title breaks ties so the order is stable.
  const when = (i: WorkBoardItem) => i.dueAt ?? i.startAt;
  items.sort((a, b) => {
    const x = when(a), y = when(b);
    if (x && y && x !== y) return x < y ? -1 : 1;
    if (!x && y) return 1;
    if (x && !y) return -1;
    return a.title.localeCompare(b.title);
  });

  return { items, people, outside: [...outsideMap.values()] };
}
