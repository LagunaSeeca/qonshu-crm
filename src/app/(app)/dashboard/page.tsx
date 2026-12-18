import { Suspense } from "react";
import { redirect } from "next/navigation";
import { getSessionUser } from "@/lib/auth/session";
import { can, isAdmin } from "@/lib/auth/guards";
import { prisma } from "@/db/client";
import { getDashboardStats } from "@/lib/tenant/dashboard";
import { countOverdueMeetings, getUpcomingMeetings } from "@/lib/tenant/work";
import { leadScopeWhere } from "@/lib/tenant/scope";
import { resolvePeriod } from "@/lib/reports/period";
import { getT } from "@/lib/i18n/server";
import { PageHeader } from "@/components/PageHeader";
import { Skeleton } from "@/components/ui/skeleton";
import { DeliverablesSection } from "@/components/okr/DeliverablesSection";
import { DashboardView } from "./DashboardView";
import type { UpcomingMeetingsData } from "./UpcomingMeetings";

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
// Fetch a little past the 6 rows shown so "+N more this week" has a real count.
const FETCH_LIMIT = 30;

export default async function Dashboard() {
  const user = await getSessionUser();
  if (!user) redirect("/login");

  const t = await getT();
  const period = resolvePeriod({ type: "MONTH" });
  const now = new Date();
  const wantPanel = user.role !== "PARTNER_VIEWER";

  // Parallel with the stats and NOT inside getDashboardStats (reports.ts reuses that). A failure
  // here degrades to the panel's own error state and must never block the KPIs.
  const [stats, meetings, overdueMeetings] = await Promise.all([
    getDashboardStats(prisma, user, { from: period.from, to: period.to }, { readScope: true }),
    wantPanel
      ? getUpcomingMeetings(prisma, user, { limit: FETCH_LIMIT }).catch(() => null)
      : Promise.resolve(null),
    // The panel's own number: overdue MEETINGS, not the overdue-tasks KPI beside it. A failure
    // here costs the badge, never the panel or the KPIs.
    wantPanel ? countOverdueMeetings(prisma, user, now).catch(() => 0) : Promise.resolve(0),
  ]);

  let upcoming: UpcomingMeetingsData | null = null;
  if (wantPanel) {
    if (meetings === null) {
      upcoming = { meetings: [], overdue: 0, hasLeads: true, showOwner: false, failed: true, now };
    } else {
      const inWeek = meetings.filter((m) => !m.dueDate || m.dueDate.getTime() < now.getTime() + WEEK_MS);
      // Only needed for the empty-state primary action; one indexed row read, empty case only.
      let hasLeads = true;
      if (inWeek.length === 0) {
        hasLeads =
          (await prisma.lead.findFirst({ where: leadScopeWhere(user), select: { id: true } }).catch(() => ({ id: "" }))) !== null;
      }
      upcoming = {
        meetings: inWeek,
        overdue: overdueMeetings,
        hasLeads,
        showOwner: isAdmin(user),
        now,
      };
    }
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title={t("Dashboard")}
        subtitle={t("Overview of your sales pipeline, activity, buildings and finances")}
      />

      {/* Streams in on its own: live partner figures never hold up the rest of the page. */}
      {can(user, "view_okrs") && (
        <Suspense fallback={<Skeleton className="h-72 w-full" />}>
          <DeliverablesSection user={user} />
        </Suspense>
      )}

      <DashboardView initialStats={stats} initialPeriod="MONTH" upcoming={upcoming} />
    </div>
  );
}
