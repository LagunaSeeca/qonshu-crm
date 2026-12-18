import type { PrismaClient } from "@prisma/client";
import type { SessionUser } from "@/lib/auth/guards";
import { can } from "@/lib/auth/guards";
import { leadScopeWhere, accountScopeWhere, planEntryScopeWhere } from "./scope";
import { listCompanySettlements } from "./settlements";
import { listCompanyServiceFees } from "./service-fees";
import { listAccounts, listAccountsForView } from "./accounts";
import { getCompanyAnalytics, hasMoney, type CompanyAnalytics } from "./company-analytics";
import { openWorkWhere, type WorkAudience } from "./work";
import { inclusiveEnd, inclusiveEndDate } from "@/lib/reports/period";
import { bakuToday } from "@/lib/baku-time";

export type DashboardPartners = {
  /**
   * LIVE BUILDINGS ONLY -- `ACTIVE` or `AT_RISK`. It used to be every Account in scope, DEMO and
   * CHURNED included, so the "Partner accounts" tile counted trials that had never gone live and
   * customers who had left. `AT_RISK` IS live: it is a health flag on a paying customer, not a
   * termination. That is not a definition invented here -- it is the app's existing one, shared
   * with the ACTIVE_BUILDINGS OKR metric (src/lib/okr/metrics.ts LIVE_STATUSES), so the dashboard
   * tile and the OKR target can no longer print two different "building partners" figures.
   */
  accounts: number;
  /** Narrower still: `ACTIVE` only, excluding AT_RISK. Unchanged. */
  activeAccounts: number;
  /**
   * Every Account in scope, whatever its status -- the SECONDARY HINT, for a consumer that wants
   * to say "42 live of 57". Never show it as the headline: it is the number the tile used to show,
   * and it is why the tile was wrong.
   */
  allAccounts: number;
  appUsers: number;
  activeAppUsers: number;
  uniquePayingUsers: number;
  engagedUsers: number;
  paymentsAmount: number;
  appInstalls: number;
  installsIos: number;
  installsAndroid: number;
};

// The money keys of the partner block, named once so DashboardStatsNoMoney is derived from the
// real shape with Omit rather than written out twice (the account-objects.ts UnitMoney pattern).
export type DashboardPartnersMoney = Pick<DashboardPartners, "paymentsAmount" | "uniquePayingUsers">;

/**
 * WHERE EACH TILE GOES, computed SERVER-SIDE from the caller's role.
 *
 * The point is that the page a tile opens shows EXACTLY the rows the tile counted. A client cannot
 * build these: it would have to re-derive "does this role see their own book, their team's, or
 * every team's" in the browser, and the first time that drifted from scope.ts the tile would open
 * a list with a different number in it. So the server, which already resolved the scope to produce
 * the figure, also says where the figure can be verified.
 *
 * These are URL strings and nothing more -- NOT authorization. The target pages re-resolve their
 * own scope; a user who edits `mine=1` or `teamId` out of the query string gets their scope's rows,
 * not somebody else's.
 *
 * SCOPE IS NOT THE ONLY WAY A LINK CAN DISAGREE WITH ITS TILE. A PERIOD-SCOPED figure needs the
 * period in the link too -- see `won` below, which counted `wonAt` inside the window while the
 * list it opened had no date filter at all, so a tile reading 3 opened a page of every lead ever
 * won. A tile whose destination cannot be narrowed to its own population is documented as such
 * (`meetings`, `buildings`), because a correct label beats a wrong link.
 */
export type DashboardLinks = {
  /** The `sales.openLeads` tile. CURRENT STATE, so no period params. */
  openLeads: string;
  /**
   * The `sales.wonInPeriod` tile. Carries `wonFrom`/`wonTo` (INCLUSIVE Baku calendar days) so the
   * destination lists exactly the leads the tile counted -- /crm/list resolves them back to the
   * same half-open instants through resolvePeriod's CUSTOM branch.
   */
  won: string;
  /**
   * The `activity.openTasks` / `activity.overdueTasks` tiles. Current state; no period params.
   *
   * DashboardView ALSO points the "Meetings done" tile here, and that one is a WEAKER PROMISE than
   * every other link in this object: `meetingsDone` sums four tables (lead + account activities,
   * done MEETING plan entries, register VISITs) across the period for the whole audience, while
   * /work's Recent Meetings card lists the viewer's OWN last 20. No param narrows /work to the
   * tile's population, so that number is NOT reconcilable with the page it opens. Left as is
   * deliberately -- it is "where meetings live", not a drill-down -- and NOT promoted to its own
   * key, because a key named `meetings` would imply the guarantee the other three carry.
   */
  tasks: string;
};

