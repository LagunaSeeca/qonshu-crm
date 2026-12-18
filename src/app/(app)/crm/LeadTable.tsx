"use client";
import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Briefcase, Phone, Trash2 } from "lucide-react";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { LeadPeople } from "./LeadPeople";
import { SortableHead, useTableSort } from "@/components/ui/sortable-head";
import { useT } from "@/lib/i18n/client";
import { monthName, type Locale } from "@/lib/i18n/core";
import { stageName } from "@/lib/i18n/server-text";

export type LeadRow = {
  id: string;
  /** The lead's name: its building name. */
  title: string;
  contactName: string | null;
  phone: string | null;
  stageName: string;
  /** Position in the pipeline, so sorting by stage follows the sales steps and not the alphabet. */
  stageOrder?: number;
  priority: string;
  ownerName: string;
  /** Everyone else on the lead. The owner is never in it. */
  assignees?: { id: string; name: string }[];
  /** Admin or owner: may delete this lead. */
  canDelete?: boolean;
  /**
   * Newest note, truncated by the server. ABSENT (not empty) for a colleague's lead — their notes
   * are deliberately unreachable — and for a lead with no note; both render "—".
   */
  lastNote?: string;
  lastActivityAt: string | null;
  nextDate: string | null;
};

function fmtDate(iso: string | null, locale: Locale): string {
  if (!iso) return "—";
  const d = new Date(iso);
  const now = new Date();
  if (locale === "az") {
    const year = d.getUTCFullYear() !== now.getUTCFullYear() ? ` ${d.getUTCFullYear()}` : "";
    return `${d.getUTCDate()} ${monthName(d.getUTCMonth(), locale, "short")}${year}`;
  }
  return d.toLocaleDateString("en-US", {
    month: "short", day: "numeric",
    ...(d.getUTCFullYear() !== now.getUTCFullYear() ? { year: "numeric" } : {}),
    timeZone: "UTC",
  });
}

function StageBadge({ name }: { name: string }) {
  const t = useT();
  const label = stageName(t, name);
  // Heuristic: color by common stage-type conventions
  const lower = name.toLowerCase();
  if (lower === "won") {
    return (
      <Badge variant="outline" className="text-green-700 border-green-300 bg-green-50 dark:text-green-400 dark:border-green-700 dark:bg-green-950 font-medium">
        {label}
      </Badge>
    );
  }
  if (lower === "lost") {
    return (
      <Badge variant="outline" className="text-red-700 border-red-300 bg-red-50 dark:text-red-400 dark:border-red-700 dark:bg-red-950 font-medium">
        {label}
      </Badge>
    );
  }
  return (
    <Badge variant="outline" className="text-sky-700 border-sky-300 bg-sky-50 dark:text-sky-400 dark:border-sky-700 dark:bg-sky-950 font-medium">
      {label}
    </Badge>
  );
}

function PriorityBadge({ priority }: { priority: string }) {
  const t = useT();
  switch (priority) {
    case "HIGH":
      return (
        <Badge variant="outline" className="text-amber-700 border-amber-300 bg-amber-50 dark:text-amber-400 dark:border-amber-700 dark:bg-amber-950 font-medium">
          {t.dyn("HIGH")}
        </Badge>
      );
    case "LOW":
      return (
        <Badge variant="outline" className="text-slate-600 border-slate-300 bg-slate-50 dark:text-slate-400 dark:border-slate-600 dark:bg-slate-900 font-medium">
          {t.dyn("LOW")}
        </Badge>
      );
    default:
      return (
        <Badge variant="outline" className="text-sky-700 border-sky-300 bg-sky-50 dark:text-sky-400 dark:border-sky-700 dark:bg-sky-950 font-medium">
          {t.dyn("MEDIUM")}
        </Badge>
      );
  }
}

const PRIORITY_ORDER: Record<string, number> = { LOW: 0, MEDIUM: 1, HIGH: 2 };

