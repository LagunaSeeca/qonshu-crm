// THE PURE HALF OF THE WORK BOARD: URL filters, grouping, ordering, labels. Nothing here reads the
// clock or the network, so the page, the client components and the tests all agree.

import { bakuToday, fmtBaku } from "@/lib/baku-time";
import type { MessageKey, Translator } from "@/lib/i18n/core";
import {
  WORK_STATUSES,
  isClosed,
  type WorkBoard,
  type WorkBoardItem,
  type WorkItemType,
  type WorkStatus,
} from "@/lib/work-board-types";
import {
  DEFAULT_RANGE,
  parseCustomDates,
  parseRange,
  type CustomDates,
  type Range,
} from "./range";

export type WorkView = "board" | "plans" | "tasks" | "buildings";
export const WORK_VIEWS: readonly WorkView[] = ["board", "plans", "tasks", "buildings"];

type SearchParams = Record<string, string | string[] | undefined>;

export function parseView(sp: SearchParams): WorkView {
  const v = sp.view;
  return typeof v === "string" && (WORK_VIEWS as readonly string[]).includes(v) ? (v as WorkView) : "board";
}

// ---------------------------------------------------------------- filters in the URL

export type WorkFilters = {
  /** Person ids. Empty = everyone. */
  person: string[];
  /** Empty = every status. */
  status: WorkStatus[];
  range: Range;
  custom?: CustomDates;
  /** `?focus=outside`: only open work that is overdue or has no date, whatever the dates. */
  late?: boolean;
};

const STATUS_PARAM: Record<WorkStatus, string> = { TODO: "todo", IN_PROGRESS: "in_progress", DONE: "done", CANCELLED: "cancelled" };
const OPEN: WorkStatus[] = ["TODO", "IN_PROGRESS"];

export const STATUS_LABELS: Record<WorkStatus, MessageKey> = {
  TODO: "To do",
  IN_PROGRESS: "In progress",
  DONE: "Done",
  CANCELLED: "Cancelled",
};

const first = (v: string | string[] | undefined) => (typeof v === "string" ? v : "");

/** `?status=todo,in_progress` or the alias `open`. Unknown words are ignored; none left = all. */
export function parseStatuses(v: string | string[] | undefined): WorkStatus[] {
  const found = new Set<WorkStatus>();
  for (const word of first(v).split(",").map((s) => s.trim().toLowerCase())) {
    if (word === "open") OPEN.forEach((s) => found.add(s));
    const status = WORK_STATUSES.find((s) => STATUS_PARAM[s] === word);
    if (status) found.add(status);
  }
  return WORK_STATUSES.filter((s) => found.has(s));
}

export function statusParam(statuses: readonly WorkStatus[]): string {
  const ordered = WORK_STATUSES.filter((s) => statuses.includes(s));
  if (ordered.length === 0 || ordered.length === WORK_STATUSES.length) return "";
  if (ordered.length === 2 && ordered[0] === "TODO" && ordered[1] === "IN_PROGRESS") return "open";
  return ordered.map((s) => STATUS_PARAM[s]).join(",");
}

export function parsePeople(v: string | string[] | undefined): string[] {
  return [...new Set(first(v).split(",").map((s) => s.trim()).filter(Boolean))];
}

export function parseFilters(sp: SearchParams): WorkFilters {
  const late = sp.focus === "outside";
  // The late view reads every date: what it lists is exactly what the dates left out.
  const custom = late ? undefined : parseCustomDates(sp);
  return { person: parsePeople(sp.person), status: parseStatuses(sp.status), range: late ? "all" : parseRange(sp), custom, late };
}

/** The query string for a filter set. Defaults are left out, so a clean URL is the default view. */
export function filterQuery(f: WorkFilters): URLSearchParams {
  const sp = new URLSearchParams();
  if (f.person.length) sp.set("person", f.person.join(","));
  const status = statusParam(f.status);
  if (status) sp.set("status", status);
  if (f.late) sp.set("focus", "outside");
  else if (f.range !== DEFAULT_RANGE) sp.set("range", f.range);
  if (!f.late && f.range === "custom" && f.custom) {
    sp.set("from", f.custom.from);
    sp.set("to", f.custom.to);
  }
  return sp;
}

/** `/work` for a view and a filter set. The Board is the default view and is left out. */
export function workHref(view: WorkView, f: WorkFilters, extra: Record<string, string> = {}): string {
  const sp = filterQuery(f);
  if (view !== "board") sp.set("view", view);
  for (const [k, v] of Object.entries(extra)) sp.set(k, v);
  const qs = sp.toString();
  return qs ? `/work?${qs}` : "/work";
}

