"use client";
import Link from "next/link";
import { useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { CalendarClock } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { bakuToday, fmtBaku, isOverdue } from "@/lib/baku-time";
import { useT } from "@/lib/i18n/client";
import type { Translator } from "@/lib/i18n/core";
import type { PlannedItem } from "@/lib/tenant/work";
import { RangeEmpty } from "./RangeFilter";
import { DEFAULT_RANGE, countLabel, type Range } from "./range";

// THE PLANNER'S OWN CARD: what is booked, when, and against whom — and the one place a booking
// can be closed off.
//
// "NOW" IS PASSED IN, NOT READ HERE. Everything on this card is now-relative (Today / Tomorrow /
// Earlier, overdue or not), and a `new Date()` inside a component that renders on the server AND
// hydrates in the browser is evaluated twice, milliseconds apart and in two zones — which is how
// you get a row that flips group or loses its Overdue badge a tick after the page appears. The
// page resolves one instant per render and hands it down, so the server and client markup agree.
//
// A CLIENT COMPONENT, for the done checkbox alone. Everything else here is static markup; the
// clock still comes from the server via `nowIso`, and `planButton` is rendered as given.

/** A planned row plus whose it is. The name is joined in by the page from the open-work read. */
export type PlannedRow = PlannedItem & { assigneeName?: string };

const DAY_MS = 86400000;

// Amber, borrowed verbatim from the Tasks card below so the planner introduces no new colour.
const AMBER_BADGE =
  "text-amber-700 border-amber-300 bg-amber-50 dark:text-amber-400 dark:border-amber-700 dark:bg-amber-950 font-medium text-xs";
const AMBER_TEXT = "text-amber-700 dark:text-amber-400";

/** One key per row, since an id is only unique within its own table. */
function rowKey(item: PlannedRow): string {
  return `${item.parentType}-${item.id}`;
}

/**
 * WHERE "done" GOES, which is not one endpoint. The three modes of the Plan dialog write to three
 * different tables: a LEAD/ACCOUNT plan is a `Task`/`AccountTask` row and is closed through that
 * parent's existing task route, while a free-standing plan ("No building", parentType "NONE") is a
 * `PlanEntry` and has its own route. A free-standing entry has NO other surface in the app, so
 * before this control existed it could never be completed and sat in the overdue group forever,
 * permanently inflating the dashboard's overdue count.
 */
function doneEndpoint(item: PlannedItem): string | null {
  if (item.parentType === "NONE") return `/api/work/plan/${item.id}`;
  // parentId is null exactly when parentType is "NONE" (work.ts); the guard is for the types'
  // benefit, and a row without one simply gets no checkbox rather than a request to `/leads/null`.
  if (!item.parentId) return null;
  return item.parentType === "LEAD"
    ? `/api/leads/${item.parentId}/tasks/${item.id}`
    : `/api/accounts/${item.parentId}/tasks/${item.id}`;
}

function ago(value: Date, now: Date, t: Translator): string {
  const mins = Math.floor((now.getTime() - value.getTime()) / 60000);
  if (mins < 60) return t("{count} min ago", { count: Math.max(mins, 1) });
  const hours = Math.floor(mins / 60);
  if (hours < 24) return t("{count} h ago", { count: hours });
  const days = Math.floor(hours / 24);
  return t.n(days, "{count} day ago", "{count} days ago");
}

function timeRange(item: PlannedItem): string {
  if (!item.startAt) return item.dueDate ? fmtBaku(item.dueDate, "time") : "—";
  const start = fmtBaku(item.startAt, "time");
  return item.dueDate ? `${start}–${fmtBaku(item.dueDate, "time")}` : start;
}

function TargetChip({ item }: { item: PlannedItem }) {
  const t = useT();
  // parentId is null exactly when parentType is "NONE" (work.ts), and there is nothing to link to:
  // a free-standing entry is the planner's own time.
  if (item.parentType === "NONE" || !item.parentId) {
    return <span className="text-xs text-muted-foreground">{t("No building")}</span>;
  }
  const href = item.parentType === "LEAD" ? `/crm/${item.parentId}` : `/accounts/${item.parentId}`;
  return (
    <Link
      href={href}
      className="text-xs font-medium text-sky-700 dark:text-sky-400 hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 rounded"
    >
      {item.parentTitle}
    </Link>
  );
}

function Row({
  item,
  now,
  overdue,
  done,
  busy,
  onDone,
}: {
  item: PlannedRow;
  now: Date;
  overdue: boolean;
  /** Optimistically marked done: struck through and locked until the refresh removes the row. */
  done: boolean;
  busy: boolean;
  onDone(item: PlannedRow): void;
}) {
  const t = useT();
  const end = item.dueDate ?? item.startAt;
  const endpoint = doneEndpoint(item);
  return (
    <li
      className={
        overdue && !done
          ? "border-l-2 border-amber-400 dark:border-amber-600 pl-3 py-1.5"
          : "border-l-2 border-transparent pl-3 py-1.5"
      }
    >
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
        {endpoint && (
          <input
            type="checkbox"
            className="size-4"
            // The full title, because a dense list of checkboxes is otherwise unreadable to a
            // screen reader — and because "done" is irreversible from this card.
            aria-label={t("Mark done: {title}", { title: t.dyn(item.title) })}
            checked={done}
            disabled={busy || done}
            onChange={(e) => {
              if (e.target.checked) onDone(item);
            }}
          />
        )}
        <span className="font-mono text-xs tabular-nums text-muted-foreground">{timeRange(item)}</span>
        <span
          className={done ? "font-medium text-muted-foreground line-through" : "font-medium text-foreground"}
        >
          {/* dyn: the title the Plan dialog pre-fills is ours, not something a person typed. */}
          {t.dyn(item.title)}
        </span>
        <TargetChip item={item} />
        {item.assigneeName && (
          <span className="text-xs text-muted-foreground">
            <span className="sr-only">{t("Assignee")}: </span>
            {item.assigneeName}
          </span>
        )}
        {overdue && !done && (
          <>
            {/* The WORD "Overdue" is always present: the amber border and amber text are a second
                signal, never the only one. */}
            <Badge variant="outline" className={AMBER_BADGE}>
              {t("Overdue")}
            </Badge>
            {end && (
              <span className={`text-xs ${AMBER_TEXT}`}>
                {fmtBaku(end, "date", t.locale)} · {ago(end instanceof Date ? end : new Date(end), now, t)}
              </span>
            )}
          </>
        )}
      </div>
    </li>
  );
}

function Group({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="space-y-1">
      <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{label}</h3>
      <ul className="space-y-0.5">{children}</ul>
    </div>
  );
}

export function PlannedCard({
  items,
  nowIso,
  planButton,
  range = DEFAULT_RANGE,
  total = items.length,
}: {
  /** Already narrowed to `range` by the page (overdue rows are never narrowed out). */
  items: PlannedRow[];
  nowIso: string;
  planButton: ReactNode;
  range?: Range;
  /** How many planned rows exist before the range filter, to tell "none this week" from "none". */
  total?: number;
}) {
  const t = useT();
  const router = useRouter();
  const now = new Date(nowIso);
  const today = bakuToday(now);
  const tomorrow = bakuToday(new Date(now.getTime() + DAY_MS));

  // Optimistic: the row is struck through the moment the box is ticked, and `router.refresh()`
  // takes it off the card for good. On a failure the tick is taken back, so what is on screen
  // never claims more than the server stored.
  const [doneKeys, setDoneKeys] = useState<readonly string[]>([]);
  const [busyKeys, setBusyKeys] = useState<readonly string[]>([]);

  async function markDone(item: PlannedRow) {
    const endpoint = doneEndpoint(item);
    if (!endpoint) return;
    const key = rowKey(item);
    setDoneKeys((k) => [...k, key]);
    setBusyKeys((k) => [...k, key]);
    try {
      const res = await fetch(endpoint, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ done: true }),
      });
      if (!res.ok) {
        setDoneKeys((k) => k.filter((x) => x !== key));
        toast.error(t("Couldn't mark that done. Please try again."));
        return;
      }
      toast.success(t("Marked done."));
      router.refresh();
    } catch {
      setDoneKeys((k) => k.filter((x) => x !== key));
      toast.error(t("Couldn't mark that done. Please try again."));
    } finally {
      setBusyKeys((k) => k.filter((x) => x !== key));
    }
  }

  const overdue: PlannedRow[] = [];
  // One bucket per Baku calendar day, insertion-ordered: the rows arrive sorted by startAt, so a
  // Map keeps the days in order too and nothing has to be re-sorted.
  const byDay = new Map<string, PlannedRow[]>();
  for (const item of items) {
    // `dueDate` is the END of the box and the only column overdue is computed from (work-plan.ts).
    if (isOverdue(item.dueDate ?? item.startAt, now)) {
      overdue.push(item);
      continue;
    }
    const key = item.startAt ? bakuToday(new Date(item.startAt)) : "";
    const bucket = byDay.get(key);
    if (bucket) bucket.push(item);
    else byDay.set(key, [item]);
  }

  const dayLabel = (key: string) =>
    key === today ? t("Today") : key === tomorrow ? t("Tomorrow") : fmtBaku(`${key}T00:00:00Z`, "date", t.locale);

  const row = (item: PlannedRow, isOverdueRow: boolean) => {
    const key = rowKey(item);
    return (
      <Row
        key={key}
        item={item}
        now={now}
        overdue={isOverdueRow}
        done={doneKeys.includes(key)}
        busy={busyKeys.includes(key)}
        onDone={markDone}
      />
    );
  };

  return (
    <Card>
      <CardHeader className="border-b border-border pb-4">
        <div className="flex items-center gap-2">
          <CalendarClock className="size-4 text-muted-foreground" />
          <CardTitle className="text-base font-semibold">{t("Planned")}</CardTitle>
          <Badge variant="outline" className="font-normal text-xs tabular-nums">
            {countLabel(items.length, total, range, t)}
          </Badge>
        </div>
      </CardHeader>
      <CardContent className="pt-4">
        {items.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-8 text-center text-muted-foreground">
            <CalendarClock className="size-8 mb-2 opacity-40" />
            <div className="mb-3">
              <RangeEmpty
                range={range}
                total={total}
                section="planned"
                nothingAtAll={t("Nothing planned. Use Plan to add time for a lead, a building, or your own work.")}
              />
            </div>
            {total === 0 && planButton}
          </div>
        ) : (
          <div className="space-y-4">
            {/* Expanded, at the top, and counted: a missed meeting is the thing you most need to
                see on opening this page. */}
            {overdue.length > 0 && (
              <Group label={t("Earlier ({count})", { count: t.num(overdue.length) })}>
                {overdue.map((item) => row(item, true))}
              </Group>
            )}
            {[...byDay.entries()].map(([key, rows]) => (
              <Group key={key || "undated"} label={key ? dayLabel(key) : t("No date")}>
                {rows.map((item) => row(item, false))}
              </Group>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
