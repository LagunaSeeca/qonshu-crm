"use client";
import { useState } from "react";
import Link from "next/link";
import { toast } from "sonner";
import {
  Users,
  Trophy,
  CalendarCheck,
  ListTodo,
  AlertTriangle,
  Building2,
  Smartphone,
  UserCheck,
  DollarSign,
  ArrowDownCircle,
  ArrowUpCircle,
  Landmark,
  Download,
  ReceiptText,
} from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { cn } from "@/lib/utils";
import { formatMoney } from "@/lib/money";
import type { PeriodKey } from "@/lib/reports/period";
import { PeriodControl, INVALID_RANGE_MESSAGE } from "@/components/PeriodControl";
import { UpcomingMeetings, type UpcomingMeetingsData } from "./UpcomingMeetings";

type PartnersUsage = {
  // accounts = LIVE buildings (ACTIVE + AT_RISK); allAccounts = every status (secondary hint).
  accounts: number;
  activeAccounts: number;
  allAccounts: number;
  appUsers: number;
  activeAppUsers: number;
  engagedUsers: number;
  appInstalls: number;
  installsIos: number;
  installsAndroid: number;
};
type PartnersMoney = { uniquePayingUsers: number; paymentsAmount: number };

// Tile hrefs. Computed server-side from the caller's role so each tile opens a page whose rows equal
// the number shown; never build these client-side.
type DashboardLinks = { openLeads: string; won: string; tasks: string };

// Money-free payload (view_usage_analytics without view_money_analytics): no `finance` key and no
// money figures on `partners`. Absent keys, never zeroes.
export type DashboardStatsNoMoney = {
  sales: { openLeads: number; wonInPeriod: number };
  activity: { meetingsDone: number; openTasks: number; overdueTasks: number };
  links: DashboardLinks;
  partners: PartnersUsage;
};

export type DashboardStats = {
  sales: { openLeads: number; wonInPeriod: number };
  activity: { meetingsDone: number; openTasks: number; overdueTasks: number };
  links: DashboardLinks;
  partners: PartnersUsage & PartnersMoney;
  // collected/transferred/owed are settlement (cash) figures. The service OMITS them entirely for a
  // caller without view_settlements (a MEMBER) — omitted, not 0, because 0 would read as "collected
  // nothing". Optional here so that case is representable; the UI must not render a placeholder.
  // serviceFeesOutstanding is CRM billing data, not settlement data, and is always present.
  // selfCollected: card takings of self-collecting buildings. A DIFFERENT pocket from `collected`
  // (Qonshu never held it) — never add the two. Absent for a caller without settlement visibility.
  finance: { collected?: number; selfCollected?: number; transferred?: number; owed?: number; serviceFeesOutstanding: number };
};

export type DashboardStatsResult = DashboardStats | DashboardStatsNoMoney;

type Props = {
  initialStats: DashboardStatsResult;
  initialPeriod: PeriodKey;
  /** Independent of the period selector; omitted for PARTNER_VIEWER, which gets no panel. */
  upcoming?: UpcomingMeetingsData | null;
};

function KpiCard({
  label,
  value,
  icon: Icon,
  warning,
  emphasize,
  hint,
  href,
}: {
  label: string;
  value: string;
  icon: React.ComponentType<{ className?: string }>;
  warning?: boolean;
  emphasize?: boolean;
  hint?: string;
  href?: string;
}) {
  const card = (
    <Card
      size="sm"
      className={cn(href && "cursor-pointer transition-colors duration-150 hover:border-accent hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring")}
    >
      <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
        <CardTitle className="text-xs font-medium text-muted-foreground">{label}</CardTitle>
        <Icon className={cn("size-4", warning ? "text-amber-600 dark:text-amber-400" : "text-muted-foreground")} />
      </CardHeader>
      <CardContent>
        <div
          className={cn(
            "font-bold tabular-nums",
            emphasize ? "text-2xl text-accent" : "text-xl",
            warning && "text-amber-600 dark:text-amber-400"
          )}
        >
          {value}
        </div>
        {hint && <p className="text-[11px] text-muted-foreground mt-1">{hint}</p>}
      </CardContent>
    </Card>
  );

  if (!href) return card;
  return (
    <Link href={href} className="block rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
      {card}
    </Link>
  );
}

function KpiGroup({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section>
      <h2 className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-3">{title}</h2>
      <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">{children}</div>
    </section>
  );
}

