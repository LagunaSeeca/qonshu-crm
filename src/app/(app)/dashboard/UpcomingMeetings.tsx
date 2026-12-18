import Link from "next/link";
import { CalendarClock, AlertTriangle } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { BAKU_TIME_ZONE, bakuToday, fmtBaku } from "@/lib/baku-time";
import { useT } from "@/lib/i18n/client";
import { dayName, monthName, type Translator } from "@/lib/i18n/core";
import { cn } from "@/lib/utils";

/**
 * Mirrors getUpcomingMeetings' UpcomingMeeting. `ownerName` is the row's owner, rendered for an
 * admin's list (a member's list is all their own, so the column would repeat one name); it stays
 * optional so a caller that cannot resolve a name simply shows none.
 */
export type UpcomingMeetingRow = {
  id: string;
  title: string;
  startAt: Date | null;
  dueDate: Date | null;
  parentType: "LEAD" | "ACCOUNT" | "NONE";
  parentId: string | null;
  parentTitle: string | null;
  ownerName?: string | null;
};

export type UpcomingMeetingsData = {
  /** Already limited to the next 7 days, soonest first. */
  meetings: UpcomingMeetingRow[];
  overdue: number;
  hasLeads: boolean;
  /** Team admin / super admin only: members see their own list, so no name column. */
  showOwner: boolean;
  failed?: boolean;
  /** Server clock, so SSR and hydration agree on "today". */
  now: Date;
};

const MAX_ROWS = 6;
const DAY_MS = 24 * 60 * 60 * 1000;

function dayLabel(key: string, instant: Date, now: Date, t: Translator) {
  let long: string;
  if (t.locale === "az") {
    // Baku-local calendar date, spelled out: Intl's Azerbaijani data is not shipped everywhere.
    const d = new Date(`${key}T00:00:00Z`);
    long = `${dayName(d.getUTCDay(), t.locale, "short")}, ${d.getUTCDate()} ${monthName(d.getUTCMonth(), t.locale, "short")}`;
  } else {
    long = new Intl.DateTimeFormat("en-GB", {
      timeZone: BAKU_TIME_ZONE,
      weekday: "short",
      day: "numeric",
      month: "short",
    }).format(instant);
  }
  if (key === bakuToday(now)) return `${t("Today")} · ${long}`;
  if (key === bakuToday(new Date(now.getTime() + DAY_MS))) return `${t("Tomorrow")} · ${long}`;
  return long;
}

function windowLabel(m: UpcomingMeetingRow) {
  const end = m.dueDate ? fmtBaku(m.dueDate, "time") : null;
  if (m.startAt) {
    const start = fmtBaku(m.startAt, "time");
    return end && end !== start ? `${start}-${end}` : start;
  }
  return end ?? "";
}

/** The Tasks page for the same seven days the panel covers: today through the day a week ahead, in Baku dates. */
export function weekAheadHref(now: Date): string {
  const from = bakuToday(now);
  const to = bakuToday(new Date(now.getTime() + 7 * DAY_MS));
  return `/work?view=tasks&range=custom&from=${from}&to=${to}`;
}

function PanelShell({ children, subtitle = true, now }: { children: React.ReactNode; subtitle?: boolean; now: Date }) {
  const t = useT();
  return (
    <section aria-label={t("Upcoming meetings")}>
      <Card>
        <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
          <CardTitle className="flex items-center gap-2 text-sm font-semibold">
            <CalendarClock className="size-4 text-muted-foreground" aria-hidden />
            {t("Upcoming meetings")}
          </CardTitle>
          <div className="flex items-center gap-3 text-xs text-muted-foreground">
            {subtitle && <span>{t("Next 7 days · Baku time")}</span>}
            <Link href={weekAheadHref(now)} className="font-medium text-foreground underline-offset-4 hover:underline">
              {t("View all in My Work")}
            </Link>
          </div>
        </CardHeader>
        <CardContent>{children}</CardContent>
      </Card>
    </section>
  );
}

