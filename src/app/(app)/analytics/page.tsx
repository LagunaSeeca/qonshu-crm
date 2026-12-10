import { Suspense } from "react";
import { redirect } from "next/navigation";
import { getSessionUser } from "@/lib/auth/session";
import { prisma } from "@/db/client";
import { getCompanyAnalytics } from "@/lib/tenant/company-analytics";
import { listAccountsForView } from "@/lib/tenant/accounts";
import { resolvePeriod } from "@/lib/reports/period";
import { Skeleton } from "@/components/ui/skeleton";
import { OkrBoardSection } from "@/components/okr/OkrBoardSection";
import { AnalyticsView } from "./AnalyticsView";

export default async function AnalyticsPage() {
  const user = await getSessionUser();
  if (!user) redirect("/login");

  const period = resolvePeriod({ type: "MONTH" });
  const isPartner = user.role === "PARTNER_VIEWER";

  const [data, accounts] = await Promise.all([
    getCompanyAnalytics(prisma, user, { from: period.from, to: period.to }, { readScope: true }),
    // Partner logins are locked to their own account server-side already — the filter is
    // hidden for them, so there's no need to fetch the full partner list.
    isPartner ? Promise.resolve([]) : listAccountsForView(prisma, user),
  ]);

  return (
    <div className="space-y-6">
    <AnalyticsView
      initialData={data}
      initialPeriod="MONTH"
      accounts={isPartner ? [] : accounts.map((a) => ({ id: a.id, name: a.name }))}
      showCompanyFilter={!isPartner}
      isPartner={isPartner}
    />
      {/* Streams in on its own: a slow or failing board never delays or blanks the analytics above. */}
      <Suspense fallback={<Skeleton className="h-40 w-full" />}>
        <OkrBoardSection user={user} />
      </Suspense>
    </div>
  );
}
