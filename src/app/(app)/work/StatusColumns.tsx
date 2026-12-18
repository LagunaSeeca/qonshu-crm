"use client";
import { useState } from "react";
import {
  DndContext,
  PointerSensor,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core";
import { Badge } from "@/components/ui/badge";
import { useT } from "@/lib/i18n/client";
import { cn } from "@/lib/utils";
import { WORK_STATUSES, type WorkBoardItem, type WorkStatus } from "@/lib/work-board-types";
import { STATUS_LABELS, byStatus, canChangeStatus } from "./board";
import { CancelDialog } from "./CancelDialog";
import { CardDetails } from "./CardDetails";
import { useStatusChange } from "./useStatusChange";
import { WorkCard } from "./WorkCard";

// To do / In progress / Done / Cancelled, side by side. A card moves by drag (the Sales board's approach: a few
// pixels of movement before a drag starts, so a click still opens the card) or by the status menu
// on the card itself, which is the way for a keyboard or a phone.

function DraggableCard({
  item,
  saving,
  onOpen,
  onStatus,
}: {
  item: WorkBoardItem;
  saving: boolean;
  onOpen(i: WorkBoardItem): void;
  onStatus(i: WorkBoardItem, s: WorkStatus): void;
}) {
  const { listeners, setNodeRef, transform, isDragging } = useDraggable({ id: item.key, disabled: !canChangeStatus(item) });
  const style = transform ? { transform: `translate(${transform.x}px, ${transform.y}px)`, zIndex: 50 } : undefined;
  return (
    <div
      ref={setNodeRef}
      style={style}
      {...listeners}
      className={cn(canChangeStatus(item) && "cursor-grab active:cursor-grabbing", isDragging && "relative opacity-80")}
    >
      <WorkCard item={item} showPerson saving={saving} onOpen={onOpen} onStatus={onStatus} />
    </div>
  );
}

function Column({
  status,
  items,
  saving,
  onOpen,
  onStatus,
}: {
  status: WorkStatus;
  items: WorkBoardItem[];
  saving: Set<string>;
  onOpen(i: WorkBoardItem): void;
  onStatus(i: WorkBoardItem, s: WorkStatus): void;
}) {
  const t = useT();
  const { setNodeRef, isOver } = useDroppable({ id: status });
  return (
    <section
      ref={setNodeRef}
      aria-label={t(STATUS_LABELS[status])}
      className={cn(
        "min-w-0 rounded-lg border bg-muted/40 transition-colors duration-150",
        isOver ? "border-sky-400 bg-sky-50/60 dark:bg-sky-950/40" : "border-border",
      )}
    >
      <div className="flex items-center justify-between gap-2 border-b border-border p-3">
        <h3 className="text-sm font-semibold">{t(STATUS_LABELS[status])}</h3>
        <Badge variant="secondary" className="text-xs tabular-nums">{items.length}</Badge>
      </div>
      <div className="min-h-16 p-3">
        {items.map((i) => (
          <DraggableCard key={i.key} item={i} saving={saving.has(i.key)} onOpen={onOpen} onStatus={onStatus} />
        ))}
        {items.length === 0 && <p className="py-4 text-center text-xs text-muted-foreground">{t("Nothing here")}</p>}
      </div>
    </section>
  );
}

export function StatusColumns({ items, people }: { items: WorkBoardItem[]; people?: { id: string; name: string }[] }) {
  const { shown, change, saving, cancelDialog } = useStatusChange(items);
  const [open, setOpen] = useState<string | null>(null);
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 8 } }));
  const groups = byStatus(shown);
  const opened = shown.find((i) => i.key === open) ?? null;

  function onDragEnd(e: DragEndEvent) {
    const item = shown.find((i) => i.key === String(e.active.id));
    const to = e.over ? WORK_STATUSES.find((s) => s === String(e.over!.id)) : undefined;
    if (item && to) void change(item, to);
  }

  return (
    <>
      {/* A fixed id: dnd-kit otherwise numbers its aria ids, and server and browser disagree. */}
      <DndContext id="work-status-columns" sensors={sensors} onDragEnd={onDragEnd}>
        <div className="grid items-start gap-4 md:grid-cols-2 xl:grid-cols-4">
          {WORK_STATUSES.map((s) => (
            <Column key={s} status={s} items={groups[s]} saving={saving} onOpen={(i) => setOpen(i.key)} onStatus={change} />
          ))}
        </div>
      </DndContext>
      <CancelDialog {...cancelDialog} />
      <CardDetails item={opened} people={people} onClose={() => setOpen(null)} />
    </>
  );
}
