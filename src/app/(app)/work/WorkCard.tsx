"use client";
import Link from "next/link";
import { AlertTriangle, Building2, CalendarClock, CheckSquare, Lock, Mail, MapPin, Phone, Users, type LucideIcon } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { useT } from "@/lib/i18n/client";
import { cn } from "@/lib/utils";
import { WORK_STATUSES, type WorkBoardItem, type WorkStatus } from "@/lib/work-board-types";
import { STATUS_LABELS, canChangeStatus, typeLabel, whenLabel } from "./board";

// TYPE IS SHOWN THREE WAYS (icon, word, colour) so it never rests on colour alone.
const TYPE_STYLE: Record<string, { icon: LucideIcon; cls: string }> = {
  TASK: { icon: CheckSquare, cls: "text-sky-700 border-sky-300 bg-sky-50 dark:text-sky-400 dark:border-sky-700 dark:bg-sky-950" },
  CALL: { icon: Phone, cls: "text-sky-700 border-sky-300 bg-sky-50 dark:text-sky-400 dark:border-sky-700 dark:bg-sky-950" },
  EMAIL: { icon: Mail, cls: "text-sky-700 border-sky-300 bg-sky-50 dark:text-sky-400 dark:border-sky-700 dark:bg-sky-950" },
  MEETING: { icon: Users, cls: "text-violet-700 border-violet-300 bg-violet-50 dark:text-violet-400 dark:border-violet-700 dark:bg-violet-950" },
  PLAN: { icon: MapPin, cls: "text-emerald-700 border-emerald-300 bg-emerald-50 dark:text-emerald-400 dark:border-emerald-700 dark:bg-emerald-950" },
};

const OVERDUE = "text-amber-700 border-amber-300 bg-amber-50 dark:text-amber-400 dark:border-amber-700 dark:bg-amber-950";
const FOCUS = "focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none";
const SHOWN_BUILDINGS = 3;

export function TypeBadge({ item }: { item: Pick<WorkBoardItem, "type" | "kind"> }) {
  const t = useT();
  const style = TYPE_STYLE[item.type === "TASK" ? (item.kind ?? "TASK") : item.type] ?? TYPE_STYLE.TASK;
  const Icon = style.icon;
  return (
    <Badge variant="outline" className={cn("gap-1 text-[11px] font-medium", style.cls)}>
      <Icon className="size-3" aria-hidden />
      {t(typeLabel(item))}
    </Badge>
  );
}

export function parentHref(p: NonNullable<WorkBoardItem["parent"]>) {
  return p.type === "LEAD" ? `/crm/${p.id}` : `/accounts/${p.id}`;
}

/** Where a building on a plan goes: its lead once promoted, otherwise the register, searched by name. */
export function buildingHref(b: WorkBoardItem["buildings"][number]) {
  return b.leadId ? `/crm/${b.leadId}` : `/work?view=buildings&status=all&q=${encodeURIComponent(b.name)}`;
}

export function StatusSelect({
  item,
  saving = false,
  onChange,
}: {
  item: WorkBoardItem;
  saving?: boolean;
  onChange(status: WorkStatus): void;
}) {
  const t = useT();
  return (
    <select
      aria-label={t("Change status: {title}", { title: t.dyn(item.title) })}
      disabled={saving}
      value={item.status}
      onChange={(e) => onChange(e.target.value as WorkStatus)}
      onClick={(e) => e.stopPropagation()}
      className={cn(
        "h-7 max-w-full rounded-md border border-input bg-background px-1.5 text-xs font-medium text-foreground disabled:opacity-60",
        FOCUS,
      )}
    >
      {WORK_STATUSES.map((s) => (
        <option key={s} value={s}>
          {t(STATUS_LABELS[s])}
        </option>
      ))}
    </select>
  );
}