export function DashboardView({ initialStats, initialPeriod, upcoming }: Props) {
  const [stats, setStats] = useState<DashboardStatsResult>(initialStats);
  const [period, setPeriod] = useState<PeriodKey>(initialPeriod);
  const [customFrom, setCustomFrom] = useState("");
  const [customTo, setCustomTo] = useState("");
  const [rangeError, setRangeError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  async function load(p: PeriodKey, from?: string, to?: string) {
    setLoading(true);
    try {
      const sp = new URLSearchParams({ period: p });
      if (p === "CUSTOM") {
        if (!from || !to) return;
        sp.set("from", from);
        sp.set("to", to);
      }
      const res = await fetch(`/api/dashboard?${sp}`);
      if (res.status === 400) {
        setRangeError(INVALID_RANGE_MESSAGE);
        return;
      }
      if (!res.ok) {
        toast.error("Failed to load dashboard.");
        return;
      }
      setRangeError(null);
      setStats(await res.json());
    } catch {
      toast.error("Failed to load dashboard.");
    } finally {
      setLoading(false);
    }
  }

  function handlePeriod(p: Exclude<PeriodKey, "CUSTOM">) {
    setPeriod(p);
    setCustomFrom("");
    setCustomTo("");
    setRangeError(null);
    void load(p);
  }

  function handleCustomDate(which: "from" | "to", value: string) {
    const nextFrom = which === "from" ? value : customFrom;
    const nextTo = which === "to" ? value : customTo;
    if (which === "from") setCustomFrom(value);
    else setCustomTo(value);
    setPeriod("CUSTOM");
    if (nextFrom && nextTo) void load("CUSTOM", nextFrom, nextTo);
  }

  // Narrow once: money tiles and the Finance group render only inside `full`.
  const full = "finance" in stats ? stats : null;

  return (
    <div className="space-y-6">
      <PeriodControl
        idPrefix="dash"
        period={period}
        from={customFrom}
        to={customTo}
        loading={loading}
        error={rangeError}
        onPreset={handlePeriod}
        onDate={handleCustomDate}
      />

      <div className={cn("space-y-6", loading && "opacity-60 pointer-events-none transition-opacity")} aria-busy={loading}>
        <KpiGroup title="Sales">
          <KpiCard label="Open leads" value={stats.sales.openLeads.toLocaleString()} icon={Users} href={stats.links.openLeads} />
          <KpiCard label="Won this period" value={stats.sales.wonInPeriod.toLocaleString()} icon={Trophy} href={stats.links.won} />
        </KpiGroup>

        <KpiGroup title="Activity">
          <KpiCard label="Meetings done" value={stats.activity.meetingsDone.toLocaleString()} icon={CalendarCheck} href={stats.links.tasks} />
          <KpiCard label="Open tasks" value={stats.activity.openTasks.toLocaleString()} icon={ListTodo} href={stats.links.tasks} />
          <KpiCard
            label="Overdue"
            value={stats.activity.overdueTasks.toLocaleString()}
            icon={AlertTriangle}
            warning
            href={stats.links.tasks}
          />
        </KpiGroup>

        <KpiGroup title="Buildings">
          <KpiCard
            label="Buildings"
            value={stats.partners.accounts.toLocaleString()}
            icon={Building2}
            // The headline IS the live count, so repeating it here ("N live of M") says the same
            // number twice. The hint's job is the one figure the tile does not already show: how
            // many building records exist in total, demo and churned included.
            hint={`of ${stats.partners.allAccounts.toLocaleString()} total`}
            href="/accounts"
          />
          <KpiCard
            label="App users (active/total)"
            value={`${stats.partners.activeAppUsers.toLocaleString()}/${stats.partners.appUsers.toLocaleString()}`}
            icon={Smartphone}
            href="/accounts"
          />
          <KpiCard
            label="Users engaged"
            value={stats.partners.engagedUsers.toLocaleString()}
            icon={UserCheck}
            hint={full ? "Made a payment this period" : undefined}
            href="/accounts"
          />
          {full && (
            <KpiCard label="Payments amount" value={formatMoney(full.partners.paymentsAmount)} icon={DollarSign} href="/accounts" />
          )}
          <KpiCard
            label="App installs"
            value={stats.partners.appInstalls.toLocaleString()}
            icon={Download}
            hint={`iOS ${stats.partners.installsIos.toLocaleString()} / Android ${stats.partners.installsAndroid.toLocaleString()}`}
            href="/accounts"
          />
        </KpiGroup>

        {full && (
        <KpiGroup title="Finance">
          {/* Each cash card exists only when the service supplied the figure; /settlements refuses
              members, so the link goes with the card. No placeholder card for a hidden value. */}
          {full.finance.collected !== undefined && (
            <KpiCard
              label="Collected (Qonshu-held)"
              value={formatMoney(full.finance.collected)}
              icon={ArrowDownCircle}
              hint={
                full.finance.selfCollected !== undefined && full.finance.selfCollected > 0
                  ? `Excludes ${formatMoney(full.finance.selfCollected)} collected by self-collecting buildings (separate; do not add)`
                  : undefined
              }
              href="/settlements"
            />
          )}
          {full.finance.transferred !== undefined && (
            <KpiCard label="Transferred" value={formatMoney(full.finance.transferred)} icon={ArrowUpCircle} href="/settlements" />
          )}
          {full.finance.owed !== undefined && (
            <KpiCard label="Owed" value={formatMoney(full.finance.owed)} icon={Landmark} emphasize href="/settlements" />
          )}
          <KpiCard
            label="Service fees outstanding"
            value={formatMoney(full.finance.serviceFeesOutstanding)}
            icon={ReceiptText}
            href="/service-fees"
          />
        </KpiGroup>
        )}
      </div>

      {upcoming && <UpcomingMeetings data={upcoming} />}
    </div>
  );
}
