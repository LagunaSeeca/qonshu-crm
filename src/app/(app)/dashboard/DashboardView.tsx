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
  ClipboardList,
} from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { cn } from "@/lib/utils";
import { formatMoney } from "@/lib/money";
import type { PeriodKey } from "@/lib/reports/period";
import { PeriodControl, INVALID_RANGE_MESSAGE } from "@/components/PeriodControl";
import { useT } from "@/lib/i18n/client";
import { stageName } from "@/lib/i18n/server-text";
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

/** One board stage's share of `openLeads`. `href` is server-built, role scoping included. */
type OpenLeadsStage = { stageId: string; name: string; count: number; href: string };
type SalesStats = { openLeads: number; wonInPeriod: number; openLeadsByStage?: OpenLeadsStage[] };

// Money-free payload (view_usage_analytics without view_money_analytics): no `finance` key and no
// money figures on `partners`. Absent keys, never zeroes.
/** Building plans in the selected period. Optional until the backend sends it. */
type PlannedBuildings = { total: number; done: number; overdue: number; waiting: number };

export type DashboardStatsNoMoney = {
  plannedBuildings?: PlannedBuildings;
  sales: SalesStats;
  activity: { meetingsDone: number; openTasks: number; overdueTasks: number };
  links: DashboardLinks;
  partners: PartnersUsage;
};