export function toggleIn<T>(list: readonly T[], value: T): T[] {
  return list.includes(value) ? list.filter((x) => x !== value) : [...list, value];
}

// ---------------------------------------------------------------- narrowing

export function applyFilters(items: readonly WorkBoardItem[], f: Pick<WorkFilters, "person" | "status" | "late">): WorkBoardItem[] {
  return items.filter(
    (i) =>
      (f.person.length === 0 || (i.personId !== null && f.person.includes(i.personId))) &&
      (f.status.length === 0 || f.status.includes(i.status)) &&
      (!f.late || (!isClosed(i.status) && (i.overdue || (!i.startAt && !i.dueAt)))),
  );
}

/**
 * What the dates leave out, for exactly the people, status and tab on screen. The read gives one row
 * per person, type and status, so nothing here is guessed.
 */
export function outsideCounts(
  rows: WorkBoard["outside"],
  f: Pick<WorkFilters, "person" | "status">,
  types: readonly WorkItemType[],
): { overdue: number; undated: number } {
  const out = { overdue: 0, undated: 0 };
  for (const r of rows) {
    if (!types.includes(r.type)) continue;
    if (f.person.length > 0 && !(r.personId !== null && f.person.includes(r.personId))) continue;
    if (f.status.length > 0 && !f.status.includes(r.status)) continue;
    out.overdue += r.overdue;
    out.undated += r.undated;
  }
  return out;
}

/** Person ids the page does not know are dropped, so a stale link cannot invent a column. */
export function knownPeople(ids: readonly string[], people: readonly { id: string }[]): string[] {
  return ids.filter((id) => people.some((p) => p.id === id));
}

export function itemsOfType(items: readonly WorkBoardItem[], types: readonly WorkItemType[]): WorkBoardItem[] {
  return items.filter((i) => types.includes(i.type));
}

const timeOf = (i: WorkBoardItem) => {
  const v = i.startAt ?? i.dueAt;
  return v ? new Date(v).getTime() : Number.POSITIVE_INFINITY;
};

/** By date, soonest first; undated last. */
export function sortItems(items: readonly WorkBoardItem[]): WorkBoardItem[] {
  return [...items].sort((a, b) => timeOf(a) - timeOf(b) || a.title.localeCompare(b.title));
}

// ---------------------------------------------------------------- grouping

export const UNASSIGNED_ID = "__none";

export type StatusCounts = Record<WorkStatus, number> & { overdue: number };

export function countStatuses(items: readonly WorkBoardItem[]): StatusCounts {
  const c: StatusCounts = { TODO: 0, IN_PROGRESS: 0, DONE: 0, CANCELLED: 0, overdue: 0 };
  for (const i of items) {
    c[i.status] += 1;
    if (i.overdue && !isClosed(i.status)) c.overdue += 1;
  }
  return c;
}

export type PersonColumn = {
  id: string;
  /** Empty for the "no one" column: the view supplies the translated word. */
  name: string;
  items: WorkBoardItem[];
  counts: StatusCounts;
};

/**
 * One column per responsible person, each ordered by date.
 *
 * With people picked in the filter, every one of them gets a column, empty or not: someone who was
 * asked for and is missing reads as a bug. With no pick, people with nothing to do are left out and
 * counted in `hidden` so the page can say so.
 */
export function groupByPerson(
  items: readonly WorkBoardItem[],
  people: readonly { id: string; name: string }[],
  picked: readonly string[],
): { columns: PersonColumn[]; hidden: number } {
  const byPerson = new Map<string, WorkBoardItem[]>();
  for (const i of items) {
    const key = i.personId ?? UNASSIGNED_ID;
    const list = byPerson.get(key) ?? [];
    list.push(i);
    byPerson.set(key, list);
  }
  const nameOf = (id: string) =>
    people.find((p) => p.id === id)?.name ?? byPerson.get(id)?.[0]?.personName ?? "";
  const make = (id: string): PersonColumn => {
    const own = sortItems(byPerson.get(id) ?? []);
    return { id, name: id === UNASSIGNED_ID ? "" : nameOf(id), items: own, counts: countStatuses(own) };
  };

  if (picked.length > 0) {
    // In the order the people list gives, not the order they were clicked in.
    const ids = people.filter((p) => picked.includes(p.id)).map((p) => p.id);
    for (const id of picked) if (!ids.includes(id)) ids.push(id);
    return { columns: ids.map(make), hidden: 0 };
  }

  const ids = [...byPerson.keys()].filter((id) => id !== UNASSIGNED_ID);
  ids.sort((a, b) => nameOf(a).localeCompare(nameOf(b)));
  if (byPerson.has(UNASSIGNED_ID)) ids.push(UNASSIGNED_ID);
  const hidden = people.filter((p) => !byPerson.has(p.id)).length;
  return { columns: ids.map(make), hidden };
}

