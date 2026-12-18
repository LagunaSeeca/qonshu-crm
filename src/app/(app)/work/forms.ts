// THE PURE HALF OF THE TWO CREATE FORMS: what is checked and what is sent. The dialogs only collect
// the values, so the payloads can be tested without opening one.

import { bakuToInstant } from "@/lib/baku-time";
import type { Locale, MessageKey } from "@/lib/i18n/core";
import { planName } from "./board";

export type Problems<K extends string> = Partial<Record<K, MessageKey>>;

// ---------------------------------------------------------------- plan

export type PlanDraft = {
  area: string;
  buildings: string[];
  from: string;
  /** Empty = a one-day plan. */
  to: string;
  notes: string;
  /** Admins only; empty = the viewer. */
  ownerId: string;
};

export type PlanField = "area" | "from" | "to" | "owner";

export function validatePlan(d: PlanDraft, mustPickOwner: boolean): Problems<PlanField> {
  const p: Problems<PlanField> = {};
  if (!d.area.trim()) p.area = "Enter the area.";
  if (!d.from) p.from = "Date is required.";
  if (d.from && d.to && d.to < d.from) p.to = "To date must not be before the from date.";
  if (mustPickOwner && !d.ownerId) p.owner = "Choose who will own this building.";
  return p;
}

export function planRequest(d: PlanDraft, locale: Locale) {
  const area = d.area.trim();
  const to = d.to || d.from;
  return {
    url: "/api/prospect-plans",
    body: {
      name: planName(area, d.from, to, locale),
      areaName: area,
      startDate: bakuToInstant(d.from),
      endDate: bakuToInstant(to),
      notes: d.notes.trim() || undefined,
      ownerId: d.ownerId || undefined,
      buildings: d.buildings.map((buildingName) => ({ buildingName })),
    },
  };
}

/** Building names from typed or pasted text: split on new lines, commas and semicolons; no repeats. */
export function parseBuildingNames(text: string, existing: readonly string[] = []): string[] {
  const seen = new Set(existing.map((n) => n.toLocaleLowerCase()));
  const out: string[] = [];
  for (const raw of text.split(/[\n\r,;]+/)) {
    const name = raw.trim().replace(/\s+/g, " ").slice(0, 120);
    const key = name.toLocaleLowerCase();
    if (name && !seen.has(key)) {
      seen.add(key);
      out.push(name);
    }
  }
  return out;
}

/** The buildings a 409 says are already in the register. Tolerant of the list's exact key and shape. */
export function duplicateNames(body: Record<string, unknown> | null): string[] {
  if (!body) return [];
  for (const key of ["names", "buildings", "existing", "duplicates", "conflicts"]) {
    const v = body[key];
    if (!Array.isArray(v)) continue;
    const names = v
      .map((x) => (typeof x === "string" ? x : x && typeof x === "object" ? ((x as Record<string, unknown>).name ?? (x as Record<string, unknown>).buildingName) : null))
      .filter((x): x is string => typeof x === "string" && x.trim() !== "");
    if (names.length) return names;
  }
  return [];
}

// ---------------------------------------------------------------- task or meeting

export type TaskKind = "TASK" | "MEETING";

export type TaskDraft = {
  kind: TaskKind;
  title: string;
  date: string;
  /** Start time. Optional for a task; a meeting happens at a time, so it needs one. */
  from: string;
  until: string;
  notes: string;
  /** "", "LEAD:<id>" or "ACCOUNT:<id>". */
  link: string;
  /** Empty = me. */
  personId: string;
};

export type TaskField = "title" | "date" | "from" | "until" | "person";

/** `mustPickPerson`: a super admin has no time of their own, so a free-standing item needs someone. */
export function validateTask(d: TaskDraft, mustPickPerson = false): Problems<TaskField> {
  const p: Problems<TaskField> = {};
  const title = d.title.trim();
  if (!title) p.title = "Title is required.";
  else if (title.length > 120) p.title = "Title must be 120 characters or fewer.";
  if (!d.date) p.date = "Date is required.";
  if (d.kind === "MEETING" && !d.from) p.from = "A meeting needs a start time.";
  if (d.from && d.until && d.until <= d.from) p.until = "End must be after start.";
  if (d.until && !d.from) p.until = "Start time is required.";
  if (mustPickPerson && !d.link && !d.personId) p.person = "Choose who this is for.";
  return p;
}

const HOUR_MS = 3_600_000;

/** Baku wall clock in, ISO instants out. No time = due by the end of the day. */
export function taskTimes(d: Pick<TaskDraft, "date" | "from" | "until">): { startAt?: string; dueAt: string } {
  if (!d.from) return { dueAt: bakuToInstant(d.date, "23:59") };
  const startAt = bakuToInstant(d.date, d.from);
  const dueAt = d.until ? bakuToInstant(d.date, d.until) : new Date(new Date(startAt).getTime() + HOUR_MS).toISOString();
  return { startAt, dueAt };
}

/**
 * ONE FORM, TWO ROUTES. Your own work goes through /api/work/plan, which books it as a plan entry or
 * on the lead/building. Giving it to someone else needs the lead or building's task route, the only
 * one that takes an assignee.
 */
