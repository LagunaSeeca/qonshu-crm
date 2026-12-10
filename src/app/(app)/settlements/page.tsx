import { Suspense } from "react";
import { redirect } from "next/navigation";
import Link from "next/link";
import { Landmark, ArrowDownCircle, ArrowUpCircle } from "lucide-react";
import { getSessionUser } from "@/lib/auth/session";
import { can } from "@/lib/auth/guards";
import { prisma } from "@/db/client";
import { COLLECTING_ACCOUNT_WHERE, listCompanySettlements } from "@/lib/tenant/settlements";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { AddSettlementEntry } from "./AddSettlementEntry";
import { PageHeader } from "@/components/PageHeader";
import { formatMoney } from "@/lib/money";
import type { MessageKey } from "@/lib/i18n/core";
import { getT } from "@/lib/i18n/server";
import { FilterBar } from "@/components/FilterBar";
import { resolvePeriodPreset, isPeriodPreset } from "@/lib/period-presets";
import { accountScopeWhere } from "@/lib/tenant/scope";
import { Badge } from "@/components/ui/badge";

type Sp = Record<string, string | string[] | undefined>;
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

const STATUS_OPTIONS: { value: string; label: MessageKey }[] = [
  { value: "all", label: "All" },
  { value: "owed", label: "Owed" },
  { value: "settled", label: "Settled" },
];