export function WorkCard({
  item,
  showPerson = false,
  saving = false,
  onOpen,
  onStatus,
}: {
  item: WorkBoardItem;
  /** Columns already say whose work it is; the status columns do not. */
  showPerson?: boolean;
  /** A status change for this card is on its way. */
  saving?: boolean;
  onOpen(item: WorkBoardItem): void;
  onStatus(item: WorkBoardItem, status: WorkStatus): void;
}) {
  const t = useT();
  const editable = canChangeStatus(item);
  const extra = item.buildings.length - SHOWN_BUILDINGS;
  return (
    <Card
      data-testid="work-card"
      className={cn("mb-2 gap-0 border border-border py-0 shadow-sm transition-shadow duration-150 hover:shadow", !item.canEdit && "bg-muted/30")}
    >
      <CardContent className="space-y-2 p-3">
        <div className="flex flex-wrap items-center gap-1.5">
          <TypeBadge item={item} />
          {item.overdue && (
            <Badge variant="outline" className={cn("gap-1 text-[11px] font-medium", OVERDUE)}>
              <AlertTriangle className="size-3" aria-hidden />
              {t("Overdue")}
            </Badge>
          )}
          {item.source === "LOGGED_MEETING" && (
            <span className="inline-flex items-center gap-1 text-[11px] text-muted-foreground" title={t("Logged meeting, read only")}>
              <Lock className="size-3" aria-hidden />
              {t("Logged")}
            </span>
          )}
        </div>

        <button
          type="button"
          onClick={() => onOpen(item)}
          className={cn("block w-full rounded text-left text-sm font-medium leading-snug text-foreground hover:underline", item.status === "CANCELLED" && "text-muted-foreground line-through", FOCUS)}
        >
          {t.dyn(item.title)}
        </button>

        <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <CalendarClock className="size-3 shrink-0" aria-hidden />
          <span className={cn(item.overdue && "text-amber-700 dark:text-amber-400")}>
            {whenLabel(item, t)}
          </span>
        </p>

        {item.type === "PLAN" && item.areaName && (
          <p className="flex items-center gap-1.5 text-xs text-foreground/80">
            <MapPin className="size-3 shrink-0 text-muted-foreground" aria-hidden />
            <span className="truncate">{item.areaName}</span>
          </p>
        )}

        {item.source === "LOGGED_MEETING" && item.notes && (
          <p className="line-clamp-2 break-words text-xs text-muted-foreground" title={item.notes}>
            <span className="font-medium">{t("Outcome")}:</span> {item.notes}
          </p>
        )}

        {item.status === "CANCELLED" && item.cancelReason && (
          <p className="line-clamp-3 break-words rounded-md bg-muted px-2 py-1 text-xs text-foreground/80" title={item.cancelReason}>
            <span className="font-medium">{t("Reason")}:</span> {item.cancelReason}
          </p>
        )}

        {item.parent && (
          <p className="flex items-center gap-1.5 text-xs">
            <Building2 className="size-3 shrink-0 text-muted-foreground" aria-hidden />
            <Link href={parentHref(item.parent)} className={cn("truncate rounded text-sky-700 hover:underline dark:text-sky-400", FOCUS)}>
              {item.parent.title}
            </Link>
          </p>
        )}

        {item.buildings.length > 0 && (
          <ul aria-label={t("Buildings")} className="flex flex-wrap gap-1">
            {item.buildings.slice(0, SHOWN_BUILDINGS).map((b) => (
              <li key={b.id}>
                <Link
                  href={buildingHref(b)}
                  className={cn("block max-w-40 truncate rounded-full border border-border px-2 py-0.5 text-[11px] text-foreground/80 hover:bg-muted", FOCUS)}
                >
                  {b.name}
                </Link>
              </li>
            ))}
            {extra > 0 && (
              <li className="rounded-full px-1.5 py-0.5 text-[11px] text-muted-foreground">+{t.num(extra)}</li>
            )}
          </ul>
        )}

        <div className="flex items-center justify-between gap-2 border-t border-border/60 pt-2">
          {showPerson ? (
            <span className="min-w-0 truncate text-xs text-muted-foreground">{item.personName || t("Unassigned")}</span>
          ) : (
            <span />
          )}
          {editable ? (
            <StatusSelect item={item} saving={saving} onChange={(s) => onStatus(item, s)} />
          ) : (
            <Badge variant="secondary" className="text-[11px]">{t(STATUS_LABELS[item.status])}</Badge>
          )}
        </div>
      </CardContent>
    </Card>
  );
}
