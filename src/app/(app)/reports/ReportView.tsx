"use client";
import { useState } from "react";
import { toast } from "sonner";
import { Download, FileBarChart } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { cn } from "@/lib/utils";
import {
  PERIODS,
  type PeriodType,
  type DashboardStats,
  type DashboardStatsNoMoney,
} from "../dashboard/DashboardView";
import { formatMoney } from "@/lib/money";

// A caller without `view_money_analytics` (a sales manager) gets rows with no payment columns at
// all — the keys are absent, not zero, so a money figure cannot be rendered as a real "₼0".
export type PartnerRowUsage = {
  accountId: string;
  accountName: string;
  collected?: number;
  transferred?: number;
  owed?: number;
  collectionMode?: "QONSHU" | "SELF";
};

export type PartnerRow = {
  accountId: string;
  accountName: string;
  paymentsCount: number;
  paymentsAmount: number;
  // Settlement figures: omitted by the service for a caller without view_settlements (MEMBER).
  collected?: number;
  transferred?: number;
  owed?: number;
  // Absent `owed` means "unknown" for QONSHU but "not applicable" for SELF (nothing is owed).
  collectionMode?: "QONSHU" | "SELF";
};

export type Report = {
  label: string;
  scope: string;
  accountName?: string;
  kpis: DashboardStats;
  partnerRows: PartnerRow[];
};

// The money-free shape. Kept as its own type rather than making the money fields optional, so
// reading one without narrowing is a compile error instead of an `undefined` rendered as money.
export type ReportNoMoney = {
  label: string;
  scope: string;
  accountName?: string;
  kpis: DashboardStatsNoMoney;
  partnerRows: PartnerRowUsage[];
};

export type ReportResult = Report | ReportNoMoney;

type Account = { id: string; name: string };

type Props = { accounts: Account[]; initialReport: ReportResult };

function SummaryRow({
  label,
  value,
  warning,
  emphasize,
}: {
  label: string;
  value: string;
  warning?: boolean;
  emphasize?: boolean;
}) {
  return (
    <div className="flex items-center justify-between text-sm">
      <span className="text-muted-foreground">{label}</span>
      <span
        className={cn(
          "tabular-nums font-medium",
          warning && "text-amber-600 dark:text-amber-400",
          emphasize && "text-accent font-bold"
        )}
      >
        {value}
      </span>
    </div>
  );
}

// Same marker and wording as the settlements page: a self-collecting building owes nothing, which
// is not the same as "unknown" (retrieval failed) or 0 (settled).
const NA = (
  <span className="text-muted-foreground font-normal" title="Not applicable: this building collects its own money">
    n/a
  </span>
);

function buildQuery(period: PeriodType, from: string, to: string, accountId: string): URLSearchParams {
  const sp = new URLSearchParams({ period });
  if (period === "CUSTOM") {
    sp.set("from", from);
    sp.set("to", to);
  }
  if (accountId !== "ALL") sp.set("accountId", accountId);
  return sp;
}