export type DashboardStats = {
  plannedBuildings?: PlannedBuildings;
  sales: SalesStats;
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

const TILE_LINK =
  "rounded hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

// The headline keeps its own link and each stage gets one, so this tile cannot be a KpiCard: that
// wraps the whole card in a single anchor and anchors do not nest.
// Total big, with the done / overdue / waiting split underneath. Overdue is red and always carries
// its word, so colour is never the only signal.
function PlannedBuildingsCard({ data }: { data: PlannedBuildings }) {
  const t = useT();
  return (
    <Card size="sm">
      <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
        <CardTitle className="text-xs font-medium text-muted-foreground">{t("Planned buildings")}</CardTitle>
        <ClipboardList className="size-4 text-muted-foreground" />
      </CardHeader>
      <CardContent>
        <div className="text-xl font-bold tabular-nums">{t.num(data.total)}</div>
        <p className="mt-1 flex flex-wrap gap-x-3 text-[11px] text-muted-foreground tabular-nums">
          <span>{t("Done: {n}", { n: t.num(data.done) })}</span>
          <span className="text-red-600 dark:text-red-400">{t("Overdue: {n}", { n: t.num(data.overdue) })}</span>
          <span>{t("Waiting: {n}", { n: t.num(data.waiting) })}</span>
        </p>
      </CardContent>
    </Card>
  );
}

function OpenLeadsCard({ total, href, stages }: { total: number; href: string; stages?: OpenLeadsStage[] }) {
  const t = useT();
  const value = t.num(total);
  if (!stages?.length) return <KpiCard label={t("Open leads")} value={value} icon={Users} href={href} />;
  return (
    <Card size="sm" className="col-span-2">
      <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
        <CardTitle className="text-xs font-medium text-muted-foreground">{t("Open leads")}</CardTitle>
        <Users className="size-4 text-muted-foreground" />
      </CardHeader>
      <CardContent>
        <Link href={href} aria-label={t("Open leads: {value}", { value })} className={cn(TILE_LINK, "text-xl font-bold tabular-nums")}>
          {value}
        </Link>
        <ul aria-label={t("Open leads by stage")} className="mt-2 grid grid-cols-1 gap-x-6 gap-y-1 sm:grid-cols-2">
          {stages.map((s) => (
            <li key={s.stageId}>
              <Link href={s.href} className={cn(TILE_LINK, "flex items-baseline justify-between gap-2 text-xs")}>
                {/* Tenant-editable and unbounded in length. */}
                <span className="min-w-0 truncate text-muted-foreground" title={stageName(t, s.name)}>{stageName(t, s.name)}</span>{" "}
                <span className="font-medium tabular-nums">{t.num(s.count)}</span>
              </Link>
            </li>
          ))}
        </ul>
      </CardContent>
    </Card>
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
  const t = useT();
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
        toast.error(t("Failed to load dashboard."));
        return;
      }
      setRangeError(null);
      setStats(await res.json());
    } catch {
      toast.error(t("Failed to load dashboard."));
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
        <KpiGroup title={t("Sales")}>
          <OpenLeadsCard total={stats.sales.openLeads} href={stats.links.openLeads} stages={stats.sales.openLeadsByStage} />
          <KpiCard label={t("Won this period")} value={t.num(stats.sales.wonInPeriod)} icon={Trophy} href={stats.links.won} />
        </KpiGroup>

        <KpiGroup title={t("Activity")}>
          {stats.plannedBuildings && <PlannedBuildingsCard data={stats.plannedBuildings} />}
          <KpiCard label={t("Meetings done")} value={t.num(stats.activity.meetingsDone)} icon={CalendarCheck} href={stats.links.tasks} />
          <KpiCard label={t("Open tasks")} value={t.num(stats.activity.openTasks)} icon={ListTodo} href={stats.links.tasks} />
          <KpiCard
            label={t("Overdue")}
            value={t.num(stats.activity.overdueTasks)}
            icon={AlertTriangle}
            warning
            href={stats.links.tasks}
          />
        </KpiGroup>

        <KpiGroup title={t("Buildings")}>
          <KpiCard
            label={t("Buildings")}
            value={t.num(stats.partners.accounts)}
            icon={Building2}
            // The headline IS the live count, so repeating it here ("N live of M") says the same
            // number twice. The hint's job is the one figure the tile does not already show: how
            // many building records exist in total, demo and churned included.
            hint={t("of {total} total", { total: t.num(stats.partners.allAccounts) })}
            href="/accounts"
          />
          <KpiCard
            label={t("App users (active/total)")}
            value={`${t.num(stats.partners.activeAppUsers)}/${t.num(stats.partners.appUsers)}`}
            icon={Smartphone}
            href="/accounts"
          />
          <KpiCard
            label={t("Users engaged")}
            value={t.num(stats.partners.engagedUsers)}
            icon={UserCheck}
            hint={full ? t("Made a payment this period") : undefined}
            href="/accounts"
          />
          {full && (
            <KpiCard label={t("Payments amount")} value={formatMoney(full.partners.paymentsAmount, { locale: t.locale })} icon={DollarSign} href="/accounts" />
          )}
          <KpiCard
            label={t("App installs")}
            value={t.num(stats.partners.appInstalls)}
            icon={Download}
            hint={t("iOS {ios} / Android {android}", { ios: t.num(stats.partners.installsIos), android: t.num(stats.partners.installsAndroid) })}
            href="/accounts"
          />
        </KpiGroup>

        {full && (
        <KpiGroup title={t("Finance")}>
          {/* Each cash card exists only when the service supplied the figure; /settlements refuses
              members, so the link goes with the card. No placeholder card for a hidden value. */}
          {full.finance.collected !== undefined && (
            <KpiCard
              label={t("Collected (Qonshu-held)")}
              value={formatMoney(full.finance.collected, { locale: t.locale })}
              icon={ArrowDownCircle}
              hint={
                full.finance.selfCollected !== undefined && full.finance.selfCollected > 0
                  ? t("Excludes {amount} collected by self-collecting buildings (separate; do not add)", { amount: formatMoney(full.finance.selfCollected, { locale: t.locale }) })
                  : undefined
              }
              href="/settlements"
            />
          )}
          {full.finance.transferred !== undefined && (
            <KpiCard label={t("Transferred")} value={formatMoney(full.finance.transferred, { locale: t.locale })} icon={ArrowUpCircle} href="/settlements" />
          )}
          {full.finance.owed !== undefined && (
            <KpiCard label={t("Owed")} value={formatMoney(full.finance.owed, { locale: t.locale })} icon={Landmark} emphasize href="/settlements" />
          )}
          <KpiCard
            label={t("Service fees outstanding")}
            value={formatMoney(full.finance.serviceFeesOutstanding, { locale: t.locale })}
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
