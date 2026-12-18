import type { WorkBoardItem } from "@/lib/work-board-types";

/** A board card with sensible defaults; tests override what they care about. */
export function card(over: Partial<WorkBoardItem> & { id: string }): WorkBoardItem {
  const source = over.source ?? "LEAD_TASK";
  return {
    key: `${source}-${over.id}`,
    source,
    type: "TASK",
    kind: "TASK",
    title: `Item ${over.id}`,
    status: "TODO",
    cancelReason: null,
    overdue: false,
    personId: "u1",
    personName: "Aysel",
    startAt: null,
    dueAt: "2026-12-10T10:00:00.000Z",
    notes: null,
    parent: null,
    areaName: null,
    buildings: [],
    canEdit: true,
    ...over,
  };
}
