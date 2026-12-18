"use client";
import { useState } from "react";
import Link from "next/link";
import { toast } from "sonner";
import {
  Building2,
  Users,
  UserCheck,
  Wallet,
  Smartphone,
  Apple,
  Bot,
  Percent,
  Receipt,
  DollarSign,
  Zap,
  BarChart3,
} from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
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
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { PageHeader } from "@/components/PageHeader";
import { cn } from "@/lib/utils";
import type { PeriodKey } from "@/lib/reports/period";
import { PeriodControl, INVALID_RANGE_MESSAGE } from "@/components/PeriodControl";
import { CATEGORY_LABELS, CATEGORY_ORDER, CATEGORY_COLORS } from "@/lib/analytics/categories";
import { formatMoney } from "@/lib/money";
import { SortableHead, useTableSort } from "@/components/ui/sortable-head";
import { useT } from "@/lib/i18n/client";
import type { MessageKey } from "@/lib/i18n/core";

// Usage figures every caller with view_usage_analytics gets.
export type TotalsUsage = {
  accounts: number;
  appUsers: number;
  activeUsers: number;
  engagedUsers: number;
  installs: number;
  iosInstalls: number;
  androidInstalls: number;
  loggedInUsers: number;
  activationRate: number;
};
// Money figures: present only for callers with view_money_analytics. Absent keys, never 0.
export type TotalsMoney = {
  totalDebt: number;
  paymentsCount: number;
  paymentsAmount: number;
  utilityCount: number;
  utilityAmount: number;
};
export type Totals = TotalsUsage & TotalsMoney;
// The live Partner API reports per-method / per-category AMOUNTS only (no counts), so the
// breakdowns carry amount alone — the bars are amount-scaled anyway.
type MethodBreakdown = { method: string; amount: number };
type CategoryBreakdown = { category: string; amount: number };
type PartnerRowUsage = {
  accountId: string;
  accountName: string;
  appUsers: number;
  installs: number;
  engagedUsers: number;
};
type PartnerRowMoney = { paymentsCount: number; paymentsAmount: number };
type PartnerRow = PartnerRowUsage & PartnerRowMoney;

// One row per in-scope account describing whether its live fetch contributed to the totals
// or was skipped (and why). Mirrors AccountFetchStatus in lib/tenant/company-analytics.ts;
// duplicated as a type here to keep this client component free of any server-only import.
type AccountFetchStatus = {
  accountId: string;
  accountName: string;
  status: "ok" | "skipped";
  reason?: "not_configured" | "duplicate_partner" | "invalid_key" | "unknown_partner" | "unavailable" | "error";
};

type AnalyticsBase = {
  // Per-account fan-out result: which accounts fed the numbers vs. were skipped.
  accountStatuses: AccountFetchStatus[];
  contributed: number;
  skipped: number;
};
export type CompanyAnalyticsFullData = AnalyticsBase & {
  totals: Totals;
  byMethod: MethodBreakdown[];
  byCategory: CategoryBreakdown[];
  partners: PartnerRow[];
};
// Money-free variant: no byMethod/byCategory keys, no money totals, no money partner columns.
export type CompanyAnalyticsNoMoneyData = AnalyticsBase & {
  totals: TotalsUsage;
  partners: PartnerRowUsage[];
};
export type CompanyAnalyticsData = CompanyAnalyticsFullData | CompanyAnalyticsNoMoneyData;

type AccountOption = { id: string; name: string };

type Props = {
  initialData: CompanyAnalyticsData;
  initialPeriod: PeriodKey;
  // Company-filter is admin/member only — partner logins are locked server-side to their
  // own account, so both of these are omitted/empty for them and the filter never renders.
  accounts?: AccountOption[];
  showCompanyFilter?: boolean;
  // Partners can't open account detail (/accounts/[id] bounces them back), so their partner-row
  // names render as plain text instead of dead links that would blank on click.
  isPartner?: boolean;
};