export default async function SettlementsPage({ searchParams }: { searchParams: Promise<Sp> }) {
  const user = await getSessionUser();
  if (!user) redirect("/login");

  // A MEMBER can reach this by bookmark/history/KPI link; bounce instead of letting the guard throw a 500.
  if (!can(user, "view_settlements")) redirect("/dashboard");

  const t = await getT();
  const sp = await searchParams;
  const rawPeriod = first(sp.period);
  const q = first(sp.q)?.trim() || undefined;
  const building = first(sp.building) || undefined;
  const rawStatus = first(sp.status);
  const status = rawStatus === "owed" || rawStatus === "settled" ? rawStatus : undefined;

  // Periods are Baku local time. A bad range (e.g. from after to) must render a message, not crash.
  let period: { from: Date; to: Date } | null = null;
  try {
    period = resolvePeriodPreset({
      preset: isPeriodPreset(rawPeriod) ? rawPeriod : undefined,
      from: first(sp.from),
      to: first(sp.to),
    });
  } catch (e) {
    if (!(e instanceof RangeError)) throw e;
  }

  // Building picker options come from the caller's whole scope, not the filtered rows, so
  // narrowing to one building doesn't remove the others from the dropdown.
  const scopedAccounts = await prisma.account.findMany({
    where: accountScopeWhere(user),
    select: { id: true, name: true },
    orderBy: { name: "asc" },
  });
  const buildingOptions = scopedAccounts.map((a) => ({ value: a.id, label: a.name }));
  // The Add-transfer picker offers exactly the buildings the table lists as collecting - the same
  // predicate, not a lookalike - so a transfer can never be recorded against a building that will
  // not appear below it. (Historical rows are listed too, but are not valid targets: Qonshu no
  // longer holds their money.)
  const transferTargets = await prisma.account.findMany({
    where: { AND: [accountScopeWhere(user), COLLECTING_ACCOUNT_WHERE] },
    select: { id: true, name: true },
    orderBy: { name: "asc" },
  });

  const result = period ? await listCompanySettlements(prisma, user, period, { q, accountId: building, status, collectingOnly: true }) : null;
  const totals = result?.totals;
  const rows = result?.rows ?? [];

  // Collected comes from the partner API per request and can legitimately be UNKNOWN (upstream
  // down, key rejected, no link). The service omits the key in that case rather than sending 0,
  // because a ₼0 Collected reads as "collected nothing" — a false statement about money. Render
  // the absence as "—", never as a number, and never with `?? 0`.
  const money = (n: number | undefined) => (n === undefined ? "—" : formatMoney(n, { locale: t.locale }));

  // A historical SELF row has no Owed (Qonshu owes it nothing). "—" already means "upstream unknown"
  // on this page, and 0 would read as "settled", so it gets this distinct muted marker.
  const notApplicable = (
    <span className="text-muted-foreground font-normal" title={t("Not applicable: Qonshu no longer collects for this building")}>
      {t("n/a")}
    </span>
  );

  return (
    <div className="space-y-6">
      <PageHeader
        title={t("Settlements")}
        subtitle={t("Card money Qonshu collects for buildings, and what has been transferred")}
        action={
          can(user, "write_settlements") && (
            <AddSettlementEntry accounts={transferTargets} />
          )
        }
      />

      <Suspense fallback={null}>
        <FilterBar showPeriod showSearch buildingOptions={buildingOptions} statusOptions={STATUS_OPTIONS.map((o) => ({ value: o.value, label: t(o.label) }))} />
      </Suspense>

      {!totals ? (
        <div role="alert" className="rounded-lg border border-destructive/40 bg-destructive/10 px-4 py-3">
          <p className="text-sm font-medium text-foreground">{t("Invalid date range")}</p>
          <p className="text-xs text-muted-foreground mt-1">
            {t("Check that both dates are valid and that the start is not after the end.")}
          </p>
        </div>
      ) : (<>
      {/* Partial-data disclosure. Without this the totals below are understated by however much
          the unreachable accounts had collected, while still reading as authoritative. Transferred
          is NOT affected — those are our own DB rows and always known — which is also why
          Collected - Transferred != Owed while this banner is showing. */}
      {totals.partial && (
        <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-4 py-3">
          <p className="text-sm font-medium text-foreground">{t("Partial data")}</p>
          <p className="text-xs text-muted-foreground mt-1">
            {t.n(
              totals.degradedAccountIds.length,
              "Collected could not be retrieved for {count} building, shown as “—” below. The Collected and Owed totals cover only the buildings that responded.",
              "Collected could not be retrieved for {count} buildings, shown as “—” below. The Collected and Owed totals cover only the buildings that responded.",
            )}
          </p>
        </div>
      )}

      {/* Totals */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <Card size="sm">
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-xs font-medium text-muted-foreground">{t("Collected")}</CardTitle>
            <ArrowDownCircle className="size-4 text-muted-foreground" />
          </CardHeader>
          <CardContent>
            <div className="text-xl font-bold tabular-nums">{money(totals.collected)}</div>
          </CardContent>
        </Card>
        <Card size="sm">
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-xs font-medium text-muted-foreground">{t("Transferred")}</CardTitle>
            <ArrowUpCircle className="size-4 text-muted-foreground" />
          </CardHeader>
          <CardContent>
            <div className="text-xl font-bold tabular-nums">{formatMoney(totals.transferred, { locale: t.locale })}</div>
          </CardContent>
        </Card>
        <Card size="sm">
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-xs font-medium text-muted-foreground">{t("Owed")}</CardTitle>
            <Landmark className="size-4 text-muted-foreground" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold tabular-nums text-foreground">{money(totals.owed)}</div>
          </CardContent>
        </Card>
      </div>

      {/* Registry by partner */}
      {rows.length === 0 ? (
        <div className="flex flex-col items-center justify-center py-16 text-center rounded-lg border border-dashed border-border">
          <Landmark className="size-8 mb-2 opacity-40 text-muted-foreground" />
          <p className="text-muted-foreground text-sm">
            {q || building || status ? t("No buildings match these filters") : t("No buildings yet")}
          </p>
          <p className="text-xs text-muted-foreground mt-1">
            {q || building || status ? t("Try clearing the search or status filter") : t("Settlement balances will appear once buildings have entries")}
          </p>
        </div>
      ) : (
        <div className="rounded-lg border border-border overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow className="bg-muted/40 hover:bg-muted/40">
                <TableHead className="font-semibold text-foreground">{t("Building")}</TableHead>
                <TableHead className="text-right font-semibold text-foreground">{t("Collected")}</TableHead>
                <TableHead className="text-right font-semibold text-foreground">{t("Transferred")}</TableHead>
                <TableHead className="text-right font-semibold text-foreground">{t("Owed")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((r) => (
                <TableRow key={r.accountId} className="hover:bg-muted/40 transition-colors duration-150">
                  <TableCell className="font-medium">
                    {/* Partners can't open account detail (/accounts/[id] bounces them back) — plain
                        text instead of a dead link that would blank on click. */}
                    {user.role === "PARTNER_VIEWER" ? (
                      r.accountName
                    ) : (
                      <Link
                        href={`/accounts/${r.accountId}`}
                        className="text-sky-700 dark:text-sky-400 hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 rounded"
                      >
                        {r.accountName}
                      </Link>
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
                  <TableCell className="text-right tabular-nums">
                    {formatMoney(r.transferred, { locale: t.locale })}
                  </TableCell>
                  <TableCell className="text-right tabular-nums font-medium">
                    {r.historical && r.collectionMode === "SELF" ? notApplicable : money(r.remaining ?? r.owed)}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
      </>)}
    </div>
  );
}
