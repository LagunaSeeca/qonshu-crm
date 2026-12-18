import { redirect } from "next/navigation";
import Link from "next/link";
import { prisma } from "@/db/client";
import { getSessionUser } from "@/lib/auth/session";
import { getWorkBoard } from "@/lib/tenant/work-board";
import { listLeads } from "@/lib/tenant/leads";
import { listAccounts } from "@/lib/tenant/accounts";
import { listProspects } from "@/lib/tenant/prospects";
import { listPlans } from "@/lib/tenant/prospect-plans";
import { loadOwnerOptions, loadTeams } from "../_lib/pickers";
import { PageHeader } from "@/components/PageHeader";
import { getT } from "@/lib/i18n/server";
import { fmtBaku } from "@/lib/baku-time";
import { Badge } from "@/components/ui/badge";
import { Building2 } from "lucide-react";
import type { WorkBoard } from "@/lib/work-board-types";
import { toClientRow } from "./buildings/adapt";
import { BuildingsTab } from "./buildings/BuildingsTab";
import { parseFilters as parseBuildingFilters } from "./buildings/filters";
import { PlanBuildings } from "./buildings/PlanBuildings";
import { areaOptions, dueSoonRows, isRowOverdue, overdueCount } from "./buildings/types";
import { applyFilters, itemsOfType, knownPeople, outsideCounts, parseFilters, parseView, peopleOptions } from "./board";
import { rangeWindow } from "./range";
import { NewPlanDialog } from "./NewPlanDialog";
import { PersonColumns } from "./PersonColumns";
import { StatusColumns } from "./StatusColumns";
import { TaskDialog } from "./TaskDialog";
import { WorkFilterBar, OutsideNote } from "./WorkFilterBar";
import { WorkTabs } from "./WorkTabs";

const EMPTY_BOARD: WorkBoard = { items: [], people: [], outside: [] };