/** One OPEN stage of the caller's pipeline and how many of their leads sit in it. */
export type OpenLeadsStage = { stageId: string; name: string; count: number; href: string };

export type DashboardStats = {
  sales: {
    openLeads: number;
    /**
     * `openLeads` broken down by stage: EVERY OPEN-type stage in view, zero counts included, in board
     * order, and the counts always sum to `openLeads`. Names are the tenant's own and are never
     * interpreted here. A SUPER_ADMIN looking at more than one team gets each team's stages in turn,
     * labelled "Team · Stage" as /crm/list labels them, because teams share stage names but not rows.
     */
    openLeadsByStage: OpenLeadsStage[];
    wonInPeriod: number;
  };
  /**
   * `meetingsDone` is PERIOD-SCOPED. `openTasks` and `overdueTasks` ARE NOT -- see the comment at
   * the counts themselves: they describe CURRENT STATE, not a window.
   */
  activity: { meetingsDone: number; openTasks: number; overdueTasks: number };
  /**
   * Prospects (Work > Buildings) whose dueDate falls in the period, same scope as every other
   * prospect figure here (personalWhere). done = promoted; overdue = unpromoted and past due;
   * waiting = unpromoted and not yet due. total = done + overdue + waiting.
   */
  plannedBuildings: { total: number; done: number; overdue: number; waiting: number };
  links: DashboardLinks;
  partners: DashboardPartners;
  // The settlement figures (company cash) are PRESENT ONLY when the caller can("view_settlements").
  // For a MEMBER the three keys are ABSENT from the object entirely — not 0 — so they are absent
  // from the JSON and from the RSC props a server page hands to the client bundle, exactly as
  // reports.ts omits `payments`. A member still gets every other (general) statistic, and service
  // fees are CRM billing rather than settlement/cash data, so they stay.
  finance: {
    /**
     * Card money that landed in QONSHU'S OWN ACCOUNT — it EXCLUDES self-collecting buildings
     * (Account.collectionMode === "SELF"), whose residents' money never reaches Qonshu. So this
     * is "cash we are holding", not "cash our buildings took". A consumer must NOT label it a
     * bare "Collected": the figure DROPS the moment a building is switched to SELF, and a reader
     * comparing months would read that as lost revenue. Show `selfCollected` beside it.
     */
    collected?: number;
    transferred?: number;
    owed?: number;
    /**
     * Card money SELF-collecting buildings took themselves, over the same period. Deliberately
     * NOT additive with `collected` (different pockets) — never sum the two into one "total
     * collected" tile. It is here because those buildings still owe Qonshu a service fee, so the
     * figure is the base that fee is justified against.
     */
    selfCollected?: number;
    serviceFeesOutstanding: number;
  };
};

// What a caller with `view_usage_analytics` but NOT `view_money_analytics` (today: MEMBER, the
// sales manager) gets. The partner block loses its two money figures and the WHOLE `finance` key
// is gone — not an empty object: with settlements already withheld by view_settlements, the only
// thing left in it was the service-fee roll-up, which is money too. Absent, never 0: a 0 renders
// as "₼0" and a reader acts on it. Sales, activity and every usage KPI are untouched.
export type DashboardStatsNoMoney = Omit<DashboardStats, "partners" | "finance"> & {
  partners: Omit<DashboardPartners, keyof DashboardPartnersMoney>;
};

export type DashboardStatsResult = DashboardStats | DashboardStatsNoMoney;

// Runtime narrowing for reports.ts and toCsv. A property test, not a cast: the key is absent on
// the money-free shape by construction.
export function hasFinance(s: DashboardStatsResult): s is DashboardStats {
  return "finance" in s;
}

