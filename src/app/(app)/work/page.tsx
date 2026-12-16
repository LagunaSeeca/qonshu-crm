import { redirect } from "next/navigation";
import Link from "next/link";
import { ListTodo, CalendarCheck, MessageSquare, Calendar as CalendarIcon, CheckCircle2, Building2 } from "lucide-react";
import { getSessionUser } from "@/lib/auth/session";
import { prisma } from "@/db/client";
import { getMyWork, getMyPlanned, getOpenWork } from "@/lib/tenant/work";
import { listLeads } from "@/lib/tenant/leads";
import { listAccounts } from "@/lib/tenant/accounts";
import { listProspects } from "@/lib/tenant/prospects";
import { listPlans } from "@/lib/tenant/prospect-plans";
import { loadOwnerOptions, loadTeams } from "../_lib/pickers";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { PageHeader } from "@/components/PageHeader";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { AddTask } from "./AddTask";
import { PlanEntry } from "./PlanEntry";
import { PlannedCard } from "./PlannedCard";
import { fmtBaku, isOverdue } from "@/lib/baku-time";
import { getT } from "@/lib/i18n/server";
import { toClientRow } from "./buildings/adapt";
import { BuildingsTab } from "./buildings/BuildingsTab";
import { parseFilters } from "./buildings/filters";
import { PlanBuildings } from "./buildings/PlanBuildings";
import { WorkTabs } from "./buildings/WorkTabs";
import { RangeEmpty, RangeFilter, WhoToggle } from "./RangeFilter";
import { countLabel, filterMeetings, filterOpenWork, parseCustomDates, parseRange, parseWho } from "./range";
import { areaOptions, dueSoonRows, isRowOverdue, overdueCount } from "./buildings/types";

// `"LEAD" | "ACCOUNT"` ON PURPOSE, not WorkTaskParentType: a "NONE" row has no parent and no
// `/crm/null` to point at, so the type refuses to build a link for it and each caller has to
// decide what to render instead.
function parentHref(parentType: "LEAD" | "ACCOUNT", parentId: string) {
  return parentType === "LEAD" ? `/crm/${parentId}` : `/accounts/${parentId}`;
}

