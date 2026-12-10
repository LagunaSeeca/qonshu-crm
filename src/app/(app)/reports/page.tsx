import { redirect } from "next/navigation";
import { getSessionUser } from "@/lib/auth/session";
import { prisma } from "@/db/client";
import { listAccounts } from "@/lib/tenant/accounts";
import { getReport } from "@/lib/tenant/reports";
import { resolvePeriod } from "@/lib/reports/period";
import { getT } from "@/lib/i18n/server";
import { PageHeader } from "@/components/PageHeader";
import { ReportView } from "./ReportView";

export default async function ReportsPage() {
  const user = await getSessionUser();
  if (!user) redirect("/login");

  const t = await getT();
  const period = resolvePeriod({ type: "MONTH" });

  const [accounts, report] = await Promise.all([
    listAccounts(prisma, user),
    getReport(prisma, user, { range: { from: period.from, to: period.to }, label: period.label }),
  ]);

  return (
    <div className="space-y-6">
      <PageHeader
        title={t("Reports")}
        subtitle={t("Company-wide or per-building performance, with CSV export")}
      />

      <ReportView
        accounts={accounts.map((a) => ({ id: a.id, name: a.name }))}
        initialReport={report}
      />
    </div>
  );
}