/**
 * WHOSE WORK THE "Open tasks" / "Overdue" TILES DESCRIBE.
 *
 * THE OWNER'S DECISION: a COMPANY_ADMIN or SUPER_ADMIN sees the WHOLE TEAM (their book is the
 * team's book -- a team lead whose dashboard reported only their own three to-dos was reporting
 * nothing about the team they run), and a MEMBER sees their own. The tile's link below carries the
 * matching `who`, so the page it opens lists the same population.
 */
function workAudience(user: SessionUser): WorkAudience {
  return user.role === "COMPANY_ADMIN" || user.role === "SUPER_ADMIN" ? "team" : "me";
}

/**
 * The tile links. The param NAMES are the contract with the CRM list and /work:
 *   `status=open|won|lost|all`, `mine=1`, `teamId=<id>|all`, `who=team`.
 *
 * Per role, so the destination's row count equals the tile:
 *   MEMBER        `?status=open&mine=1`      -- leads they own or are assigned to, their whole scope
 *   COMPANY_ADMIN `?status=open&teamId=<id>` -- their one team, matching leadScopeWhere
 *   SUPER_ADMIN   `?status=open&teamId=all`  -- every team in the company context
 * `mine=1` is emitted ONLY for a MEMBER: for an admin the tile counts the team, so pinning the
 * list to their own rows would open a shorter list than the number promised.
 */
function dashboardLinks(user: SessionUser, range: { from: Date; to: Date }): DashboardLinks {
  const audience = workAudience(user);
  const scopeParams =
    user.role === "SUPER_ADMIN" ? "teamId=all"
      // teamId is non-null for both of these: leadScopeWhere already threw otherwise.
      : user.role === "COMPANY_ADMIN" ? `teamId=${encodeURIComponent(user.teamId!)}`
        : "mine=1";
  const crm = (status: "open" | "won") => `/crm/list?status=${status}&${scopeParams}`;
  // THE PERIOD, AS INCLUSIVE BAKU CALENDAR DAYS. `wonInPeriod` counts `wonAt` in `[from, to)`;
  // /crm/list feeds these two straight back through resolvePeriod's CUSTOM branch, which rebuilds
  // the SAME half-open instants (every preset bound is already a Baku day boundary). Sending the
  // raw ISO instants instead would put a 20:00Z timestamp in a user-visible, user-editable URL for
  // no gain. `inclusiveEndDate` is the same helper the partner-API seam uses, so the two cannot
  // drift. Day strings need no escaping, but they go through encodeURIComponent anyway so the
  // builder is safe if the format ever changes.
  const wonParams =
    `wonFrom=${encodeURIComponent(bakuToday(range.from))}&wonTo=${encodeURIComponent(inclusiveEndDate(range.to))}`;
  return {
    openLeads: crm("open"),
    won: `${crm("won")}&${wonParams}`,
    // The Tasks page (/work?view=tasks) lists Task, AccountTask and PlanEntry only -- exactly the three
    // tables openWorkWhere counts -- so with range=all and status=open its rows equal the tile.
    // "me" pins the person filter to the caller (assigned to them, or unassigned on their record);
    // "team" leaves it off: the scope is the whole filter. Building plans and logged meetings live on
    // their own pages and are in neither number.
    tasks: audience === "team"
      ? "/work?view=tasks&range=all&status=open"
      : `/work?view=tasks&range=all&status=open&person=${encodeURIComponent(user.id)}`,
  };
}

// The "partners" section used to read the persisted PartnerAppUser/PartnerPayment mock tables.
// It now reuses getCompanyAnalytics — the same LIVE fan-out to the external Partner API used by
// the company-wide analytics page — for the selected range, and just maps its summed totals onto
// the dashboard's existing KPI shape. Accounts that aren't partner-configured or that error are
// silently excluded from the totals (never fatal to the page); account/activeAccount counts stay
// a local DB read since Account itself is CRM data, not partner-app data. No DB writes occur.
//
// `opts.analytics` lets a caller that has ALREADY run getCompanyAnalytics for the same range hand
// it over instead of making this function repeat the whole live fan-out (getReport does: it needs
// the same per-account payment pages for its row detail). The partner KPIs are read off it
// unchanged, so the figures are identical either way — this only stops the second fan-out.
const minDate = (a: Date, b: Date) => (a < b ? a : b);
const maxDate = (a: Date, b: Date) => (a > b ? a : b);