export default async function WorkPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const user = await getSessionUser();
  if (!user) redirect("/login");
  const t = await getT();

  const sp = await searchParams;
  const view = parseView(sp);
  const isAdminUser = user.role === "COMPANY_ADMIN" || user.role === "SUPER_ADMIN";
  const parsed = parseFilters(sp);

  const now = new Date();
  const nowIso = now.toISOString();
  const onBuildings = view === "buildings";

  const teams = await loadTeams(user);
  const [board, leads, accounts, assignable, prospectGroups, plans] = await Promise.all([
    onBuildings ? EMPTY_BOARD : getWorkBoard(prisma, user, rangeWindow(parsed.range, nowIso, parsed.custom)),
    listLeads(prisma, user),
    listAccounts(prisma, user),
    loadOwnerOptions(user, teams),
    // Promoted rows included: the Status filter and the counts are resolved on the client.
    listProspects(prisma, user, { includePromoted: true }),
    listPlans(prisma, user),
  ]);

  const service = prospectGroups.flatMap((g) => g.prospects);
  // The register's outreach history, read only when the register is on screen. The ids come from
  // the scoped read above, so this cannot reach a row the caller may not see.
  const attempts =
    onBuildings && service.length
      ? await prisma.prospectAttempt.findMany({
          where: { prospectId: { in: service.map((r) => r.id) } },
          orderBy: [{ occurredAt: "desc" }, { createdAt: "desc" }],
          select: { id: true, prospectId: true, channel: true, outcome: true, note: true, occurredAt: true },
        })
      : [];
  const byProspect = new Map<string, typeof attempts>();
  for (const a of attempts) {
    const list = byProspect.get(a.prospectId) ?? [];
    list.push(a);
    byProspect.set(a.prospectId, list);
  }
  const buildingRows = service.map((r) => toClientRow(r, byProspect.get(r.id) ?? []));
  const overdueBuildings = overdueCount(buildingRows, nowIso);
  const areas = areaOptions(buildingRows);

  const leadOptions = leads.map((l) => ({ id: l.id, title: l.companyName ?? l.title }));
  const accountOptions = accounts.map((a) => ({ id: a.id, name: a.name }));
  const owners = assignable.map((o) => ({ id: o.id, name: o.name }));
  // The owner sees several teams, so a bare name can be ambiguous: add the team.
  const taskPeople = assignable.map((m) => ({
    id: m.id,
    name: user.role === "SUPER_ADMIN" && m.teamName ? `${m.name} (${m.teamName})` : m.name,
  }));

  // Only an admin may look at other people's work (the server narrows a member to their own too),
  // and an id the board does not know is not a person: it would only invent an empty column.
  const filters = { ...parsed, person: isAdminUser && !onBuildings ? knownPeople(parsed.person, board.people) : [] };
  const shown = applyFilters(board.items, filters);
  const outsideTypes = view === "plans" ? (["PLAN"] as const) : view === "tasks" ? (["TASK", "MEETING"] as const) : (["TASK", "MEETING", "PLAN"] as const);
  const outside = outsideCounts(board.outside, filters, outsideTypes);
  const dueSoon = dueSoonRows(buildingRows, nowIso);
  const peopleList = peopleOptions(board, user.id);

  const newPlan = <NewPlanDialog areaOptions={areas} owners={owners} role={user.role} openOnMount={sp.new === "plan"} />;
  // `?plan=1` is the old "Plan" dialog (a meeting on a lead or building): it opens the meeting form.
  const addTask = (
    <TaskDialog
      leads={leadOptions}
      accounts={accountOptions}
      people={taskPeople}
      meId={user.id}
      role={user.role}
      openOnMount={sp.plan === "1" || sp.new === "task"}
      initialKind={sp.plan === "1" ? "MEETING" : "TASK"}
    />
  );

  const action =
    view === "buildings" ? (
      // Every one of these is load-bearing. Rendered bare, the dialog has no plans to pick, no area
      // suggestions, and no owners, which a SUPER_ADMIN must choose.
      <PlanBuildings
        plans={plans.map((p) => ({
          id: p.id,
          name: p.name,
          areaName: p.areaName ?? undefined,
          endDate: p.endDate ? p.endDate.toISOString() : undefined,
        }))}
        areaOptions={areas}
        owners={owners}
        role={user.role}
      />
    ) : view === "plans" ? (
      newPlan
    ) : view === "tasks" ? (
      addTask
    ) : (
      <div className="flex flex-wrap items-center gap-2">
        {newPlan}
        {addTask}
      </div>
    );

  const empty = (message: string) => (
    <p className="rounded-lg border border-dashed border-border py-12 text-center text-sm text-muted-foreground">{message}</p>
  );

  return (
    <div className="space-y-5">
      <PageHeader
        title={t("My Work")}
        subtitle={t("Plans, tasks and meetings for you and your team, by person and by status")}
        action={action}
      />

      <WorkTabs view={view} filters={filters} overdueBuildings={overdueBuildings} />

      {view === "buildings" ? (
        <BuildingsTab
          rows={buildingRows}
          showOwner={isAdminUser}
          plans={plans.map((p) => ({ id: p.id, name: p.name }))}
          nowIso={nowIso}
          initialFilters={parseBuildingFilters(sp)}
        />
      ) : (
        <>
          <WorkFilterBar view={view} filters={filters} people={isAdminUser ? peopleList : undefined} />
          <OutsideNote view={view} filters={filters} outside={outside} />

          {view === "board" &&
            (isAdminUser ? (
              <PersonColumns items={shown} people={board.people} picked={filters.person} assignable={taskPeople} />
            ) : shown.length === 0 ? (
              empty(t("Nothing to do in these dates."))
            ) : (
              // A member sees only their own work: one narrow column would waste the page.
              <StatusColumns items={shown} />
            ))}

          {view === "plans" && (
            <>
              <Link
                href="/work?view=buildings"
                className="inline-block rounded text-sm font-medium text-sky-700 underline-offset-2 hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none dark:text-sky-400"
              >
                {t("Open the buildings register to log outreach or move a building to Contacted")}
              </Link>
              {dueSoon.length > 0 && (
                <section aria-label={t("Buildings to contact")} className="rounded-lg border border-border bg-card p-3">
                  <div className="mb-1 flex items-center gap-2">
                    <Building2 className="size-4 text-muted-foreground" aria-hidden />
                    <h2 className="text-sm font-semibold">{t("Buildings to contact")}</h2>
                    <Link
                      href="/work?view=buildings&due=overdue"
                      className="ml-auto rounded text-sm text-sky-700 hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none dark:text-sky-400"
                    >
                      {t("View all")}
                    </Link>
                  </div>
                  <ul className="divide-y divide-border">
                    {dueSoon.slice(0, 5).map((r) => (
                      <li key={r.id} className="flex items-center gap-3 py-1.5 text-sm">
                        <span className="min-w-0 flex-1 truncate font-medium">{r.buildingName}</span>
                        <span className="hidden text-muted-foreground sm:inline">{r.area || t("No area")}</span>
                        <span className="text-muted-foreground">{r.dueDate ? fmtBaku(r.dueDate, "date", t.locale) : ""}</span>
                        {isRowOverdue(r, nowIso) && (
                          <Badge variant="outline" className="border-amber-300 bg-amber-50 text-xs font-medium text-amber-700 dark:border-amber-700 dark:bg-amber-950 dark:text-amber-400">
                            {t("Overdue")}
                          </Badge>
                        )}
                      </li>
                    ))}
                  </ul>
                </section>
              )}
              {itemsOfType(shown, ["PLAN"]).length === 0 ? (
                empty(t("No plans in these dates. Create one with New plan."))
              ) : (
                <StatusColumns items={itemsOfType(shown, ["PLAN"])} />
              )}
            </>
          )}

          {view === "tasks" &&
            (itemsOfType(shown, ["TASK", "MEETING"]).length === 0 ? (
              empty(t("No tasks or meetings in these dates. Add one with Add task."))
            ) : (
              <StatusColumns items={itemsOfType(shown, ["TASK", "MEETING"])} people={isAdminUser ? taskPeople : undefined} />
            ))}
        </>
      )}
    </div>
  );
}
