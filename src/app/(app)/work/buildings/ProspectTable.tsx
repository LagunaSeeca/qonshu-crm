"use client";

// THE REGISTER, as a table from `sm` up and a card list below it. A horizontally scrolling table
// on a phone hides exactly the columns somebody walking a district needs (phone, last outreach),
// so below 640px every row becomes a card instead. Both are rendered and CSS picks one, so there is
// no JS breakpoint to disagree between server and client.

import Link from "next/link";
import { ArrowDown, ArrowUp } from "lucide-react";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { SortableHead, useTableSort } from "@/components/ui/sortable-head";
import { fmtBaku } from "@/lib/baku-time";
import { useT } from "@/lib/i18n/client";
import type { Translator } from "@/lib/i18n/core";
import { cn } from "@/lib/utils";
import { phoneHref } from "./contact";
import { WarningChips } from "./Warnings";
import { Button } from "@/components/ui/button";
import { channelLabel, dueBucket, hasStrongWarning, isRowOverdue, outcomeLabel, type ProspectRow } from "./types";

const DAY_MS = 86_400_000;

/** "Today" / "Yesterday" / "N days ago", measured against the render's `nowIso`, never the clock. */
function relative(iso: string, nowIso: string, t: Translator): string {
  const days = Math.floor((new Date(nowIso).getTime() - new Date(iso).getTime()) / DAY_MS);
  if (days <= 0) return t("Today");
  if (days === 1) return t("Yesterday");
  return t("{count} days ago", { count: t.num(days) });
}

function LastOutreach({ row, nowIso }: { row: ProspectRow; nowIso: string }) {
  const t = useT();
  if (!row.lastAttempt) return <span className="text-muted-foreground">{t("No outreach yet")}</span>;
  const a = row.lastAttempt;
  return (
    <span className="block">
      <span className="block">
        {fmtBaku(a.occurredAt, "date", t.locale)} <span className="text-muted-foreground">· {relative(a.occurredAt, nowIso, t)}</span>
      </span>
      <span className="block text-xs text-muted-foreground">
        {channelLabel(a.channel, t)} · {outcomeLabel(a.outcome, t)}
      </span>
    </span>
  );
}

function PhoneLink({ phone }: { phone?: string | null }) {
  if (!phone) return <span className="text-muted-foreground">—</span>;
  return (
    <a href={phoneHref(phone)} className="text-sky-700 hover:underline dark:text-sky-400">
      {phone}
    </a>
  );
}

function ContactCell({ row }: { row: ProspectRow }) {
  if (!row.contactName && !row.email) return <span className="text-muted-foreground">—</span>;
  return (
    <span className="block">
      {row.contactName && <span className="block">{row.contactName}</span>}
      {row.email && (
        <a href={`mailto:${row.email}`} className="block text-xs text-sky-700 hover:underline dark:text-sky-400">
          {row.email}
        </a>
      )}
    </span>
  );
}

function PromotedMark({ row }: { row: ProspectRow }) {
  const t = useT();
  if (!row.promotedLeadId) return null;
  return (
    <span className="text-xs text-muted-foreground">
      {t("Promoted")} →{" "}
      <Link href={`/crm/${row.promotedLeadId}`} className="underline underline-offset-2 hover:text-foreground">
        {t("Open lead")}
      </Link>
    </span>
  );
}

function NameButton({ row, onOpen }: { row: ProspectRow; onOpen(id: string): void }) {
  return (
    <button
      type="button"
      onClick={() => onOpen(row.id)}
      className="rounded text-left font-medium text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
    >
      {row.buildingName}
    </button>
  );
}

function DueCell({ row, nowIso }: { row: ProspectRow; nowIso: string }) {
  const t = useT();
  if (!row.dueDate) return <span className="text-muted-foreground">—</span>;
  const overdue = isRowOverdue(row, nowIso);
  const today = dueBucket(row, nowIso) === "today";
  return (
    <span className={cn("block", overdue && "font-medium text-amber-700 dark:text-amber-400")}>
      {fmtBaku(row.dueDate, "date", t.locale)}
      {overdue && <span className="block text-xs">{t("Overdue")}</span>}
      {today && <span className="block text-xs text-muted-foreground">{t("Today")}</span>}
    </span>
  );
}

function QualifyButton({ row, onPromote }: { row: ProspectRow; onPromote?: (id: string) => void }) {
  const t = useT();
  if (row.promotedLeadId || !onPromote) return null;
  return (
    <Button type="button" variant="outline" size="sm" onClick={() => onPromote(row.id)}>
      {t("Move to Contacted")}
    </Button>
  );
}

// Amber left border for the two kinds that mean the building is already somebody's.
const strongBorder = (row: ProspectRow) =>
  hasStrongWarning(row.warnings) ? "border-l-2 border-l-amber-500" : "";

type SortKey = "name" | "owner" | "address" | "contact" | "phone" | "outreach" | "due" | "flags";

