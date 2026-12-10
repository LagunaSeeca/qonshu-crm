"use client";
import Link from "next/link";
import { Building2 } from "lucide-react";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import type { BuildingUsage } from "@/lib/tenant/building-usage";
import { useT } from "@/lib/i18n/client";
import type { MessageKey, Translator } from "@/lib/i18n/core";

export type AccountRow = {
  id: string;
  name: string;
  status: string;
  managerName: string;
  /**
   * Absent for a viewer without `view_usage_analytics`. "loading" in `appUsers` while the partner
   * figures are still on their way (the apartment count is our own and is known at once).
   */
  usage?: BuildingUsage | { appUsers: "loading"; apartments: number | null };
};

const PENETRATION_HELP: MessageKey =
  "App users divided by apartments. Several residents of one apartment can each have the app, so this can be above 100%.";
const APP_USERS_HELP: MessageKey = "Residents of this building who have the app installed and are logged in.";
const APARTMENTS_HELP: MessageKey = "Apartments the partner system lists for this building. The count is refreshed once a day.";

// "—" is "no figure". A 0 is only ever a real zero.
const figure = (t: Translator, n: number | null, suffix = "") => (n === null ? "—" : `${t.num(n)}${suffix}`);

function UsageHead({ label, help }: { label: MessageKey; help: MessageKey }) {
  const t = useT();
  return (
    <TableHead className="text-right font-semibold text-foreground">
      <span title={t(help)} className="cursor-help underline decoration-dotted underline-offset-4">
        {t(label)}
      </span>
    </TableHead>
  );
}

function UsageCells({ usage }: { usage: NonNullable<AccountRow["usage"]> }) {
  const t = useT();
  const loading = usage.appUsers === "loading";
  const pending = <Skeleton className="ml-auto h-4 w-10" aria-label={t("Loading")} />;
  return (
    <>
      <TableCell className="text-right tabular-nums">{loading ? pending : figure(t, usage.appUsers)}</TableCell>
      <TableCell className="text-right tabular-nums">{figure(t, usage.apartments)}</TableCell>
      <TableCell className="text-right tabular-nums">
        {loading ? pending : figure(t, usage.penetration, "%")}
      </TableCell>
    </>
  );
}

function StatusBadge({ status }: { status: string }) {
  const t = useT();
  switch (status) {
    case "ACTIVE":
      return (
        <Badge variant="outline" className="text-green-700 border-green-300 bg-green-50 dark:text-green-400 dark:border-green-700 dark:bg-green-950 font-medium">
          {t.dyn("ACTIVE")}
        </Badge>
      );
    case "AT_RISK":
      return (
        <Badge variant="outline" className="text-amber-700 border-amber-300 bg-amber-50 dark:text-amber-400 dark:border-amber-700 dark:bg-amber-950 font-medium">
          {t.dyn("AT_RISK")}
        </Badge>
      );
    case "CHURNED":
      return (
        <Badge variant="outline" className="text-slate-600 border-slate-300 bg-slate-50 dark:text-slate-400 dark:border-slate-600 dark:bg-slate-900 font-medium">
          {t.dyn("CHURNED")}
        </Badge>
      );
    default:
      return (
        <Badge variant="outline" className="font-medium">
          {t.dyn(status)}
        </Badge>
      );
  }
}

export function AccountTable({ rows }: { rows: AccountRow[] }) {
  const t = useT();
  if (rows.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center py-16 text-center rounded-lg border border-dashed border-border">
        <Building2 className="size-8 mb-2 opacity-40 text-muted-foreground" />
        <p className="text-muted-foreground text-sm">{t("No buildings yet")}</p>
        <p className="text-xs text-muted-foreground mt-1">{t("Create your first building to get started")}</p>
      </div>
    );
  }

  // Every row carries usage or none does: it depends on the viewer, not on the building.
  const showUsage = rows[0].usage !== undefined;

  return (
    <div className="rounded-lg border border-border overflow-x-auto">
      <Table>
        <TableHeader>
          <TableRow className="bg-muted/40 hover:bg-muted/40">
            <TableHead className="font-semibold text-foreground">{t("Name")}</TableHead>
            <TableHead className="font-semibold text-foreground">{t("Status")}</TableHead>
            {showUsage && (
              <>
                <UsageHead label="App users" help={APP_USERS_HELP} />
                <UsageHead label="Apartments" help={APARTMENTS_HELP} />
                <UsageHead label="Penetration %" help={PENETRATION_HELP} />
              </>
            )}
            <TableHead className="font-semibold text-foreground">{t("Building manager")}</TableHead>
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
              <TableCell>
                <StatusBadge status={r.status} />
              </TableCell>
              {r.usage && <UsageCells usage={r.usage} />}
              <TableCell className="text-muted-foreground">{r.managerName}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}