export function ReportView({ accounts, initialReport }: Props) {
  const [report, setReport] = useState<ReportResult>(initialReport);
  const [period, setPeriod] = useState<PeriodType>("MONTHLY");
  const [customFrom, setCustomFrom] = useState("");
  const [customTo, setCustomTo] = useState("");
  const [accountId, setAccountId] = useState("ALL");
  const [loading, setLoading] = useState(false);
  const [downloading, setDownloading] = useState(false);

  async function load(p: PeriodType, from: string, to: string, acct: string) {
    if (p === "CUSTOM" && (!from || !to)) return;
    setLoading(true);
    try {
      const sp = buildQuery(p, from, to, acct);
      const res = await fetch(`/api/reports?${sp}`);
      if (!res.ok) {
        toast.error("Failed to load report.");
        return;
      }
      setReport(await res.json());
    } catch {
      toast.error("Failed to load report.");
    } finally {
      setLoading(false);
    }
  }

  function handlePeriod(p: Exclude<PeriodType, "CUSTOM">) {
    setPeriod(p);
    setCustomFrom("");
    setCustomTo("");
    void load(p, "", "", accountId);
  }

  function handleCustomDate(which: "from" | "to", value: string) {
    const nextFrom = which === "from" ? value : customFrom;
    const nextTo = which === "to" ? value : customTo;
    if (which === "from") setCustomFrom(value);
    else setCustomTo(value);
    setPeriod("CUSTOM");
    if (nextFrom && nextTo) void load("CUSTOM", nextFrom, nextTo, accountId);
  }

  function handleAccount(val: string) {
    setAccountId(val);
    void load(period, customFrom, customTo, val);
  }

  async function handleDownloadCsv() {
    setDownloading(true);
    try {
      const sp = buildQuery(period, customFrom, customTo, accountId);
      const res = await fetch(`/api/reports/csv?${sp}`);
      if (!res.ok) {
        toast.error("Failed to download CSV.");
        return;
      }
      const blob = await res.blob();
      const cd = res.headers.get("Content-Disposition");
      const match = cd?.match(/filename="([^"]+)"/);
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = match?.[1] ?? "report.csv";
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch {
      toast.error("Failed to download CSV.");
    } finally {
      setDownloading(false);
    }
  }

  const k = report.kpis;
  const rows = report.partnerRows;
  // Permission, not data: the service sends the cash columns for every row or for none. Keyed off
  // the report-level figure so header and body always agree on column count.
  // Narrow once, here, rather than testing capabilities in the markup. A property test is used
  // instead of importing a guard from `src/lib/tenant` because that module is server-only and this
  // is a client component. `money === null` means the caller has no `view_money_analytics`, so
  // every money section below is omitted entirely — heading included.
  const money = "finance" in k ? k : null;
  const showCash = money?.finance.collected !== undefined;
  // A per-row cash figure is absent for TWO different reasons: the viewer may not see cash at all
  // (then showCash is false and the columns are gone), or Collected for that one partner could
  // not be retrieved from the partner API this request. Render the second case as "unknown" —
  // never 0 and never blank, both of which read as "this partner collected nothing", a false
  // statement about money. The CSV does the same via cashCell() in reports.ts.
  const cash = (n: number | undefined) => (n === undefined ? "unknown" : formatMoney(n));
  const accountItems: Record<string, string> = {
    ALL: "All partners",
    ...Object.fromEntries(accounts.map((a) => [a.id, a.name])),
  };

  return (
    <div className="space-y-6">
      {/* Toolbar */}
      <div className="flex flex-wrap items-center gap-3">
        <div role="group" aria-label="Period" className="flex items-center gap-1">
          {PERIODS.map((p) => {
            const active = period === p.key;
            return (
              <Button
                key={p.key}
                type="button"
                size="sm"
                variant={active ? "default" : "outline"}
                aria-pressed={active}
                disabled={loading}
                onClick={() => handlePeriod(p.key)}
              >
                {p.label}
              </Button>
            );
          })}
        </div>

        <div className="flex items-center gap-1.5">
          <Label htmlFor="repFrom" className="text-xs text-muted-foreground">
            From
          </Label>
          <Input
            id="repFrom"
            type="date"
            value={customFrom}
            onChange={(e) => handleCustomDate("from", e.target.value)}
            className="h-7 w-36 text-xs"
          />
          <Label htmlFor="repTo" className="text-xs text-muted-foreground">
            To
          </Label>
          <Input
            id="repTo"
            type="date"
            value={customTo}
            onChange={(e) => handleCustomDate("to", e.target.value)}
            className="h-7 w-36 text-xs"
          />
        </div>

        <Select items={accountItems} value={accountId} onValueChange={(v) => { if (v) handleAccount(v); }}>
          <SelectTrigger size="sm" className="w-44">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="ALL">All partners</SelectItem>
            {accounts.map((a) => (
              <SelectItem key={a.id} value={a.id}>{a.name}</SelectItem>
            ))}
          </SelectContent>
        </Select>

        <Button
          type="button"
          size="sm"
          variant="outline"
          className="ml-auto"
          onClick={handleDownloadCsv}
          disabled={downloading}
        >
          <Download className="size-4" />
          {downloading ? "Downloading…" : "Download CSV"}
        </Button>
      </div>

      {/* Result content — dimmed while a refetch is in flight so the previous period's
          numbers stay visible instead of flashing blank. */}
      <div className={cn("space-y-6", loading && "opacity-60 pointer-events-none transition-opacity")} aria-busy={loading}>
      {/* Period label */}
      <div>
        <h2 className="text-lg font-semibold tracking-tight">{report.label}</h2>
        {report.accountName && (
          <p className="text-sm text-muted-foreground mt-0.5">Partner: {report.accountName}</p>
        )}
      </div>

      {/* KPI summary */}
      <Card>
        <CardHeader className="border-b border-border pb-4">
          <CardTitle className="text-base font-semibold">Summary</CardTitle>
        </CardHeader>
        <CardContent className="pt-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-6">
            <div className="space-y-2">
              <h3 className="text-xs font-semibold text-muted-foreground uppercase tracking-wide">Sales</h3>
              <SummaryRow label="Open leads" value={k.sales.openLeads.toLocaleString()} />
              <SummaryRow label="Won this period" value={k.sales.wonInPeriod.toLocaleString()} />
            </div>
            <div className="space-y-2">
              <h3 className="text-xs font-semibold text-muted-foreground uppercase tracking-wide">Activity</h3>
              <SummaryRow label="Meetings done" value={k.activity.meetingsDone.toLocaleString()} />
              <SummaryRow label="Open tasks" value={k.activity.openTasks.toLocaleString()} />
              <SummaryRow label="Overdue" value={k.activity.overdueTasks.toLocaleString()} warning />
            </div>
            <div className="space-y-2">
              <h3 className="text-xs font-semibold text-muted-foreground uppercase tracking-wide">Partners</h3>
              <SummaryRow label="Partner accounts" value={k.partners.accounts.toLocaleString()} />
              <SummaryRow
                label="App users (active/total)"
                value={`${k.partners.activeAppUsers.toLocaleString()}/${k.partners.appUsers.toLocaleString()}`}
              />
              <SummaryRow label="Users engaged" value={k.partners.engagedUsers.toLocaleString()} />
              {money && <SummaryRow label="Payments amount" value={formatMoney(money.partners.paymentsAmount)} />}
              <SummaryRow
                label="App installs (iOS/Android)"
                value={`${k.partners.appInstalls.toLocaleString()} (${k.partners.installsIos.toLocaleString()}/${k.partners.installsAndroid.toLocaleString()})`}
              />
            </div>
            {/* The whole Finance block, heading included, is absent without money analytics.
                Rendering the heading over nothing would read as "no revenue" rather than
                "not shown to you". */}
            {money && (
              <div className="space-y-2">
                <h3 className="text-xs font-semibold text-muted-foreground uppercase tracking-wide">Finance</h3>
                {money.finance.collected !== undefined && <SummaryRow label="Collected (Qonshu-held)" value={formatMoney(money.finance.collected)} />}
                {money.finance.selfCollected !== undefined && money.finance.selfCollected > 0 && (
                  <SummaryRow
                    label="Collected by self-collecting buildings (separate; not included above)"
                    value={formatMoney(money.finance.selfCollected)}
                  />
                )}
                {money.finance.transferred !== undefined && <SummaryRow label="Transferred" value={formatMoney(money.finance.transferred)} />}
                {money.finance.owed !== undefined && <SummaryRow label="Owed" value={formatMoney(money.finance.owed)} emphasize />}
                <SummaryRow label="Service fees outstanding" value={formatMoney(money.finance.serviceFeesOutstanding)} />
              </div>
            )}
          </div>
        </CardContent>
      </Card>

      {/* Partner table */}
      <Card>
        <CardHeader className="border-b border-border pb-4">
          <CardTitle className="text-base font-semibold">Partners</CardTitle>
        </CardHeader>
        <CardContent className="pt-4">
          {rows.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-8 text-center text-muted-foreground">
              <FileBarChart className="size-8 mb-2 opacity-40" />
              <p className="text-sm">No partner activity for this period</p>
            </div>
          ) : (
            <div className="rounded-lg border border-border overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow className="bg-muted/40 hover:bg-muted/40">
                    <TableHead className="font-semibold text-foreground">Partner</TableHead>
                    {money && <TableHead className="text-right font-semibold text-foreground">Payments</TableHead>}
                    {money && <TableHead className="text-right font-semibold text-foreground">Payments Amount</TableHead>}
                    {showCash && <TableHead className="text-right font-semibold text-foreground">Collected (Qonshu-held)</TableHead>}
                    {showCash && <TableHead className="text-right font-semibold text-foreground">Transferred</TableHead>}
                    {showCash && <TableHead className="text-right font-semibold text-foreground">Owed</TableHead>}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {rows.map((r) => (
                    <TableRow key={r.accountId}>
                      <TableCell className="font-medium">
                        {r.accountName}
                        {r.collectionMode === "SELF" && (
                          <Badge variant="secondary" className="ml-2 align-middle">Self-collecting</Badge>
                        )}
                      </TableCell>
                      {/* Narrowed per row as well as per report: `paymentsCount` is simply not a
                          key on a usage-only row, so this cannot render an invented 0. */}
                      {"paymentsCount" in r && (
                        <>
                          <TableCell className="text-right tabular-nums">{r.paymentsCount.toLocaleString()}</TableCell>
                          <TableCell className="text-right tabular-nums">{formatMoney(r.paymentsAmount)}</TableCell>
                        </>
                      )}
                      {showCash && (
                        <>
                          <TableCell className="text-right tabular-nums">{cash(r.collected)}</TableCell>
                          <TableCell className="text-right tabular-nums">{cash(r.transferred)}</TableCell>
                          <TableCell className="text-right tabular-nums font-medium">{r.collectionMode === "SELF" ? NA : cash(r.owed)}</TableCell>
                        </>
                      )}
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
        </CardContent>
      </Card>
      </div>
    </div>
  );
}
