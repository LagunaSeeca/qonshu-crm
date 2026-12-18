"use client";
import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHeader, TableRow } from "@/components/ui/table";
import { SortableHead, useTableSort } from "@/components/ui/sortable-head";
import { useT } from "@/lib/i18n/client";
import { formatMoney } from "@/lib/money";

/** Plain, serialisable row: money stays a number (sorted as one), null is "no figure". */
export type SettlementTableRow = {
  accountId: string;
  accountName: string;
  /** null: the partner API could not be reached, shown as an em dash. */
  collected: number | null;
  transferred: number;
  /** null: unknown. Ignored when `notApplicable`. */
  owed: number | null;
  historical: boolean;
  /** A historical building that now collects its own money: Owed does not apply. */
  notApplicable: boolean;
};

export function SettlementsTable({ rows, linkNames }: { rows: SettlementTableRow[]; linkNames: boolean }) {
  const t = useT();
  const { rows: sorted, sort } = useTableSort(rows, {
    name: (r) => r.accountName,
    collected: (r) => r.collected,
    transferred: (r) => r.transferred,
    owed: (r) => (r.notApplicable ? null : r.owed),
  });
  const money = (n: number | null) => (n === null ? "—" : formatMoney(n, { locale: t.locale }));
  return (
    <div className="rounded-lg border border-border overflow-x-auto">
      <Table>
        <TableHeader>
          <TableRow className="bg-muted/40 hover:bg-muted/40">
            <SortableHead sortKey="name" sort={sort}>{t("Building")}</SortableHead>
            <SortableHead sortKey="collected" sort={sort} align="right">{t("Collected")}</SortableHead>
            <SortableHead sortKey="transferred" sort={sort} align="right">{t("Transferred")}</SortableHead>
            <SortableHead sortKey="owed" sort={sort} align="right">{t("Owed")}</SortableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {sorted.map((r) => (
            <TableRow key={r.accountId} className="hover:bg-muted/40 transition-colors duration-150">
              <TableCell className="font-medium">
                {/* Partners can't open account detail (/accounts/[id] bounces them back) — plain
                    text instead of a dead link that would blank on click. */}
                {linkNames ? (
                  <Link
                    href={`/accounts/${r.accountId}`}
                    className="text-sky-700 dark:text-sky-400 hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 rounded"
                  >
                    {r.accountName}
                  </Link>
                ) : (
                  r.accountName
                )}
                {r.historical && (
                  <Badge
                    variant="secondary"
                    className="ml-2 align-middle"
                    title={t("Qonshu no longer collects for this building, but transfers were recorded in this period")}
                  >
                    {t("No longer collecting")}
                  </Badge>
                )}
              </TableCell>
              <TableCell className="text-right tabular-nums">{money(r.collected)}</TableCell>
              <TableCell className="text-right tabular-nums">{formatMoney(r.transferred, { locale: t.locale })}</TableCell>
              <TableCell className="text-right tabular-nums font-medium">
                {r.notApplicable ? (
                  <span className="text-muted-foreground font-normal" title={t("Not applicable: Qonshu no longer collects for this building")}>
                    {t("n/a")}
                  </span>
                ) : (
                  money(r.owed)
                )}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}
