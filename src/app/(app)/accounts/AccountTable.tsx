"use client";
import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Building2, Trash2 } from "lucide-react";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import type { ApartmentsSource, BuildingUsage } from "@/lib/tenant/building-usage";
import { penetrationPct } from "@/lib/penetration";
import { SortableHead, useTableSort, type SortState } from "@/components/ui/sortable-head";
import { useT } from "@/lib/i18n/client";
import type { MessageKey, Translator } from "@/lib/i18n/core";

/** `"loading"` while the partner figures are still on their way (the apartment count is our own and known at once). */
export type LoadingUsage = {
  appUsers: "loading"; users: "loading"; apartments: number | null; apartmentsSource: ApartmentsSource | null;
};

export type AccountRow = {
  id: string;
  name: string;
  managerName: string;
  /** Only an admin of the building's team (or the owner) may delete; the server enforces it too. */
  canDelete?: boolean;
  /** Absent for a viewer without `view_usage_analytics`. */
  usage?: BuildingUsage | LoadingUsage;
};

const PENETRATION_HELP: MessageKey =
  "App users divided by users. The two counts are read separately from the partner system, so this can be above 100%.";
const APP_USERS_HELP: MessageKey = "Residents of this building who have the app installed and are logged in.";
const USERS_HELP: MessageKey = "Everyone registered in the partner system for this building. For commercial complexes: employees and office owners.";
const APARTMENTS_HELP: MessageKey = "Apartments the partner system lists for this building (offices for commercial complexes), or the number entered by hand when it lists none.";

// "—" is "no figure". A 0 is only ever a real zero.
const figure = (t: Translator, n: number | null, suffix = "") => (n === null ? "—" : `${t.num(n)}${suffix}`);

type SortKey = "name" | "appUsers" | "users" | "apartments" | "penetration" | "manager";

function UsageHead({ label, help, sortKey, sort }: { label: MessageKey; help: MessageKey; sortKey: SortKey; sort: SortState<SortKey> }) {
  const t = useT();
  return (
    <SortableHead sortKey={sortKey} sort={sort} align="right">
      <span title={t(help)} className="cursor-help underline decoration-dotted underline-offset-4">
        {t(label)}
      </span>
    </SortableHead>
  );
}

// "loading" and "no figure" are both blank, so they sort last in either direction.
const usageNum = (v: number | null | "loading" | undefined) => (typeof v === "number" ? v : null);

function UsageCells({ usage }: { usage: NonNullable<AccountRow["usage"]> }) {
  const t = useT();
  const loading = usage.appUsers === "loading";
  const pending = <Skeleton className="ml-auto h-4 w-10" aria-label={t("Loading")} />;
  const sourceHelp: Record<ApartmentsSource, MessageKey> = {
    api: "From the partner system",
    manual: "Entered by hand",
  };
  return (
    <>
      <TableCell className="text-right tabular-nums">{loading ? pending : figure(t, usage.appUsers)}</TableCell>
      <TableCell className="text-right tabular-nums">{loading ? pending : figure(t, usage.users)}</TableCell>
      <TableCell
        className="text-right tabular-nums"
        title={usage.apartmentsSource ? t(sourceHelp[usage.apartmentsSource]) : undefined}
      >
        {figure(t, usage.apartments)}
      </TableCell>
      <TableCell className="text-right tabular-nums">
        {loading ? pending : figure(t, usage.penetration, "%")}
      </TableCell>
    </>
  );
}

function KpiTile({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <Card size="sm">
      <CardHeader className="pb-2">
        <CardTitle className="text-xs font-medium text-muted-foreground">{label}</CardTitle>
      </CardHeader>
      <CardContent>
        <div className="text-xl font-bold tabular-nums">{children}</div>
      </CardContent>
    </Card>
  );
}

/**
 * Sums of each column over the buildings listed. A building with no figure adds nothing (it is not a
 * zero), and the overall penetration only counts buildings where both its app users and its users
 * are known, so the two sums are over the same buildings.
 */
export function buildingTotals(rows: AccountRow[]) {
  let loading = false;
  let appUsers = 0, users = 0, apartments = 0, pairAppUsers = 0, pairUsers = 0;
  for (const r of rows) {
    const u = r.usage;
    if (!u) continue;
    if (u.apartments !== null) apartments += u.apartments;
    if (u.appUsers === "loading") { loading = true; continue; }
    if (u.appUsers !== null) appUsers += u.appUsers;
    if (u.users !== null) users += u.users;
    if (u.appUsers !== null && u.users !== null) { pairAppUsers += u.appUsers; pairUsers += u.users; }
  }
  return { buildings: rows.length, appUsers, users, apartments, penetration: penetrationPct(pairAppUsers, pairUsers), loading };
}

