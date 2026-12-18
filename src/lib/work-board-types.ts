// The shape the Work board is built from. Client-safe: no server imports.

// DERIVED, NEVER STORED. Every work table keeps `done` (or `completedAt` for a building plan) as the
// one record of completion, `cancelledAt` of being called off and `startedAt` of being under way. A stored status
// column beside `done` could disagree with it; these cannot.
export const WORK_STATUSES = ["TODO", "IN_PROGRESS", "DONE", "CANCELLED"] as const;
export type WorkStatus = (typeof WORK_STATUSES)[number];

/** Finished one way or the other: never overdue, never counted as open. */
export const isClosed = (s: WorkStatus) => s === "DONE" || s === "CANCELLED";

export const CANCEL_REASON_MAX = 500;

export function workStatus(row: { done: boolean; startedAt: Date | string | null; cancelledAt?: Date | string | null }): WorkStatus {
  if (row.done) return "DONE";
  if (row.cancelledAt) return "CANCELLED";
  return row.startedAt ? "IN_PROGRESS" : "TODO";
}

// Which table a card comes from. LOGGED_MEETING is a meeting written straight onto a lead or building
// with no task behind it: history, always DONE, and read-only on the board.
export const WORK_SOURCES = ["LEAD_TASK", "ACCOUNT_TASK", "PLAN_ENTRY", "BUILDING_PLAN", "LOGGED_MEETING"] as const;
export type WorkSource = (typeof WORK_SOURCES)[number];

export type WorkItemType = "TASK" | "MEETING" | "PLAN";

export type WorkBoardItem = {
  /** `${source}-${id}`: unique across tables. */
  key: string;
  source: WorkSource;
  id: string;
  type: WorkItemType;
  kind: "TASK" | "CALL" | "MEETING" | "EMAIL" | null;
  title: string;
  status: WorkStatus;
  /** Why it was called off. Null unless CANCELLED. */
  cancelReason: string | null;
  /** Still open and its end is in the past. A building plan is late only after its last day ends. */
  overdue: boolean;
  /** The responsible person: the assignee, else the owner of the record. */
  personId: string | null;
  personName: string;
  /** ISO strings. A plan's two ends are its first and last day. */
  startAt: string | null;
  dueAt: string | null;
  notes: string | null;
  parent: { type: "LEAD" | "ACCOUNT"; id: string; title: string } | null;
  areaName: string | null;
  /** Building plans only; empty for everything else. */
  buildings: { id: string; name: string; leadId: string | null }[];
  canEdit: boolean;
};

export type WorkBoard = {
  items: WorkBoardItem[];
  /** Everyone the viewer may filter by, including people with nothing in the window. */
  people: { id: string; name: string }[];
  /**
   * Open work the date window leaves out, so a filter never hides it silently. One row per person and
   * type, so the page can add up exactly the people and the tab it is showing. Empty when nothing is
   * left out.
   */
  outside: { personId: string | null; type: WorkItemType; status: WorkStatus; overdue: number; undated: number }[];
};

/** Half-open [from, to), in Baku days. Null = no date filter. */
export type WorkWindow = { from: Date; to: Date } | null;