export default async function WorkPage({
  // `?plan=1` opens the Plan dialog on arrival — the Dashboard's empty state links here with it.
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const user = await getSessionUser();
  if (!user) redirect("/login");
  const t = await getT();

  const sp = await searchParams;
  const view = sp.view === "buildings" ? "buildings" : "upcoming";
  // Only an admin may ask for the team's work; for anyone else `who` is forced to "me" here AND by
  // getOpenWork, which narrows a MEMBER to their own rows whatever it is asked.
  const isAdminUser = user.role === "COMPANY_ADMIN" || user.role === "SUPER_ADMIN";
  const who = isAdminUser ? parseWho(sp.who) : "me";
  const teams = await loadTeams(user);
  const [{ tasks: myTasks, meetings }, planned, leads, accounts, assignable, prospectGroups, plans] = await Promise.all([
    getMyWork(prisma, user),
    // Team mode: the admin reads the whole visible book's time boxes, not just their own.
    getMyPlanned(prisma, user, who),
    listLeads(prisma, user),
    listAccounts(prisma, user),
    loadOwnerOptions(user, teams),
    // Promoted rows included: the Status filter and the counts are resolved on the client.
    listProspects(prisma, user, { includePromoted: true }),
    listPlans(prisma, user),
  ]);
  // getMyWork's task list IS getOpenWork(me); the team view needs the wider read. Meetings stay mine.
  const tasks = who === "team" ? await getOpenWork(prisma, user, "team") : myTasks;
  const service = prospectGroups.flatMap((g) => g.prospects);
  // The panel's outreach history, read only when the register is on screen. The ids come from the
  // scoped read above, so this cannot reach a row the caller may not see.
  const attempts =
    view === "buildings" && service.length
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

  // ONE "now" FOR THE WHOLE RENDER, resolved here and passed down. See PlannedCard: a `new Date()`
  // inside a component that both server-renders and hydrates produces two different answers and
  // the overdue treatment flashes.
  const now = new Date();
  const nowIso = now.toISOString();
  // THE SAME ROW IS NOT TWO COMMITMENTS. getMyPlanned returns the open rows that have a `startAt`;
  // getMyWork returns ALL open rows, `startAt` or not. So a time-boxed item was rendered under
  // Planned → Today AND again as a Tasks row immediately below it, reading as two separate things
  // to do. Planned owns anything with a time box (it is the card that can show the box and close
  // it off); Tasks keeps everything else.
  //
  // TEAM VIEW SHOWS THE TEAM'S PLANNED CARD: getMyPlanned(who) returns the scope's time boxes, each
  // labelled with its owner/assignee below, so an admin sees whose plan is whose.
  const plannedAll = planned;
  const plannedIds = new Set(plannedAll.map((p) => `${p.parentType}-${p.id}`));
  const range = parseRange(sp);
  const custom = parseCustomDates(sp);
  const allUntimed = tasks.filter((t) => !plannedIds.has(`${t.parentType}-${t.id}`));
  const assigneeByKey = new Map(tasks.map((t) => [`${t.parentType}-${t.id}`, t.assigneeName]));
  // Overdue rows survive every range (see filterOpenWork); meetings are plain history.
  const untimedTasks = filterOpenWork(allUntimed, range, nowIso, custom);
  const shownPlanned = filterOpenWork(plannedAll, range, nowIso, custom).map((p) => ({
    ...p,
    assigneeName: assigneeByKey.get(`${p.parentType}-${p.id}`),
  }));
  const shownMeetings = filterMeetings(meetings, range, nowIso, custom);
  const leadOptions = leads.map((l) => ({ id: l.id, title: l.companyName ?? l.title }));
  const accountOptions = accounts.map((a) => ({ id: a.id, name: a.name }));
  const buildingRows = service.map((r) => toClientRow(r, byProspect.get(r.id) ?? []));
  const overdue = overdueCount(buildingRows, nowIso);
  const dueSoon = dueSoonRows(buildingRows, nowIso);

  return (
    <div className="space-y-6">
      <PageHeader
        title={t("My Work")}
        subtitle={t("Planned time, open tasks, meetings and the buildings you plan to approach")}
        action={
          view === "buildings" ? (
            // Every one of these is load-bearing. Rendered bare, the dialog has no plans to pick,
            // no area suggestions, and — the one that breaks it outright — no owners, which a
            // SUPER_ADMIN must choose because resolveAssignableOwner refuses them otherwise.
            <PlanBuildings
              plans={plans.map((p) => ({
                id: p.id,
                name: p.name,
                areaName: p.areaName ?? undefined,
                endDate: p.endDate ? p.endDate.toISOString() : undefined,
              }))}
              areaOptions={areaOptions(buildingRows)}
              owners={assignable.map((o) => ({ id: o.id, name: o.name }))}
              role={user.role}
            />
          ) : (
          <div className="flex items-center gap-2">
            <PlanEntry leads={leadOptions} accounts={accountOptions} openOnMount={sp.plan === "1"} />
            <AddTask
              leads={leadOptions}
              accounts={accountOptions}
              members={assignable.map((m) => ({
                id: m.id,
                // The owner sees several teams, so a bare name can be ambiguous: add the team.
                name: user.role === "SUPER_ADMIN" && m.teamName ? `${m.name} (${m.teamName})` : m.name,
                email: m.name,
              }))}
            />
          </div>
          )
        }
      />

      <WorkTabs view={view} overdue={overdue} who={who} />

      {view === "buildings" ? (
        <BuildingsTab
          rows={buildingRows}
          showOwner={isAdminUser}
          plans={plans.map((p) => ({ id: p.id, name: p.name }))}
          nowIso={nowIso}
          initialFilters={parseFilters(sp)}
        />
      ) : (
      <>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <RangeFilter range={range} who={who} custom={custom} />
        {isAdminUser && <WhoToggle who={who} range={range} custom={custom} />}
      </div>

      {/* Planned: my time boxes, or under who=team every time box in the admin's scope. */}
      {(
        <PlannedCard
          items={shownPlanned}
          range={range}
          total={planned.length}
          nowIso={nowIso}
          planButton={<PlanEntry leads={leadOptions} accounts={accountOptions} />}
        />
      )}

      {/* Buildings to contact: overdue or due today, five at most. Hidden when there are none. */}
      {dueSoon.length > 0 && (
        <Card>
          <CardHeader className="border-b border-border pb-4">
            <div className="flex items-center gap-2">
              <Building2 className="size-4 text-muted-foreground" />
              <CardTitle className="text-base font-semibold">{t("Buildings to contact")}</CardTitle>
              <Link
                href="/work?view=buildings&due=overdue"
                className="ml-auto rounded text-sm text-sky-700 hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none dark:text-sky-400"
              >
                {t("View all")}
              </Link>
            </div>
          </CardHeader>
          <CardContent className="pt-2">
            <ul className="divide-y divide-border">
              {dueSoon.slice(0, 5).map((r) => (
                <li key={r.id} className="flex items-center gap-3 py-2 text-sm">
                  <span className="min-w-0 flex-1 truncate font-medium">{r.buildingName}</span>
                  <span className="hidden text-muted-foreground sm:inline">{r.area || t("No area")}</span>
                  <span className="text-muted-foreground">{r.dueDate ? fmtBaku(r.dueDate, "date", t.locale) : ""}</span>
                  {isRowOverdue(r, nowIso) && (
                    <Badge variant="outline" className="text-amber-700 border-amber-300 bg-amber-50 dark:text-amber-400 dark:border-amber-700 dark:bg-amber-950 font-medium text-xs">
                      {t("Overdue")}
                    </Badge>
                  )}
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      )}

      {/* Tasks */}
      <Card>
        <CardHeader className="border-b border-border pb-4">
          <div className="flex items-center gap-2">
            <ListTodo className="size-4 text-muted-foreground" />
            <CardTitle className="text-base font-semibold">{who === "team" ? t("Team tasks") : t("Tasks")}</CardTitle>
            <Badge variant="outline" className="font-normal text-xs tabular-nums">
              {countLabel(untimedTasks.length, allUntimed.length, range, t)}
            </Badge>
          </div>
        </CardHeader>
        <CardContent className="pt-4">
          {untimedTasks.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-8 text-center text-muted-foreground">
              <CheckCircle2 className="size-8 mb-2 opacity-40" />
              <RangeEmpty range={range} total={allUntimed.length} section="tasks" nothingAtAll={t("No open tasks")} who={who} />
            </div>
          ) : (
            <div className="rounded-lg border border-border overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow className="bg-muted/40 hover:bg-muted/40">
                    <TableHead className="font-semibold text-foreground">{t("Task")}</TableHead>
                    <TableHead className="font-semibold text-foreground">{t("Related to")}</TableHead>
                    <TableHead className="font-semibold text-foreground">{t("Assignee")}</TableHead>
                    <TableHead className="font-semibold text-foreground">{t("Due date")}</TableHead>
                    <TableHead className="font-semibold text-foreground">{t("Status")}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {untimedTasks.map((task) => {
                    const overdue = isOverdue(task.dueDate, now);
                    return (
                      <TableRow key={`${task.parentType}-${task.id}`} className="hover:bg-muted/40 transition-colors duration-150">
                        <TableCell className="font-medium text-foreground">{t.dyn(task.title)}</TableCell>
                        <TableCell>
                          {task.parentType !== "NONE" && task.parentId ? (
                            <Link
                              href={parentHref(task.parentType, task.parentId)}
                              className="text-sky-700 dark:text-sky-400 hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 rounded"
                            >
                              {task.parentTitle}
                            </Link>
                          ) : (
                            /* A free-standing planned entry has no parent to link to. */
                            <span className="text-muted-foreground">—</span>
                          )}
                        </TableCell>
                        <TableCell className="max-w-40 truncate text-foreground" title={task.assigneeName}>
                          {task.assigneeName}
                        </TableCell>
                        <TableCell className="text-muted-foreground">
                          {task.dueDate ? fmtBaku(task.dueDate, "date", t.locale) : "—"}
                        </TableCell>
                        <TableCell>
                          {overdue && (
                            <Badge variant="outline" className="text-amber-700 border-amber-300 bg-amber-50 dark:text-amber-400 dark:border-amber-700 dark:bg-amber-950 font-medium text-xs">
                              {t("Overdue")}
                            </Badge>
                          )}
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Recent meetings */}
      <Card>
        <CardHeader className="border-b border-border pb-4">
          <div className="flex items-center gap-2">
            <CalendarCheck className="size-4 text-muted-foreground" />
            <CardTitle className="text-base font-semibold">{t("Recent Meetings")}</CardTitle>
            <Badge variant="outline" className="font-normal text-xs tabular-nums">
              {countLabel(shownMeetings.length, meetings.length, range, t)}
            </Badge>
          </div>
        </CardHeader>
        <CardContent className="pt-4">
          {shownMeetings.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-8 text-center text-muted-foreground">
              <MessageSquare className="size-8 mb-2 opacity-40" />
              <RangeEmpty range={range} total={meetings.length} section="meetings" nothingAtAll={t("No meetings yet")} who={who} />
            </div>
          ) : (
            <ul className="space-y-3">
              {shownMeetings.map((m) => (
                <li key={`${m.parentType}-${m.id}`} className="flex gap-3 text-sm">
                  <div className="mt-0.5 flex-none flex items-center justify-center size-6 rounded-full bg-muted">
                    <CalendarIcon className="size-3.5 text-violet-600 dark:text-violet-400" />
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2 text-xs text-muted-foreground mb-0.5">
                      <span>{fmtBaku(m.occurredAt, "date", t.locale)}</span>
                      <span>·</span>
                      <Link
                        href={parentHref(m.parentType, m.parentId)}
                        className="font-medium text-sky-700 dark:text-sky-400 hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 rounded"
                      >
                        {m.parentTitle}
                      </Link>
                    </div>
                    <p className="text-foreground">{m.body}</p>
                    {m.outcome && <p className="text-muted-foreground italic text-xs mt-0.5">{t("Outcome")}: {m.outcome}</p>}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
      </>
      )}
    </div>
  );
}