export function LeadTable({ rows: allRows }: { rows: LeadRow[] }) {
  const t = useT();
  // The page hands over every lead in scope (no paging), so this sorts the whole list. The stage row
  // carries only its name, so stages sort by the label the user reads.
  const { rows, sort } = useTableSort(allRows, {
    title: (r) => r.title,
    contact: (r) => r.contactName,
    stage: (r) => r.stageOrder ?? null,
    owner: (r) => r.ownerName,
    priority: (r) => PRIORITY_ORDER[r.priority] ?? PRIORITY_ORDER.MEDIUM,
    last: (r) => r.lastActivityAt,
    next: (r) => r.nextDate,
    note: (r) => r.lastNote,
  });
  const router = useRouter();
  const [deletingId, setDeletingId] = useState<string | null>(null);
  async function handleDelete(id: string) {
    if (!confirm(t("Delete this lead? Its activities, tasks and files will be removed. This cannot be undone."))) return;
    setDeletingId(id);
    try {
      const res = await fetch("/api/leads/" + id, { method: "DELETE" });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        toast.error(body.message ?? body.error ?? t("Could not delete the lead"));
        return;
      }
      toast.success(t("Lead deleted"));
      router.refresh();
    } finally {
      setDeletingId(null);
    }
  }
  if (allRows.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center py-16 text-center rounded-lg border border-dashed border-border">
        <Briefcase className="size-8 mb-2 opacity-40 text-muted-foreground" />
        <p className="text-muted-foreground text-sm">{t("No leads yet")}</p>
        <p className="text-xs text-muted-foreground mt-1">{t("Create your first lead to get started")}</p>
      </div>
    );
  }

  return (
    <div className="rounded-lg border border-border overflow-x-auto">
      <Table>
        <TableHeader>
          <TableRow className="bg-muted/40 hover:bg-muted/40">
            <SortableHead sortKey="title" sort={sort}>{t("Building name")}</SortableHead>
            <SortableHead sortKey="contact" sort={sort}>{t("Contact")}</SortableHead>
            <SortableHead sortKey="stage" sort={sort}>{t("Stage")}</SortableHead>
            <SortableHead sortKey="owner" sort={sort}>{t("Owner")}</SortableHead>
            <SortableHead sortKey="priority" sort={sort}>{t("Priority")}</SortableHead>
            <SortableHead sortKey="last" sort={sort}>{t("Last activity")}</SortableHead>
            <SortableHead sortKey="next" sort={sort}>{t("Next")}</SortableHead>
            <SortableHead sortKey="note" sort={sort}>{t("Last note")}</SortableHead>
            <TableHead className="w-12"><span className="sr-only">{t("Actions")}</span></TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((r) => (
            <TableRow key={r.id} className="hover:bg-muted/40 transition-colors duration-150 cursor-pointer">
              <TableCell className="font-medium">
                <Link
                  href={`/crm/${r.id}`}
                  className="text-sky-700 dark:text-sky-400 hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 rounded"
                >
                  {r.title}
                </Link>
              </TableCell>
              <TableCell className="text-muted-foreground">
                <div className={r.contactName ? "text-foreground" : "text-muted-foreground"}>{r.contactName ?? t("No contact yet")}</div>
                {r.phone && (
                  <div className="flex items-center gap-1 text-xs text-muted-foreground tabular-nums">
                    <Phone className="size-3 shrink-0" />
                    {r.phone}
                  </div>
                )}
              </TableCell>
              <TableCell>
                <StageBadge name={r.stageName} />
              </TableCell>
              <TableCell className="text-muted-foreground"><LeadPeople ownerName={r.ownerName} assignees={r.assignees} /></TableCell>
              <TableCell>
                <PriorityBadge priority={r.priority} />
              </TableCell>
              <TableCell className="text-muted-foreground whitespace-nowrap tabular-nums">{fmtDate(r.lastActivityAt, t.locale)}</TableCell>
              <TableCell className="whitespace-nowrap tabular-nums">
                {r.nextDate ? <span className="text-foreground">{fmtDate(r.nextDate, t.locale)}</span> : <span className="text-muted-foreground">—</span>}
              </TableCell>
              {/* `lastNote === undefined` is "not visible to you / none", never an empty note. The
                  cell is width-capped and wraps to two lines so the table scrolls sideways on a
                  phone instead of growing a row per note. */}
              <TableCell className="max-w-[16rem] min-w-40 whitespace-normal text-muted-foreground">
                {r.lastNote === undefined ? (
                  "—"
                ) : (
                  <span className="line-clamp-2 break-words" title={r.lastNote}>{r.lastNote}</span>
                )}
              </TableCell>
              <TableCell>
                {r.canDelete && (
                  <Button
                    size="icon-sm" variant="ghost" className="text-destructive hover:text-destructive"
                    aria-label={t("Delete lead")} title={t("Delete lead")}
                    onClick={() => handleDelete(r.id)} disabled={deletingId === r.id}
                  >
                    <Trash2 className="size-4" />
                  </Button>
                )}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}
