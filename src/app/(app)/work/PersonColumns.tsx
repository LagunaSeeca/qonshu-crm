"use client";
import { useState } from "react";
import { AlertTriangle } from "lucide-react";
import { useT } from "@/lib/i18n/client";
import { cn } from "@/lib/utils";
import { WORK_STATUSES, type WorkBoardItem } from "@/lib/work-board-types";
import { STATUS_LABELS, groupByPerson, initials } from "./board";
import { CancelDialog } from "./CancelDialog";
import { CardDetails } from "./CardDetails";
import { useStatusChange } from "./useStatusChange";
import { WorkCard } from "./WorkCard";

// THE BOARD: one column per responsible person, name and counts on top, their cards below by date.
// Side by side and scrolling sideways from a laptop up; stacked on a phone.
export function PersonColumns({
  items,
  people,
  picked,
  assignable,
}: {
  items: WorkBoardItem[];
  people: { id: string; name: string }[];
  picked: string[];
  /** Who a card can be handed to, for the edit form. */
  assignable?: { id: string; name: string }[];
}) {
  const t = useT();
  const { shown, change, saving, cancelDialog } = useStatusChange(items);
  const [open, setOpen] = useState<string | null>(null);
  const { columns, hidden } = groupByPerson(shown, people, picked);
  const opened = shown.find((i) => i.key === open) ?? null;

  return (
    <>
      {hidden > 0 && (
        <p className="text-xs text-muted-foreground">
          {t.n(hidden, "{count} person with nothing in these dates is not shown.", "{count} people with nothing in these dates are not shown.")}
        </p>
      )}
      {columns.length === 0 ? (
        <p className="rounded-lg border border-dashed border-border py-12 text-center text-sm text-muted-foreground">
          {t("Nothing to do in these dates.")}
        </p>
      ) : (
        <div className="flex flex-col gap-4 md:flex-row md:items-start md:overflow-x-auto md:pb-4">
          {columns.map((c) => {
            const name = c.name || t("Unassigned");
            return (
              <section
                key={c.id}
                aria-label={name}
                className="rounded-lg border border-border bg-muted/40 md:w-72 md:flex-none"
              >
                <header className="space-y-2 border-b border-border p-3">
                  <div className="flex items-center gap-2">
                    <span
                      aria-hidden
                      className="flex size-8 shrink-0 items-center justify-center rounded-full bg-primary/10 text-xs font-semibold text-primary"
                    >
                      {initials(name)}
                    </span>
                    <h3 className="min-w-0 flex-1 truncate text-sm font-semibold">{name}</h3>
                    {c.counts.overdue > 0 && (
                      <span
                        className="inline-flex items-center gap-0.5 text-xs font-medium tabular-nums text-amber-700 dark:text-amber-400"
                        title={t("{count} overdue", { count: c.counts.overdue })}
                        aria-label={t("{count} overdue", { count: c.counts.overdue })}
                      >
                        <AlertTriangle className="size-3" aria-hidden />
                        {c.counts.overdue}
                      </span>
                    )}
                  </div>
                  <ul className="flex flex-wrap gap-1.5 text-[11px] text-muted-foreground">
                    {WORK_STATUSES.filter((s) => s !== "CANCELLED" || c.counts.CANCELLED > 0).map((s) => (
                      <li key={s} className="rounded-full border border-border bg-background px-2 py-0.5">
                        {t(STATUS_LABELS[s])} <span className="font-semibold tabular-nums text-foreground">{c.counts[s]}</span>
                      </li>
                    ))}
                  </ul>
                </header>
                <div className={cn("p-3", c.items.length === 0 && "py-6")}>
                  {c.items.map((i) => (
                    <WorkCard key={i.key} item={i} saving={saving.has(i.key)} onOpen={(x) => setOpen(x.key)} onStatus={change} />
                  ))}
                  {c.items.length === 0 && (
                    <p className="text-center text-xs text-muted-foreground">{t("Nothing to do in these dates.")}</p>
                  )}
                </div>
              </section>
            );
          })}
        </div>
      )}
      <CancelDialog {...cancelDialog} />
      <CardDetails item={opened} people={assignable} onClose={() => setOpen(null)} />
    </>
  );
}