const METHOD_LABELS: Record<string, string> = { CARD: "Card", MANUAL: "Manual", CASH: "Cash" };
const METHOD_ORDER = ["CARD", "MANUAL", "CASH"];

function colorFor(kind: "method" | "category", key: string) {
  const order = kind === "method" ? METHOD_ORDER : CATEGORY_ORDER;
  const idx = order.indexOf(key);
  return CATEGORY_COLORS[idx >= 0 ? idx : 0];
}

function buildQuery(period: PeriodKey, from: string, to: string, accountId: string): URLSearchParams {
  const sp = new URLSearchParams({ period });
  if (period === "CUSTOM") {
    sp.set("from", from);
    sp.set("to", to);
  }
  if (accountId !== "ALL") sp.set("accountId", accountId);
  return sp;
}

// Human labels for why an account was left out of the aggregate. Kept generic and
// secret-free — they never echo a key or a URL.
const SKIP_REASON_LABELS: Record<string, MessageKey> = {
  not_configured: "Not connected",
  // Another account already covers this partner; counting both would double every total.
  duplicate_partner: "Duplicate partner",
  invalid_key: "Invalid API key",
  unknown_partner: "Unknown partner",
  unavailable: "Unreachable",
  error: "Fetch error",
};

// Fan-out summary: how many accounts fed the live totals vs. were skipped, with a per-account
// reason list so a partial outage reads as "some data missing", never as silently wrong numbers.
function AccountStatusSummary({
  statuses,
  contributed,
  skipped,
}: {
  statuses: AccountFetchStatus[];
  contributed: number;
  skipped: number;
}) {
  const t = useT();
  const total = contributed + skipped;
  const skippedRows = statuses.filter((s) => s.status === "skipped");
  return (
    <div className="rounded-lg border border-border bg-muted/30 px-4 py-3">
      <p className="text-sm text-foreground">
        <span className="font-semibold tabular-nums">{contributed}</span>
        <span className="text-muted-foreground">
          {" "}{t.n(total, "of {count} building contributed live data", "of {count} buildings contributed live data")}
          {skipped > 0 ? ` · ${t("{count} skipped", { count: skipped })}` : ""}
        </span>
      </p>
      {skippedRows.length > 0 && (
        <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs">
          {skippedRows.map((s) => (
            <li key={s.accountId} className="flex items-center gap-1.5">
              <span className="size-1.5 rounded-full bg-amber-500 shrink-0" aria-hidden="true" />
              <span className="text-foreground">{s.accountName}</span>
              <span className="text-muted-foreground">— {t(SKIP_REASON_LABELS[s.reason ?? "error"])}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function BreakdownRows({
  kind,
  rows,
}: {
  kind: "method" | "category";
  rows: { key: string; amount: number }[];
}) {
  const t = useT();
  if (rows.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center py-8 text-center text-muted-foreground">
        <p className="text-sm">{t("No data for this range")}</p>
      </div>
    );
  }
  const labels = kind === "method" ? METHOD_LABELS : CATEGORY_LABELS;
  const max = Math.max(...rows.map((r) => r.amount), 1);
  return (
    <ul className="space-y-3">
      {rows.map((r) => {
        const color = colorFor(kind, r.key);
        const pct = max > 0 ? Math.round((r.amount / max) * 100) : 0;
        return (
          <li key={r.key} className="flex items-center gap-3 text-sm">
            <span className="w-28 sm:w-32 shrink-0 flex items-center gap-1.5 text-foreground truncate">
              <span className={`size-2.5 rounded-full shrink-0 ${color.dot}`} aria-hidden="true" />
              {t.dyn(labels[r.key] ?? r.key)}
            </span>
            <div className="flex-1 h-2 rounded-full bg-muted overflow-hidden">
              <div className={`h-full rounded-full ${color.bar}`} style={{ width: `${pct}%` }} />
            </div>
            <span className="w-20 shrink-0 text-right tabular-nums text-muted-foreground">
              {formatMoney(r.amount, { locale: t.locale })}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

function PartnerBars({ rows }: { rows: PartnerRow[] }) {
  const t = useT();
  if (rows.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center py-8 text-center text-muted-foreground">
        <p className="text-sm">{t("No data for this range")}</p>
      </div>
    );
  }
  const max = Math.max(...rows.map((r) => r.paymentsAmount), 1);
  return (
    <ul className="space-y-3">
      {rows.map((r) => {
        const pct = max > 0 ? Math.round((r.paymentsAmount / max) * 100) : 0;
        return (
          <li key={r.accountId} className="flex items-center gap-3 text-sm">
            <span className="w-32 sm:w-40 shrink-0 text-foreground truncate">{r.accountName}</span>
            <div className="flex-1 h-2 rounded-full bg-muted overflow-hidden">
              <div className="h-full rounded-full bg-sky-600" style={{ width: `${pct}%` }} />
            </div>
            <span className="w-24 shrink-0 text-right tabular-nums text-muted-foreground">
              {formatMoney(r.paymentsAmount, { locale: t.locale })}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

function KpiGroup({ title, children, cols = 4 }: { title: string; children: React.ReactNode; cols?: 3 | 4 }) {
  return (
    <section>
      <h2 className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-3">{title}</h2>
      <div className={cn("grid grid-cols-2 gap-4", cols === 3 ? "sm:grid-cols-3" : "sm:grid-cols-4")}>{children}</div>
    </section>
  );
}

function KpiTile({
  label,
  value,
  icon: Icon,
}: {
  label: string;
  value: string;
  icon: React.ComponentType<{ className?: string }>;
}) {
  return (
    <Card size="sm">
      <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
        <CardTitle className="text-xs font-medium text-muted-foreground">{label}</CardTitle>
        <Icon className="size-4 text-muted-foreground" />
      </CardHeader>
      <CardContent>
        <div className="text-xl font-bold tabular-nums">{value}</div>
      </CardContent>
    </Card>
  );
}

export function AnalyticsView({ initialData, initialPeriod, accounts = [], showCompanyFilter = false, isPartner = false }: Props) {
  const t = useT();
  const [data, setData] = useState<CompanyAnalyticsData>(initialData);
  const [period, setPeriod] = useState<PeriodKey>(initialPeriod);
  const [customFrom, setCustomFrom] = useState("");
  const [customTo, setCustomTo] = useState("");
  const [accountId, setAccountId] = useState("ALL");
  const [rangeError, setRangeError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  async function load(p: PeriodKey, from: string, to: string, acct: string) {
    if (p === "CUSTOM" && (!from || !to)) return;
    setLoading(true);
    try {
      const sp = buildQuery(p, from, to, acct);
      const res = await fetch(`/api/analytics?${sp}`);
      if (res.status === 400) {
        setRangeError(INVALID_RANGE_MESSAGE);
        return;
      }
      if (!res.ok) {
        toast.error(t("Failed to load analytics."));
        return;
      }
      setRangeError(null);
      setData(await res.json());
    } catch {
      toast.error(t("Failed to load analytics."));
    } finally {
      setLoading(false);
    }
  }

  function handlePeriod(p: Exclude<PeriodKey, "CUSTOM">) {
    setPeriod(p);
    setCustomFrom("");
    setCustomTo("");
    setRangeError(null);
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

  const tot = data.totals;
  // Narrow once: money sections render only inside `money`; the money-free payload has no such keys.
  const money = "byMethod" in data ? data : null;
  const { rows: partnerRows, sort: partnerSort } = useTableSort<PartnerRowUsage & Partial<PartnerRowMoney>, "name" | "appUsers" | "installs" | "engaged" | "count" | "amount">(data.partners, {
    name: (p) => p.accountName,
    appUsers: (p) => p.appUsers,
    installs: (p) => p.installs,
    engaged: (p) => p.engagedUsers,
    count: (p) => p.paymentsCount,
    amount: (p) => p.paymentsAmount,
  });
  const accountItems: Record<string, string> = {
    ALL: t("All companies"),
    ...Object.fromEntries(accounts.map((a) => [a.id, a.name])),
  };

  return (
    <div className="space-y-6">
      <PageHeader title={t("Analytics")} subtitle={t("Across all buildings")} />

      {/* Period selector */}
      <div className="flex flex-wrap items-center gap-3">
        <PeriodControl
          idPrefix="analytics"
          period={period}
          from={customFrom}
          to={customTo}
          loading={loading}
          error={rangeError}
          onPreset={handlePeriod}
          onDate={handleCustomDate}
        />

        {showCompanyFilter && (
          <Select items={accountItems} value={accountId} onValueChange={(v) => { if (v) handleAccount(v); }}>
            <SelectTrigger size="sm" className="w-44">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="ALL">{t("All companies")}</SelectItem>
              {accounts.map((a) => (
                <SelectItem key={a.id} value={a.id}>{a.name}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}
      </div>

      {/* Result content — dimmed while a refetch is in flight so the previous period's
          numbers stay visible instead of flashing blank. */}
      <div className={cn("space-y-6", loading && "opacity-60 pointer-events-none transition-opacity")} aria-busy={loading}>
      {/* Live fan-out status — which buildings contributed vs. were skipped this range. */}
      <AccountStatusSummary
        statuses={data.accountStatuses}
        contributed={data.contributed}
        skipped={data.skipped}
      />
      {/* KPI tiles */}
      <KpiGroup title={t("Buildings")} cols={money ? 4 : 3}>
        <KpiTile label={t("Buildings")} value={t.num(tot.accounts)} icon={Building2} />
        <KpiTile
          label={t("App Users (active/total)")}
          value={`${t.num(tot.activeUsers)}/${t.num(tot.appUsers)}`}
          icon={Users}
        />
        <KpiTile label={t("Users Engaged")} value={t.num(tot.engagedUsers)} icon={UserCheck} />
        {money && <KpiTile label={t("Total Debt")} value={formatMoney(money.totals.totalDebt, { locale: t.locale })} icon={Wallet} />}
      </KpiGroup>

      <Card>
        <CardHeader className="border-b border-border pb-4">
          <CardTitle className="text-base font-semibold flex items-center gap-2">
            <Smartphone className="size-4 text-muted-foreground" />
            {t("Installs & Activation")}
          </CardTitle>
        </CardHeader>
        <CardContent className="pt-4">
          <div className="grid grid-cols-2 gap-4 sm:grid-cols-5">
            <div className="flex flex-col gap-1.5 rounded-lg border border-border p-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-muted-foreground">{t("Total Installs")}</span>
                <Smartphone className="size-4 text-muted-foreground" />
              </div>
              <div className="text-xl font-bold tabular-nums">{t.num(tot.installs)}</div>
            </div>
            <div className="flex flex-col gap-1.5 rounded-lg border border-border p-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-muted-foreground">iOS</span>
                <Apple className="size-4 text-muted-foreground" />
              </div>
              <div className="text-xl font-bold tabular-nums">{t.num(tot.iosInstalls)}</div>
            </div>
            <div className="flex flex-col gap-1.5 rounded-lg border border-border p-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-muted-foreground">Android</span>
                <Bot className="size-4 text-muted-foreground" />
              </div>
              <div className="text-xl font-bold tabular-nums">{t.num(tot.androidInstalls)}</div>
            </div>
            <div className="flex flex-col gap-1.5 rounded-lg border border-border p-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-muted-foreground">{t("Logged-in Users")}</span>
                <UserCheck className="size-4 text-muted-foreground" />
              </div>
              <div className="text-xl font-bold tabular-nums">{t.num(tot.loggedInUsers)}</div>
            </div>
            <div className="flex flex-col gap-1.5 rounded-lg border border-border p-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-muted-foreground">{t("Activation Rate")}</span>
                <Percent className="size-4 text-muted-foreground" />
              </div>
              <div className="text-xl font-bold tabular-nums">{tot.activationRate}%</div>
            </div>
          </div>
        </CardContent>
      </Card>

      {money && (
        <>
      <KpiGroup title={t("Payments")}>
        <KpiTile label={t("Payments")} value={t.num(money.totals.paymentsCount)} icon={Receipt} />
        <KpiTile label={t("Payments Amount")} value={formatMoney(money.totals.paymentsAmount, { locale: t.locale })} icon={DollarSign} />
        <KpiTile label={t("Utility Amount")} value={formatMoney(money.totals.utilityAmount, { locale: t.locale })} icon={Zap} />
      </KpiGroup>

      {/* Breakdowns */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <Card>
          <CardHeader className="border-b border-border pb-4">
            <CardTitle className="text-base font-semibold">{t("By Payment Method")}</CardTitle>
          </CardHeader>
          <CardContent className="pt-4">
            <BreakdownRows
              kind="method"
              rows={money.byMethod.map((r) => ({ key: r.method, amount: r.amount }))}
            />
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="border-b border-border pb-4">
            <CardTitle className="text-base font-semibold">{t("By Category")}</CardTitle>
          </CardHeader>
          <CardContent className="pt-4">
            <BreakdownRows
              kind="category"
              rows={money.byCategory.map((r) => ({ key: r.category, amount: r.amount }))}
            />
          </CardContent>
        </Card>
      </div>

      {/* Per-partner comparison */}
      <Card>
        <CardHeader className="border-b border-border pb-4">
          <CardTitle className="text-base font-semibold flex items-center gap-2">
            <BarChart3 className="size-4 text-muted-foreground" />
            {t("Payments by Building")}
          </CardTitle>
        </CardHeader>
        <CardContent className="pt-4">
          <PartnerBars rows={money.partners} />
        </CardContent>
      </Card>
        </>
      )}

      {/* Per-partner table */}
      <Card>
        <CardHeader className="border-b border-border pb-4">
          <CardTitle className="text-base font-semibold">{t("Buildings")}</CardTitle>
        </CardHeader>
        <CardContent className="pt-4">
          {data.partners.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-8 text-center text-muted-foreground">
              <Building2 className="size-8 mb-2 opacity-40" />
              <p className="text-sm">{t("No buildings yet")}</p>
            </div>
          ) : (
            <div className="rounded-lg border border-border overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow className="bg-muted/40 hover:bg-muted/40">
                    <SortableHead sortKey="name" sort={partnerSort}>{t("Building")}</SortableHead>
                    <SortableHead sortKey="appUsers" sort={partnerSort} align="right">{t("App Users")}</SortableHead>
                    <SortableHead sortKey="installs" sort={partnerSort} align="right">{t("Installs")}</SortableHead>
                    <SortableHead sortKey="engaged" sort={partnerSort} align="right">{t("Engaged Users")}</SortableHead>
                    {money && (
                      <>
                        <SortableHead sortKey="count" sort={partnerSort} align="right">{t("Payments")}</SortableHead>
                        <SortableHead sortKey="amount" sort={partnerSort} align="right">{t("Payments Amount")}</SortableHead>
                      </>
                    )}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {partnerRows.map((p) => (
                    <TableRow key={p.accountId}>
                      <TableCell className="font-medium">
                        {isPartner ? (
                          p.accountName
                        ) : (
                          <Link href={`/accounts/${p.accountId}`} className="hover:underline text-accent">
                            {p.accountName}
                          </Link>
                        )}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">{t.num(p.appUsers)}</TableCell>
                      <TableCell className="text-right tabular-nums">{t.num(p.installs)}</TableCell>
                      <TableCell className="text-right tabular-nums">{t.num(p.engagedUsers)}</TableCell>
                      {money && p.paymentsAmount !== undefined && p.paymentsCount !== undefined && (
                        <>
                          <TableCell className="text-right tabular-nums">{t.num(p.paymentsCount)}</TableCell>
                          <TableCell className="text-right tabular-nums font-medium">
                            {formatMoney(p.paymentsAmount, { locale: t.locale })}
                          </TableCell>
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