export function UpcomingMeetings({ data }: { data: UpcomingMeetingsData }) {
  const t = useT();
  const { meetings, overdue, hasLeads, showOwner, failed, now } = data;

  if (failed) {
    return (
      <PanelShell subtitle={false} now={now}>
        <p className="text-sm text-muted-foreground">
          {t("Couldn't load upcoming meetings.")}{" "}
          <Link href="/dashboard" className="font-medium text-foreground underline underline-offset-4">
            {t("Retry")}
          </Link>
        </p>
      </PanelShell>
    );
  }

  const overdueLine =
    overdue > 0 ? (
      <Link href="/work?view=tasks&range=all&status=open" className="mb-3 inline-flex rounded-4xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
        <Badge
          variant="outline"
          className="text-amber-700 border-amber-300 bg-amber-50 dark:text-amber-400 dark:border-amber-700 dark:bg-amber-950 font-medium"
        >
          <AlertTriangle aria-hidden />
          {/* "meetings", said out loud: this counts overdue MEETINGS only, not the overdue-tasks
              KPI beside it, and the two numbers differ. */}
          {t.n(overdue, "{count} overdue meeting", "{count} overdue meetings")}
        </Badge>
      </Link>
    ) : null;

  if (meetings.length === 0) {
    return (
      <PanelShell now={now}>
        {overdueLine}
        <div className="flex flex-col items-center gap-2 py-6 text-center">
          <CalendarClock className="size-8 opacity-40" aria-hidden />
          <p className="text-sm font-medium">{t("No meetings in the next 7 days")}</p>
          <p className="max-w-sm text-sm text-muted-foreground">
            {t("Plan a meeting from a lead or a building, and it will show here for you and your team.")}
          </p>
          <div className="mt-2 flex items-center gap-2">
            {hasLeads ? (
              <Link href="/work?plan=1" className={buttonVariants({ size: "sm" })}>
                {t("Plan a meeting")}
              </Link>
            ) : (
              <Link href="/crm/list#new" className={buttonVariants({ size: "sm" })}>
                {t("Add your first lead")}
              </Link>
            )}
            <Link href="/crm" className={cn(buttonVariants({ variant: "ghost", size: "sm" }), "text-muted-foreground")}>
              {t("Open CRM")}
            </Link>
          </div>
        </div>
      </PanelShell>
    );
  }

  const shown = meetings.slice(0, MAX_ROWS);
  const more = meetings.length - shown.length;
  const groups: { key: string; label: string; rows: UpcomingMeetingRow[] }[] = [];
  for (const m of shown) {
    const instant = new Date((m.startAt ?? m.dueDate) as Date);
    const key = bakuToday(instant);
    let g = groups[groups.length - 1];
    if (!g || g.key !== key) {
      g = { key, label: dayLabel(key, instant, now, t), rows: [] };
      groups.push(g);
    }
    g.rows.push(m);
  }

  return (
    <PanelShell now={now}>
      {overdueLine}
      <div className="space-y-4">
        {groups.map((g) => (
          <div key={g.key}>
            <h3 className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">{g.label}</h3>
            <ul className="divide-y">
              {g.rows.map((m, i) => {
                const time = windowLabel(m);
                const showTime = i === 0 || windowLabel(g.rows[i - 1]) !== time;
                const href =
                  m.parentType === "LEAD" && m.parentId
                    ? `/crm/${m.parentId}`
                    : m.parentType === "ACCOUNT" && m.parentId
                      ? `/accounts/${m.parentId}`
                      : null;
                const body = (
                  <>
                    <span className="w-24 shrink-0 tabular-nums text-muted-foreground">{showTime ? time : ""}</span>
                    <span className="min-w-0 flex-1 truncate font-medium">{m.title}</span>
                    <span className="hidden min-w-0 max-w-[12rem] shrink-0 truncate text-muted-foreground sm:block">
                      {m.parentType === "LEAD" ? t("Lead: {title}", { title: m.parentTitle ?? "" }) : (m.parentTitle ?? "")}
                    </span>
                    {showOwner && m.ownerName && (
                      <span className="hidden w-28 shrink-0 truncate text-muted-foreground md:block">{m.ownerName}</span>
                    )}
                  </>
                );
                const rowCls = "flex items-center gap-3 py-1.5 text-sm";
                return (
                  <li key={m.id}>
                    {href ? (
                      <Link
                        href={href}
                        className={cn(rowCls, "rounded-md hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring")}
                      >
                        {body}
                      </Link>
                    ) : (
                      <div className={cn(rowCls, "text-muted-foreground")}>{body}</div>
                    )}
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </div>
      {more > 0 && (
        <Link href={weekAheadHref(now)} className="mt-3 inline-block text-xs font-medium text-muted-foreground underline-offset-4 hover:underline">
          {t("+ {more} more this week", { more })}
        </Link>
      )}
    </PanelShell>
  );
}