export function byStatus(items: readonly WorkBoardItem[]): Record<WorkStatus, WorkBoardItem[]> {
  const out: Record<WorkStatus, WorkBoardItem[]> = { TODO: [], IN_PROGRESS: [], DONE: [], CANCELLED: [] };
  for (const i of sortItems(items)) out[i.status].push(i);
  return out;
}

export function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  const letters = parts.length === 1 ? parts[0].slice(0, 2) : parts[0][0] + parts[parts.length - 1][0];
  return letters.toLocaleUpperCase();
}

// ---------------------------------------------------------------- status on the wire

/** A card the viewer may change: its table must accept a status, and the server said so. */
export function canChangeStatus(i: Pick<WorkBoardItem, "source" | "canEdit">): boolean {
  return i.canEdit && i.source !== "LOGGED_MEETING";
}

export function statusUrl(i: Pick<WorkBoardItem, "source" | "id">): string {
  return `/api/work/items/${i.source}/${encodeURIComponent(i.id)}/status`;
}

/** What the card shows while a change is on its way: a closed card is never overdue. */
export function withStatus(i: WorkBoardItem, status: WorkStatus, reason?: string): WorkBoardItem {
  return { ...i, status, cancelReason: status === "CANCELLED" ? reason ?? i.cancelReason : null, overdue: isClosed(status) ? false : i.overdue };
}

// ---------------------------------------------------------------- labels

export function typeLabel(i: Pick<WorkBoardItem, "type" | "kind">): MessageKey {
  if (i.type === "PLAN") return "Plan";
  if (i.type === "MEETING") return "Meeting";
  if (i.kind === "CALL") return "Call";
  if (i.kind === "EMAIL") return "Email";
  return "Task";
}

/**
 * "HH:MM" Baku for an item that has only an end. Empty when it is just a date, which is stored in
 * three ways: 23:59 Baku (this page), 00:00 Baku, and 00:00 UTC = 04:00 Baku (the lead and building
 * pages send a bare "2026-11-03"). Nobody's 04:00 is a real appointment.
 */
export function dueClock(i: Pick<WorkBoardItem, "type" | "startAt" | "dueAt">): string {
  if (i.type === "PLAN" || i.startAt || !i.dueAt) return "";
  const time = fmtBaku(i.dueAt, "time");
  return ["23:59", "00:00", "04:00"].includes(time) ? "" : time;
}

/** When a card happens, in Baku time: a plan's days, a meeting's hours, a task's date. */
export function whenLabel(i: Pick<WorkBoardItem, "type" | "startAt" | "dueAt">, t: Translator): string {
  const { startAt, dueAt } = i;
  if (!startAt && !dueAt) return t("No date");
  const day = (v: string) => fmtBaku(v, "date", t.locale);
  if (i.type === "PLAN") {
    const a = startAt ?? dueAt!;
    const b = dueAt ?? startAt!;
    return day(a) === day(b) ? day(a) : `${day(a)} – ${day(b)}`;
  }
  if (startAt && dueAt && startAt !== dueAt) {
    return bakuToday(new Date(startAt)) === bakuToday(new Date(dueAt))
      ? `${day(startAt)}, ${fmtBaku(startAt, "time")}–${fmtBaku(dueAt, "time")}`
      : `${fmtBaku(startAt, "dateTime", t.locale)} – ${fmtBaku(dueAt, "dateTime", t.locale)}`;
  }
  if (startAt) return fmtBaku(startAt, "dateTime", t.locale);
  // A meeting saved with only its end (14:00) still has a time of day.
  return dueClock(i) ? fmtBaku(dueAt!, "dateTime", t.locale) : day(dueAt!);
}

// ---------------------------------------------------------------- creating

/** A plan's name is derived, never asked: "Bayil, 05 Dec 2026" or "Bayil, 05 Dec 2026 – 12 Dec 2026". */
export function planName(area: string, from: string, to: string, locale: Parameters<typeof fmtBaku>[2]): string {
  const day = (d: string) => fmtBaku(`${d}T12:00:00+04:00`, "date", locale);
  const when = !to || to === from ? day(from) : `${day(from)} – ${day(to)}`;
  return `${area.trim()}, ${when}`.slice(0, 120);
}

/** The people the page may filter by, with the viewer first, for the person pickers. */
export function peopleOptions(board: Pick<WorkBoard, "people">, meId: string) {
  return [...board.people].sort((a, b) => (a.id === meId ? -1 : b.id === meId ? 1 : a.name.localeCompare(b.name)));
}