export function ProspectTable({
  rows,
  nowIso,
  onOpen,
  onPromote,
  showOwner = false,
}: {
  rows: ProspectRow[];
  nowIso: string;
  onOpen(id: string): void;
  onPromote?(id: string): void;
  /** Admins: whose row each one is. */
  showOwner?: boolean;
}) {
  const t = useT();
  // One sort for the table and the card list: both render `sorted`. The table is the full register
  // handed in by the page (no paging), so this sorts everything.
  const { rows: sorted, sort } = useTableSort<ProspectRow, SortKey>(rows, {
    name: (r) => r.buildingName,
    owner: (r) => r.ownerName,
    address: (r) => r.address,
    contact: (r) => r.contactName ?? r.email,
    phone: (r) => r.phone,
    outreach: (r) => r.lastAttempt?.occurredAt,
    due: (r) => r.dueDate,
    flags: (r) => r.warnings.length,
  });
  const sortOptions: { key: SortKey; label: string }[] = [
    { key: "name", label: t("Building") },
    ...(showOwner ? [{ key: "owner" as const, label: t("Owner") }] : []),
    { key: "address", label: t("Address") },
    { key: "contact", label: t("Contact") },
    { key: "outreach", label: t("Last outreach") },
    { key: "due", label: t("Due") },
    { key: "flags", label: t("Flags") },
  ];
  return (
    <>
      <div className="hidden overflow-hidden rounded-lg border border-border sm:block">
        <Table>
          <TableHeader>
            <TableRow className="bg-muted/40 hover:bg-muted/40">
              <SortableHead sortKey="name" sort={sort}>{t("Building")}</SortableHead>
              {showOwner && <SortableHead sortKey="owner" sort={sort}>{t("Owner")}</SortableHead>}
              <SortableHead sortKey="address" sort={sort}>{t("Address")}</SortableHead>
              <SortableHead sortKey="contact" sort={sort}>{t("Contact")}</SortableHead>
              <SortableHead sortKey="phone" sort={sort}>{t("Phone")}</SortableHead>
              <SortableHead sortKey="outreach" sort={sort}>{t("Last outreach")}</SortableHead>
              <SortableHead sortKey="due" sort={sort}>{t("Due")}</SortableHead>
              <SortableHead sortKey="flags" sort={sort}>{t("Flags")}</SortableHead>
              <TableHead className="w-0">
                <span className="sr-only">{t("Actions")}</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {sorted.map((row) => (
              <TableRow
                key={row.id}
                className={cn("align-top transition-colors duration-150", strongBorder(row), row.promotedLeadId && "opacity-60")}
              >
                <TableCell className="whitespace-normal">
                  <NameButton row={row} onOpen={onOpen} />
                  <div>
                    <PromotedMark row={row} />
                  </div>
                </TableCell>
                {showOwner && <TableCell className="whitespace-normal">{row.ownerName ?? "—"}</TableCell>}
                <TableCell className="max-w-[14rem] whitespace-normal text-muted-foreground">
                  {row.address || "—"}
                </TableCell>
                <TableCell className="whitespace-normal">
                  <ContactCell row={row} />
                </TableCell>
                <TableCell>
                  <PhoneLink phone={row.phone} />
                </TableCell>
                <TableCell className="whitespace-normal">
                  <LastOutreach row={row} nowIso={nowIso} />
                </TableCell>
                <TableCell className="whitespace-normal">
                  <DueCell row={row} nowIso={nowIso} />
                </TableCell>
                <TableCell className="whitespace-normal">
                  <WarningChips warnings={row.warnings} />
                </TableCell>
                <TableCell>
                  <QualifyButton row={row} onPromote={onPromote} />
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>

      {/* The header row is hidden below sm, so the cards get their own sort buttons (same state). */}
      <div className="flex flex-wrap items-center gap-1.5 pb-2 text-xs sm:hidden">
        <span className="text-muted-foreground">{t("Sort by")}</span>
        {sortOptions.map((o) => {
          const active = sort.key === o.key;
          return (
            <button
              key={o.key}
              type="button"
              aria-pressed={active}
              onClick={() => sort.toggle(o.key)}
              className={cn(
                "inline-flex items-center gap-1 rounded-full border px-2.5 py-1 focus:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                active ? "border-primary bg-primary text-primary-foreground" : "border-border text-muted-foreground",
              )}
            >
              {o.label}
              {active && (sort.dir === "asc" ? <ArrowUp className="size-3" aria-hidden /> : <ArrowDown className="size-3" aria-hidden />)}
            </button>
          );
        })}
      </div>
      <ul className="space-y-2 sm:hidden" aria-label={t("Buildings")}>
        {sorted.map((row) => (
          <li
            key={row.id}
            className={cn(
              "space-y-1.5 rounded-lg border border-border p-3 text-sm",
              strongBorder(row),
              row.promotedLeadId && "opacity-60",
            )}
          >
            <NameButton row={row} onOpen={onOpen} />
            <PromotedMark row={row} />
            {showOwner && row.ownerName && <p className="text-xs text-muted-foreground">{row.ownerName}</p>}
            {row.address && <p className="text-muted-foreground">{row.address}</p>}
            {(row.contactName || row.phone || row.email) && (
              <p className="flex flex-wrap items-center gap-x-3 gap-y-0.5">
                {row.contactName && <span>{row.contactName}</span>}
                {row.phone && <PhoneLink phone={row.phone} />}
                {row.email && (
                  <a href={`mailto:${row.email}`} className="text-sky-700 hover:underline dark:text-sky-400">
                    {row.email}
                  </a>
                )}
              </p>
            )}
            <div className="text-xs">
              <LastOutreach row={row} nowIso={nowIso} />
            </div>
            {row.dueDate && (
              <div className="text-xs">
                {t("Due")}: <DueCell row={row} nowIso={nowIso} />
              </div>
            )}
            <WarningChips warnings={row.warnings} />
            <QualifyButton row={row} onPromote={onPromote} />
          </li>
        ))}
      </ul>
    </>
  );
}