function KpiCards({ rows }: { rows: AccountRow[] }) {
  const t = useT();
  const k = buildingTotals(rows);
  const pending = <Skeleton className="h-6 w-14" aria-label={t("Loading")} />;
  return (
    <div className="grid grid-cols-2 gap-4 sm:grid-cols-5" data-testid="building-kpis">
      <KpiTile label={t("Partner Buildings")}>{t.num(k.buildings)}</KpiTile>
      <KpiTile label={t("App users")}>{k.loading ? pending : t.num(k.appUsers)}</KpiTile>
      <KpiTile label={t("Residents")}>{k.loading ? pending : t.num(k.users)}</KpiTile>
      <KpiTile label={t("Apartments")}>{t.num(k.apartments)}</KpiTile>
      <KpiTile label={t("Penetration %")}>{k.loading ? pending : figure(t, k.penetration, "%")}</KpiTile>
    </div>
  );
}

export function AccountTable({ rows: allRows }: { rows: AccountRow[] }) {
  const t = useT();
  const { rows, sort } = useTableSort<AccountRow, SortKey>(allRows, {
    name: (r) => r.name,
    appUsers: (r) => usageNum(r.usage?.appUsers),
    users: (r) => usageNum(r.usage?.users),
    apartments: (r) => usageNum(r.usage?.apartments),
    penetration: (r) => usageNum(r.usage && "penetration" in r.usage ? r.usage.penetration : null),
    manager: (r) => r.managerName,
  });
  const router = useRouter();
  const [deletingId, setDeletingId] = useState<string | null>(null);

  async function handleDelete(id: string) {
    if (!confirm(t("Delete this building? Its activities, tasks and files will be removed. This cannot be undone."))) return;
    setDeletingId(id);
    try {
      const res = await fetch("/api/accounts/" + id, { method: "DELETE" });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        toast.error(body.message ?? body.error ?? t("Could not delete the building"));
        return;
      }
      toast.success(t("Building deleted"));
      router.refresh();
    } finally {
      setDeletingId(null);
    }
  }

  if (allRows.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center py-16 text-center rounded-lg border border-dashed border-border">
        <Building2 className="size-8 mb-2 opacity-40 text-muted-foreground" />
        <p className="text-muted-foreground text-sm">{t("No buildings yet")}</p>
        <p className="text-xs text-muted-foreground mt-1">{t("Create your first building to get started")}</p>
      </div>
    );
  }

  // Every row carries usage or none does: it depends on the viewer, not on the building.
  const showUsage = allRows[0].usage !== undefined;
  // Likewise the delete column: it exists only when at least one row can be deleted.
  const showDelete = allRows.some((r) => r.canDelete);

  return (
    <div className="space-y-4">
      {showUsage && <KpiCards rows={rows} />}
      <div className="rounded-lg border border-border overflow-x-auto">
        <Table>
          <TableHeader>
            <TableRow className="bg-muted/40 hover:bg-muted/40">
              <SortableHead sortKey="name" sort={sort}>{t("Name")}</SortableHead>
              {showUsage && (
                <>
                  <UsageHead sortKey="appUsers" sort={sort} label="App users" help={APP_USERS_HELP} />
                  <UsageHead sortKey="users" sort={sort} label="Residents" help={USERS_HELP} />
                  <UsageHead sortKey="apartments" sort={sort} label="Apartments" help={APARTMENTS_HELP} />
                  <UsageHead sortKey="penetration" sort={sort} label="Penetration %" help={PENETRATION_HELP} />
                </>
              )}
              <SortableHead sortKey="manager" sort={sort}>{t("Building manager")}</SortableHead>
              {showDelete && <TableHead className="w-12"><span className="sr-only">{t("Actions")}</span></TableHead>}
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((r) => (
              <TableRow key={r.id} className="hover:bg-muted/40 transition-colors duration-150 cursor-pointer">
                <TableCell className="font-medium">
                  <Link
                    href={`/accounts/${r.id}`}
                    className="text-sky-700 dark:text-sky-400 hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 rounded"
                  >
                    {r.name}
                  </Link>
                </TableCell>
                {r.usage && <UsageCells usage={r.usage} />}
                <TableCell className="text-muted-foreground">{r.managerName}</TableCell>
                {showDelete && (
                  <TableCell>
                    {r.canDelete && (
                      <Button
                        size="icon-sm" variant="ghost" className="text-destructive hover:text-destructive"
                        aria-label={t("Delete building")} title={t("Delete building")}
                        onClick={() => handleDelete(r.id)} disabled={deletingId === r.id}
                      >
                        <Trash2 className="size-4" />
                      </Button>
                    )}
                  </TableCell>
                )}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    </div>
  );
}
