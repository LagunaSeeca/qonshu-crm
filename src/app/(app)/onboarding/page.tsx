import { Suspense } from "react";
import { redirect } from "next/navigation";
import { getSessionUser } from "@/lib/auth/session";
import { can } from "@/lib/auth/guards";
import { prisma } from "@/db/client";
import { listOnboardingQueue } from "@/lib/tenant/onboarding";
import { getT } from "@/lib/i18n/server";
import { PageHeader } from "@/components/PageHeader";
import { FilterBar } from "@/components/FilterBar";
import {
  OnboardingQueueView,
  QUEUE_STATUS_OPTIONS,
  filterAndSortQueue,
  parseQueueStatus,
} from "./OnboardingQueueView";

type Sp = Record<string, string | string[] | undefined>;
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

export default async function OnboardingQueuePage({ searchParams }: { searchParams: Promise<Sp> }) {
  const user = await getSessionUser();
  if (!user) redirect("/login");
  // NOT /dashboard: an ONBOARDING user cannot load it (it throws), which would turn a denial into a 500.
  if (!can(user, "manage_onboarding")) redirect("/accounts");

  const t = await getT();
  const sp = await searchParams;
  const q = first(sp.q)?.trim() || undefined;
  const status = parseQueueStatus(first(sp.status));
  const isSuper = user.role === "SUPER_ADMIN";

  // "Mine only" goes to the service so overdue/next-step are also computed over my steps.
  const all = await listOnboardingQueue(prisma, user, { mine: status === "mine" });
  const teams = isSuper ? [...new Set(all.map((r) => r.teamName))].sort((a, b) => a.localeCompare(b)) : undefined;
  const rawTeam = first(sp.team);
  const team = isSuper && rawTeam && teams?.includes(rawTeam) ? rawTeam : undefined;
  const rows = filterAndSortQueue(all, { q, status, team });

  const teamHref = (name: string | null) => {
    const p = new URLSearchParams();
    if (q) p.set("q", q);
    if (status !== "all") p.set("status", status);
    if (name) p.set("team", name);
    const s = p.toString();
    return s ? `/onboarding?${s}` : "/onboarding";
  };

  return (
    <div className="space-y-6">
      <PageHeader title={t("Onboarding")} subtitle={t("Every building mid-onboarding, most neglected first")} />
      <Suspense fallback={null}>
        <FilterBar
          showPeriod={false}
          showSearch
          statusOptions={QUEUE_STATUS_OPTIONS.map((o) => ({ value: o.value, label: t(o.label) }))}
          statusLabel={t("Queue filter")}
        />
      </Suspense>
      <OnboardingQueueView
        t={t}
        rows={rows}
        filtered={Boolean(q || team || status !== "all")}
        teams={teams}
        activeTeam={team}
        teamHref={teamHref}
      />
    </div>
  );
}