export async function getDashboardStats(
  db: PrismaClient,
  user: SessionUser,
  range: { from: Date; to: Date },
  // `readScope`: the dashboard PAGE passes it, the reports do not. It widens the BUILDING AND USAGE
  // tiles of a COMPANY_ADMIN to every team's buildings, because that is what /accounts and /analytics
  // list now and a tile must equal the page it opens. Everything else here keeps its own scope: the
  // finance block matches the team-scoped Settlements and Service fees pages, and leads, meetings
  // and tasks are the team's.
  opts?: { analytics?: CompanyAnalytics; readScope?: boolean },
): Promise<DashboardStatsResult> {
  // leadScopeWhere throws for PARTNER_VIEWER / companyless callers, so the CRM numbers below can
  // never be computed outside a scope. Member = the leads they own or are assigned to, team admin =
  // team, super admin = company. A lead with several people on it is still ONE row in every query
  // below (the membership is an EXISTS test, not a join), so it counts once.
  const leadWhere = leadScopeWhere(user);
  // Planner entries and prospects belong to one person each; the lead scope would add a colleague's.
  const personalWhere = planEntryScopeWhere(user);
  const { companyId } = leadWhere;
  // Stages of the teams in view: the caller's own team, or every team's (not the org template
  // rows, teamId null) for a super admin.
  const stageWhere = user.role === "SUPER_ADMIN"
    ? { companyId, teamId: { not: null } }
    : { companyId, teamId: user.teamId! };
  // The settlement roll-up asserts view_settlements, which a MEMBER does not hold: calling it
  // unconditionally would make a member's whole dashboard throw instead of rendering the general
  // statistics they ARE entitled to. Skip the fetch (not just the display) — the gate stays in
  // listCompanySettlements, this decides whether the figures belong in the DTO at all.
  const withSettlements = can(user, "view_settlements");
  // CONFIRMED, NOT CHANGED: settlements were already skipped (not merely hidden) for a caller
  // without view_settlements, which a MEMBER has never held — see the note above.
  //
  // The service-fee roll-up is the one money figure a member still received, and it is now
  // skipped on the same terms. listCompanyServiceFees asserts view_financials, which a MEMBER
  // DOES still hold (the Service fees tab is theirs and stays theirs), so this is not a
  // permission failure being avoided — it is the dashboard deciding the figure does not belong in
  // a money-free DTO at all, and saving the query while it is at it.
  const withMoney = can(user, "view_money_analytics");
  // The account-relation filter for the MEETING AND TASK counts below: the caller's own book
  // (accountScopeWhere), never the wider read scope, so the numbers match /work. Filtering through
  // the relation avoids materializing the ids.
  const accountWhere = accountScopeWhere(user);
  const [leads, stages, accounts, analytics, settlements, serviceFees] = await Promise.all([
    // Only the fields the roll-ups below read. For a SUPER_ADMIN `leadWhere` is the whole company,
    // and hydrating every column of every lead on each dashboard/report render is a large
    // per-request allocation for three values.
    db.lead.findMany({ where: leadWhere, select: { id: true, stageId: true, wonAt: true } }),
    db.stage.findMany({
      where: stageWhere,
      // The board's order (listStageNamesForView), which the per-stage breakdown keeps.
      orderBy: [{ order: "asc" }, { name: "asc" }],
      select: { id: true, name: true, type: true, teamId: true, team: { select: { name: true } } },
    }),
    opts?.readScope ? listAccountsForView(db, user) : listAccounts(db, user),
    opts?.analytics ?? getCompanyAnalytics(db, user, range, { readScope: opts?.readScope }),
    // THE RANGE IS PASSED, not defaulted. Called without a period, listCompanySettlements falls
    // back to currentSettlementPeriod() (this calendar month), so the three cash KPIs described a
    // different window from every other figure in this DTO: the period selector moved sales,
    // activity and partner numbers while Collected/Transferred/Owed sat on the current month, and
    // reports.ts (which DOES pass the range to its own roll-up) printed both side by side,
    // unlabelled. Same window for every number here or they cannot be read together.
    //
    // AND IT IS CONVERTED, not copied. `range.to` is the EXCLUSIVE end of the period; a
    // SettlementPeriod's `to` is INCLUSIVE (settlements.ts:59-61 — `isoDate(period.to)` names the
    // last calendar DAY sent to the partner API). Handing the raw `to` over asked the upstream for
    // one extra day: July's Collected swallowed 1 August's card payments, inflating Owed and
    // double-counting the same money in August. inclusiveEnd is the seam — see its doc comment.
    //
    // `collectingOnly` IS DELIBERATELY NOT PASSED. The totals already cover collecting buildings only,
    // so they match the Settlements page as they are; the option would merely drop SELF buildings
    // from the query and turn `selfCollected` below into a false 0.
    withSettlements ? listCompanySettlements(db, user, inclusiveEnd(range)) : null,
    withMoney ? listCompanyServiceFees(db, user) : null,
  ]);
  const stageById = new Map(stages.map((s) => [s.id, s]));
  const openLeads = leads.filter((l) => stageById.get(l.stageId)?.type === "OPEN");
  const links = dashboardLinks(user, range);
  // Each href is the tile's own link plus the stage, so role scoping cannot differ between them.
  const multiTeam = new Set(stages.map((s) => s.teamId)).size > 1;
  if (multiTeam) {
    stages.sort((a, b) => (a.team?.name ?? "").localeCompare(b.team?.name ?? "") || (a.teamId! < b.teamId! ? -1 : a.teamId! > b.teamId! ? 1 : 0));
  }
  const openLeadsByStage: OpenLeadsStage[] = stages
    .filter((s) => s.type === "OPEN")
    .map((s) => ({
      stageId: s.id,
      name: multiTeam ? `${s.team?.name ?? "—"} · ${s.name}` : s.name,
      count: openLeads.filter((l) => l.stageId === s.id).length,
      href: `${links.openLeads}&stageId=${encodeURIComponent(s.id)}`,
    }));
  // Counted on wonAt (set once at the WON transition), NOT updatedAt, which any edit bumps.
  // HALF-OPEN `[from, to)`. `range.to` is the EXCLUSIVE end of the period (the next Baku midnight)
  // since resolvePeriod moved to Baku calendar bounds, so `<=` would count a lead won at exactly
  // 00:00:00.000 on the first day of the NEXT period -- a one-millisecond leak across the boundary
  // that shows up as an off-by-one in a monthly figure exactly once a month. Every comparison
  // against `range.to` in this file is `lt`/`<`, and must stay that way.
  const wonInPeriod = leads.filter(
    (l) => stageById.get(l.stageId)?.type === "WON" && l.wonAt && l.wonAt >= range.from && l.wonAt < range.to,
  ).length;
  const inPeriod = { gte: range.from, lt: range.to };
  // ============================== OPEN AND OVERDUE WORK ==========================================
  //
  // **THESE TWO FIGURES ARE DELIBERATELY INDEPENDENT OF THE SELECTED PERIOD. DO NOT "FIX" THAT.**
  //
  // "Open tasks" and "Overdue" describe CURRENT STATE -- the backlog as it stands right now -- not
  // activity inside a window, the way `meetingsDone` and `wonInPeriod` do. A date filter on them is
  // not a narrower version of the same question, it is a different question with no useful answer.
  //
  // What the bug was: overdue was `dueDate < range.to`. With the period selector on "this month",
  // `range.to` is the END of the month, so EVERY open task due later today and every task due
  // weeks in the FUTURE was reported as overdue; pick a past period and the number collapses to
  // almost nothing because most of the backlog is dated after that period ended. The Baku-calendar
  // bounds made it plainer still -- the figure literally meant "due before the end of the month".
  //
  // Overdue is `dueDate < now`, and `now` is read ONCE here so the three counts below cannot
  // disagree with each other by a few milliseconds. `dueDate: { lt: now }` already excludes nulls,
  // so an undated task is open but never overdue (the same definition as tasks.ts isOverdue and
  // work.ts countOverdueMeetings).
  //
  // THE POPULATION IS work.ts's `openWorkWhere`, NOT A SECOND DEFINITION. This used to count every
  // open row in scope -- which for a MEMBER included tasks on their own leads that had been
  // delegated away to somebody else -- while PlanEntry was counted by `ownerId` alone, so an entry
  // an admin had ASSIGNED to the member was missing from the number even though /work listed it.
  // The tile could therefore never be reconciled with the page it summarized. Both now read the
  // same builder, so `openTasks === (await getOpenWork(db, user, who)).length` by construction.
  // Scope safety (the `{ AND: [scope, ...] }` form, never `{ ...scope, OR }`) lives in that one
  // function too -- see scope.ts:220-240 and openWorkWhere's header.
  const now = new Date();
  const who = workAudience(user);
  const openWhere = openWorkWhere(user, who);
  const overdueWhere = openWorkWhere(user, who, { dueDate: { lt: now } });

  // Scoped through the parent relation rather than by sending every lead/account id back as an
  // `IN` list (the same shape work.ts uses): an org-wide list is both a big bind-parameter payload
  // — tens of thousands of ids approaches Postgres' 65535 ceiling — and it is work the database
  // can do itself. Open/overdue are counted rather than fetched.
  const [
    leadMeetings, acctMeetings, planMeetings, visitMeetings,
    openLeadTasks, overdueLeadTasks, openAcctTasks, overdueAcctTasks,
    openPlanEntries, overduePlanEntries,
    plannedDone, plannedOverdue, plannedWaiting,
  ] = await Promise.all([
      // ---- MEETINGS DONE: FOUR SOURCES, counted once each. See the note at `meetingsDone`. ----
      db.activity.count({ where: { companyId, lead: leadWhere, kind: "MEETING", occurredAt: inPeriod } }),
      db.accountActivity.count({ where: { companyId, account: accountWhere, kind: "MEETING", occurredAt: inPeriod } }),
      // Counted on `completedAt`, the moment it was ticked, like `occurredAt` on the other three --
      // NOT on `dueDate`: a meeting planned for Monday and done on Friday belongs to Friday. Rows
      // ticked before the column existed were backfilled with their dueDate.
      db.planEntry.count({ where: { AND: [personalWhere, { kind: "MEETING", done: true, completedAt: inPeriod }] } }),
      // BUILDING-REGISTER VISITS. ProspectAttempt has no visibility columns of its own -- the
      // parent Prospect is the authorization (prospects.ts listAttempts) -- so it is scoped THROUGH
      // THE RELATION. Prospect carries its own companyId/teamId/ownerId and belongs to one person,
      // which is why `personalWhere` is the right scope for it (prospects.ts scopedWhere does the same).
      // There is no `done` flag: an attempt is a record of something that already happened.
      db.prospectAttempt.count({ where: { companyId, prospect: personalWhere, channel: "VISIT", occurredAt: inPeriod } }),
      // ---- OPEN / OVERDUE: period-independent, one shared where-builder. ----
      db.task.count({ where: openWhere.task }),
      db.task.count({ where: overdueWhere.task }),
      db.accountTask.count({ where: openWhere.accountTask }),
      db.accountTask.count({ where: overdueWhere.accountTask }),
      db.planEntry.count({ where: openWhere.planEntry }),
      db.planEntry.count({ where: overdueWhere.planEntry }),
      // ---- PLANNED BUILDINGS: prospects due in the (half-open Baku) period. ----
      db.prospect.count({ where: { AND: [personalWhere, { dueDate: inPeriod, promotedLeadId: { not: null } }] } }),
      db.prospect.count({ where: { AND: [personalWhere, { dueDate: { gte: range.from, lt: minDate(range.to, now) }, promotedLeadId: null }] } }),
      db.prospect.count({ where: { AND: [personalWhere, { dueDate: { gte: maxDate(range.from, now), lt: range.to }, promotedLeadId: null }] } }),
    ]);
  const usage: DashboardStatsNoMoney = {
    sales: { openLeads: openLeads.length, openLeadsByStage, wonInPeriod },
    activity: {
      // ===================== MEETINGS DONE: FOUR SOURCES, SUMMED =================================
      //
      // SUPERSEDES the old note here, which said plan entries were deliberately EXCLUDED because
      // this figure counted only "meetings logged against a record". That reading undercounted the
      // thing anybody actually wants to know -- how many meetings the team held -- because two
      // whole kinds of meeting leave no Activity row anywhere:
      //   1. `Activity` kind MEETING        -- a meeting logged on a LEAD.
      //   2. `AccountActivity` kind MEETING -- a meeting logged on an ACCOUNT. Ticking a
      //      MEETING-kind Task/AccountTask done writes one of these two (tasks.ts /
      //      account-tasks.ts toggle*), so completed task-meetings arrive through 1 and 2.
      //   3. `PlanEntry` kind MEETING, done -- a FREE-STANDING planner meeting. It has no lead and
      //      no account, so there is nothing for an Activity to hang off and none is ever written;
      //      excluding it meant a salesperson's whole day of planner meetings read as zero.
      //   4. `ProspectAttempt` channel VISIT -- a BUILDING-REGISTER VISIT. Walking into a complex
      //      is a meeting; the owner's decision is that these count.
      //
      // THEY CANNOT DOUBLE-COUNT, and that is checked rather than assumed -- four different tables,
      // and no write path puts one real meeting in two of them:
      //   * 1 vs 2: an Activity hangs off a leadId, an AccountActivity off an accountId. Lead
      //     conversion creates an Account; it does not copy the lead's activity rows across.
      //   * 3 vs 1/2: a PlanEntry has no parent, so no Activity is written for it -- the very fact
      //     that used to justify excluding it is what makes it disjoint.
      //   * 4 vs 1/2 is the ONE place a duplicate was plausible: promoteProspect (prospects.ts
      //     STEP 4b) COPIES every ProspectAttempt into the new lead's Activity log, carrying
      //     `occurredAt` over, so a promoted building's visits DO exist in both tables. They are
      //     still counted once, because activityFromAttempt maps a VISIT to kind **NOTE**, not
      //     MEETING (ActivityKind has no VISIT member) -- so the copy is invisible to source 1.
      //     IF ActivityKind EVER GAINS A VISIT MEMBER, OR THAT MAPPING CHANGES TO MEETING, THIS
      //     SUM DOUBLE-COUNTS every promoted prospect's visits. The mapping is the load-bearing
      //     fact; it is asserted in dashboard.test.ts.
      //   * 4 vs 3: a ProspectAttempt belongs to a Prospect, a PlanEntry to nothing.
      meetingsDone: leadMeetings + acctMeetings + planMeetings + visitMeetings,
      // PERIOD-INDEPENDENT BY DESIGN, and the same population /work lists. See the long comment at
      // the counts above before changing either of these.
      openTasks: openLeadTasks + openAcctTasks + openPlanEntries,
      overdueTasks: overdueLeadTasks + overdueAcctTasks + overduePlanEntries,
    },
    plannedBuildings: {
      total: plannedDone + plannedOverdue + plannedWaiting,
      done: plannedDone, overdue: plannedOverdue, waiting: plannedWaiting,
    },
    links,
    partners: {
      // LIVE buildings, not every row. `allAccounts` keeps the old figure as a secondary hint.
      accounts: accounts.filter((a) => a.status === "ACTIVE" || a.status === "AT_RISK").length,
      activeAccounts: accounts.filter((a) => a.status === "ACTIVE").length,
      allAccounts: accounts.length,
      appUsers: analytics.totals.appUsers,
      activeAppUsers: analytics.totals.activeUsers, // = Partner API logged_in_users ("active on app")
      engagedUsers: analytics.totals.engagedUsers,
      appInstalls: analytics.totals.installs,
      installsIos: analytics.totals.iosInstalls,
      installsAndroid: analytics.totals.androidInstalls,
    },
  };

  // THE MONEY-FREE DTO IS THE DEFAULT, and the money half is added on top of it for a holder of
  // `view_money_analytics`. `hasMoney` is what proves the figures exist on the analytics DTO: a
  // money-free fan-out never computed them, so reading them would be `undefined` dressed up as a
  // number. (It can only disagree with `withMoney` if a caller hands over an `opts.analytics`
  // built for a different user — the money-free shape is the safe answer either way.)
  if (!withMoney || !hasMoney(analytics) || !serviceFees) return usage;

  return {
    ...usage,
    partners: {
      ...usage.partners,
      uniquePayingUsers: analytics.totals.uniquePayingUsers,
      paymentsAmount: analytics.totals.paymentsAmount,
    },
    // The whole key, not just its values: see DashboardStatsNoMoney.
    finance: {
      ...(settlements
        ? {
            collected: settlements.totals.collected,
            transferred: settlements.totals.transferred,
            owed: settlements.totals.owed,
            selfCollected: settlements.totals.selfCollected,
          }
        : {}),
      serviceFeesOutstanding: serviceFees.totals.outstanding,
    },
  };
}