export function taskRequest(d: TaskDraft, meId: string) {
  const { startAt, dueAt } = taskTimes(d);
  const notes = d.notes.trim() || undefined;
  const title = d.title.trim();
  const [type, id] = d.link ? d.link.split(":") : ["", ""];
  const other = d.personId && d.personId !== meId ? d.personId : undefined;
  if (other && (type === "LEAD" || type === "ACCOUNT")) {
    return {
      url: type === "LEAD" ? `/api/leads/${id}/tasks` : `/api/accounts/${id}/tasks`,
      body: { title, kind: d.kind, dueDate: dueAt, startAt, assigneeId: other, notes },
    };
  }
  return {
    url: "/api/work/plan",
    body: {
      mode: type === "LEAD" ? "LEAD" : type === "ACCOUNT" ? "ACCOUNT" : "NONE",
      leadId: type === "LEAD" ? id : undefined,
      accountId: type === "ACCOUNT" ? id : undefined,
      kind: d.kind,
      title,
      startAt,
      dueAt,
      notes,
      // Free-standing only: whose time it is. A member's pick is ignored by the server.
      ownerId: !type ? d.personId || undefined : undefined,
    },
  };
}

// ---------------------------------------------------------------- editing a card

/**
 * What the edit form holds for a task, meeting or entry. `date` is the start day and `endDate` the
 * day it ends: they differ for something that runs past midnight. `from` empty means no start; then
 * `until` is the time it is due (a meeting saved with only an end keeps it).
 */
export type EditDraft = {
  title: string;
  date: string;
  endDate: string;
  from: string;
  until: string;
  notes: string;
  personId: string;
};

const DAY_MS = 86_400_000;
const dayNumber = (d: string) => Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10)) / DAY_MS;
function addDays(d: string, n: number): string {
  return new Date((dayNumber(d) + n) * DAY_MS).toISOString().slice(0, 10);
}

const datesChanged = (a: EditDraft, b: EditDraft) =>
  a.date !== b.date || a.endDate !== b.endDate || a.from !== b.from || a.until !== b.until;

/**
 * The two instants for an edited draft. The end day follows the start day (so a card that runs
 * past midnight keeps its length when it is moved); full date-times are what get compared.
 */
export function editTimes(before: EditDraft, after: EditDraft): { startAt: string | null; dueDate: string } {
  const endDay = addDays(before.endDate || before.date, dayNumber(after.date) - dayNumber(before.date));
  const startAt = after.from ? bakuToInstant(after.date, after.from) : null;
  if (!after.until) {
    return {
      startAt,
      dueDate: startAt ? new Date(new Date(startAt).getTime() + HOUR_MS).toISOString() : bakuToInstant(endDay, "23:59"),
    };
  }
  return { startAt, dueDate: bakuToInstant(endDay, after.until) };
}

/**
 * The PATCH body for /api/work/items/{source}/{id}. Only what the person changed is sent. The
 * stored dates are left alone unless date or time was touched, and then BOTH are sent, because the
 * server checks their order only when it has both.
 */
export function editRequest(before: EditDraft, after: EditDraft) {
  const body: Record<string, unknown> = {};
  if (after.title.trim() !== before.title.trim()) body.title = after.title.trim();
  if (after.notes.trim() !== before.notes.trim()) body.notes = after.notes.trim() || null;
  if (after.personId !== before.personId) body.assigneeId = after.personId || null;
  if (datesChanged(before, after)) Object.assign(body, editTimes(before, after));
  return body;
}

export function validateEdit(before: EditDraft, after: EditDraft): Problems<"title" | "date" | "until"> {
  const p: Problems<"title" | "date" | "until"> = {};
  if (!after.title.trim()) p.title = "Title is required.";
  if (!after.date) p.date = "Date is required.";
  if (p.date || !datesChanged(before, after)) return p;
  const { startAt, dueDate } = editTimes(before, after);
  if (startAt && new Date(dueDate) <= new Date(startAt)) p.until = "End must be after start.";
  return p;
}

// ---------------------------------------------------------------- editing a plan

export type PlanEdit = { name: string; area: string; from: string; to: string; notes: string };

/**
 * A plan's name is derived until somebody types one. Keep a typed name: send `name` only when the
 * person changed it, or when the old name was the generated one and the area or dates moved.
 */
export function planEditRequest(before: PlanEdit, after: PlanEdit, locale: Locale) {
  const body: Record<string, unknown> = {};
  const area = after.area.trim();
  const moved = area !== before.area.trim() || after.from !== before.from || after.to !== before.to;
  const wasGenerated = before.name === planName(before.area, before.from, before.to, locale);
  if (after.name.trim() !== before.name.trim()) body.name = after.name.trim().slice(0, 120);
  else if (moved && wasGenerated) body.name = planName(area, after.from, after.to, locale);
  if (area !== before.area.trim()) body.areaName = area;
  if (after.from !== before.from) body.startDate = bakuToInstant(after.from);
  if (after.to !== before.to) body.endDate = bakuToInstant(after.to);
  if (after.notes.trim() !== before.notes.trim()) body.notes = after.notes.trim() || null;
  return body;
}

// ---------------------------------------------------------------- server refusals

/** The words for a refusal the user can act on; falls back to the server's own message. */
export function refusalKey(status: number, body: Record<string, unknown> | null): MessageKey | null {
  if (body?.error === "assignee_no_access") return "This person is not assigned to that lead or building.";
  if (status === 409 && body?.error === "status_changed") return "Someone else changed this card. It now shows the latest status.";
  return null;
}
