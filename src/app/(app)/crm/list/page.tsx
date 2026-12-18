import { redirect } from "next/navigation";
import Link from "next/link";
import { getSessionUser } from "@/lib/auth/session";
import { prisma } from "@/db/client";
import { listLeadCards } from "@/lib/tenant/leads";
import { loadOwnerOptions, loadOwnStages, loadStagesByTeam, loadTeams } from "../../_lib/pickers";
import { CrmTeamSwitcher, MineChip } from "../CrmFilters";
import {
  CRM_STATUSES, crmTeamOptions, loadCrmStages, resolveListMineOnly, resolveListTeam, resolveStatus,
} from "../_lib/crm-view";
import { resolveWonWindow } from "@/lib/reports/period";
import { LeadCreate } from "../LeadCreate";
import { listTeamColleagues } from "@/lib/tenant/lead-assignments";
import { LeadTable, type LeadRow } from "../LeadTable";
import { Input } from "@/components/ui/input";
import { PageHeader } from "@/components/PageHeader";
import { getT } from "@/lib/i18n/server";
import { LayoutGrid, List } from "lucide-react";

export default async function CrmListPage({ searchParams }: { searchParams: Promise<{ q?: string; stageId?: string; status?: string; mine?: string; teamId?: string; wonFrom?: string; wonTo?: string }> }) {
  const user = await getSessionUser();
  if (!user) redirect("/login");
  const sp = await searchParams;
  const t = await getT();
  const isSuper = user.role === "SUPER_ADMIN";
  const teams = await loadTeams(user);
  // STAGES FOR NAMING ROWS come from loadCrmStages, which spans every team: the CRM read is
  // company-wide, so a member's list holds other teams' leads and a stage map built from their own
  // team alone printed raw ids in the Stage column. Rows show the plain stage name (the Team
  // column says whose pipeline it is, and LeadTable colours Won/Lost by name); only the stage
  // FILTER needs a "Team · Stage" label to tell same-named stages apart.
  const crmStages = await loadCrmStages(user);
  const crmTeams = crmTeamOptions(crmStages, user);

  // THE URL IS THE FILTER. The dashboard links here with status=open (and mine=1 / teamId=<id>), so
  // the list shows the same leads the dashboard counted — and every one of them can be widened
  // from the controls below. No param means the widest answer.
  const status = resolveStatus(sp.status);
  const mineOnly = resolveListMineOnly(sp.mine);
  const teamId = resolveListTeam(sp.teamId, crmTeams);
  // THE PERIOD BEHIND "Won this period". The dashboard tile counts `wonAt` inside the selected
  // window; without it the page the tile opened had no date filter at all, so a tile reading 3
  // opened a list of every lead ever won. Inclusive Baku calendar days in, half-open instants out
  // — see resolveWonWindow. Absent or malformed means no date filter, like every other control.
  const won = resolveWonWindow(sp.wonFrom, sp.wonTo);

  // The owner has no team, so their create form's stage list spans every team; everyone else has
  // exactly their own pipeline.
  const [stagesByTeam, ownStages, owners, leads, colleagues] = await Promise.all([
    isSuper ? loadStagesByTeam(user, teams) : Promise.resolve(undefined),
    isSuper ? Promise.resolve([]) : loadOwnStages(user),
    loadOwnerOptions(user, teams, { includeSuperAdmins: true }),
    listLeadCards(prisma, user, { q: sp.q, stageId: sp.stageId, status, mine: mineOnly, teamId, wonFrom: won?.from, wonTo: won?.to }),
    listTeamColleagues(prisma, user),
  ]);

  const stageLabel = (s: { name: string; teamName: string }) =>
    crmTeams.length > 1 ? `${s.teamName} · ${t.dyn(s.name)}` : t.dyn(s.name);
  const stageOrder = Object.fromEntries(crmStages.map((s) => [s.id, s.order]));
  const stageMap = Object.fromEntries(crmStages.map((s) => [s.id, s.name]));
  // The stage filter follows the team filter, so it never offers a stage the team filter hides.
  const stages = crmStages
    .filter((s) => teamId === "all" || s.teamId === teamId)
    .map((s) => ({ id: s.id, name: stageLabel(s) }));

  const rows: LeadRow[] = leads.map((l) => ({
    id: l.id,
    title: l.title,
    contactName: l.contactName,
    phone: l.phone,
    stageName: stageMap[l.stageId] ?? l.stageId,
    stageOrder: stageOrder[l.stageId],
    priority: l.priority,
    ownerName: l.ownerName,
    assignees: l.assignees,
    canDelete: l.canDelete,
    // Passed through as-is: the key is ABSENT for a colleague's lead, and LeadTable renders that
    // as "—". Never coerced to "".
    lastNote: l.lastNote,
    lastActivityAt: l.lastActivityAt,
    nextDate: l.nextDate,
  }));

  return (
    <div className="space-y-6">
      <PageHeader title={t("Sales CRM")} subtitle={t("All leads in your pipeline")} />

      {/* Toolbar */}
      <div className="flex flex-wrap items-center gap-3">
        {/* View toggle */}
        <div className="flex items-center rounded-md border border-border bg-background overflow-hidden">
          <Link
            href="/crm"
            className="flex items-center gap-1.5 px-3 py-1.5 text-sm text-muted-foreground hover:text-foreground hover:bg-muted/50 transition-colors duration-150"
          >
            <LayoutGrid className="h-3.5 w-3.5" />
            {t("Board")}
          </Link>
          <span className="flex items-center gap-1.5 px-3 py-1.5 text-sm font-medium bg-primary text-primary-foreground">
            <List className="h-3.5 w-3.5" />
            {t("List")}
          </span>
        </div>

        <MineChip
          mineOnly={mineOnly}
          teamId={teamId}
          pathname="/crm/list"
          query={{ q: sp.q, stageId: sp.stageId, status }}
        />
        <CrmTeamSwitcher
          teams={crmTeams}
          value={teamId}
          myTeamId={user.teamId}
          includeAll
          mineOnly={mineOnly}
          pathname="/crm/list"
          // No stageId: switching team can hide the stage that was picked.
          query={{ q: sp.q, status }}
        />

        {/* Filters form. The URL-held filters ride along as hidden inputs so searching does not
            silently reset them. */}
        <form method="GET" className="flex flex-wrap items-center gap-2 flex-1">
          <input type="hidden" name="teamId" value={teamId} />
          {mineOnly && <input type="hidden" name="mine" value="1" />}
          <select
            name="status"
            aria-label={t("Filter by status")}
            defaultValue={status}
            className="h-8 rounded-md border border-input bg-background px-2.5 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-ring transition-colors duration-150 cursor-pointer"
          >
            {CRM_STATUSES.map((st) => (
              <option key={st.value} value={st.value}>{t(st.label)}</option>
            ))}
          </select>
          <Input
            name="q"
            aria-label={t("Search leads")}
            defaultValue={sp.q ?? ""}
            placeholder={t("Search leads...")}
            className="h-8 text-sm max-w-xs"
          />
          <select
            name="stageId"
            aria-label={t("Filter by stage")}
            defaultValue={sp.stageId ?? ""}
            className="h-8 rounded-md border border-input bg-background px-2.5 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-ring transition-colors duration-150 cursor-pointer"
          >
            <option value="">{t("All stages")}</option>
            {stages.map((s) => (
              <option key={s.id} value={s.id}>{s.name}</option>
            ))}
          </select>
          <button
            type="submit"
            className="h-8 px-3 rounded-md border border-input bg-muted text-sm font-medium hover:bg-muted/70 transition-colors duration-150 cursor-pointer focus:outline-none focus:ring-2 focus:ring-ring"
          >
            {t("Filter")}
          </button>
        </form>

        {/* New Lead button */}
        <div className="ml-auto">
          <LeadCreate
            stages={ownStages}
            stagesByTeam={stagesByTeam}
            owners={owners}
            colleagues={colleagues}
            teams={teams}
            currentUserId={user.id}
            role={user.role}
          />
        </div>
      </div>

      {/* Table */}
      <LeadTable rows={rows} />
    </div>
  );
}
