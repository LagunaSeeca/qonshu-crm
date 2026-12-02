import { prisma } from "@/db/client";
import type { SessionUser } from "@/lib/auth/guards";
import { leadReadScopeWhere } from "@/lib/tenant/scope";
import { listStageNamesForView, type StageNameView } from "@/lib/tenant/stages";

// THE CRM IS NOW READ-OPEN AND WRITE-CLOSED: every CRM user sees every building in the company
// (leadReadScopeWhere), and may still only edit their own book (leadScopeWhere). Two consequences
// shape every loader in this file:
//
//   1. THE TEAM PICKER IS FOR EVERYONE, not just the owner. `_lib/pickers.ts` `loadTeams` returns
//      [] for anyone but a SUPER_ADMIN (listTeams is super-admin-only, by design — a team's
//      identity is an org-level fact only the owner may edit). But a MEMBER who can now SEE every
//      team's leads needs to be able to say WHICH team's board they are looking at. So the team
//      list here is DERIVED FROM THE STAGE ROWS the read scope already allowed, which needs no new
//      permission: if you may see a team's columns, you may see that team's name in a picker.
//
//   2. STAGES ARE PER TEAM, so the BOARD can only ever show one team at a time — a column set is
//      a team's property, not the company's. "All teams" therefore belongs to the LIST, which has
//      a Team column instead of columns per stage.

/** A company-wide stage row plus the flag the contact gate reads. */
export type CrmStage = StageNameView & { requiresContact: boolean };

/**
 * Every team's pipeline in the company, in board order, with `requiresContact`.
 *
 * `listStageNamesForView` runs the read-scope gate (and still refuses PARTNER_VIEWER and
 * ONBOARDING) but its view type does not carry `requiresContact`, so the flag is read in a second
 * query scoped by the SAME `leadReadScopeWhere` companyId and merged by id. Nothing here widens
 * what the first call already allowed.
 *
 * HANDOFF: once `StageNameView` carries `requiresContact`, delete the second query and the merge.
 */
export async function loadCrmStages(user: SessionUser): Promise<CrmStage[]> {
  const views = await listStageNamesForView(prisma, user);
  const { companyId } = leadReadScopeWhere(user);
  const flags = await prisma.stage.findMany({
    where: { companyId, teamId: { not: null } },
    select: { id: true, requiresContact: true },
  });
  const byId = new Map(flags.map((f) => [f.id, f.requiresContact]));
  return views.map((s) => ({ ...s, requiresContact: byId.get(s.id) ?? false }));
}

export type CrmTeam = { id: string; name: string };

/**
 * The teams to offer, MY OWN FIRST.
 *
 * Order is the whole decision: a rep opening the CRM wants their own pipeline, and a picker whose
 * first entry is some other team would make "whose board am I even looking at?" the first question
 * of the day. A SUPER_ADMIN has no team of their own, so for them the list is simply every team.
 */
export function crmTeamOptions(stages: CrmStage[], user: SessionUser): CrmTeam[] {
  const byId = new Map<string, string>();
  for (const s of stages) if (!byId.has(s.teamId)) byId.set(s.teamId, s.teamName);
  const all = [...byId].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name));
  const mine = user.teamId;
  if (!mine) return all;
  const own = all.filter((t) => t.id === mine);
  return [...own, ...all.filter((t) => t.id !== mine)];
}

/** `?teamId=all` — the LIST's company-wide view. The board falls back off it; see below. */
export const ALL_TEAMS = "all";

export type TeamView = { kind: "team"; teamId: string } | { kind: "all" };

/**
 * `?teamId=` for a CRM page. Absent means MY team (the SUPER_ADMIN, who has none, gets the first
 * team); an id that is not a real team falls back the same way rather than reaching the server
 * with a made-up id. `allowAll` is false for the board, whose columns belong to one team.
 */
export function resolveTeamView(
  raw: string | undefined,
  teams: CrmTeam[],
  user: SessionUser,
  allowAll: boolean,
): TeamView {
  if (raw === ALL_TEAMS) return allowAll ? { kind: "all" } : fallbackTeam(teams, user);
  const hit = teams.find((t) => t.id === raw);
  if (hit) return { kind: "team", teamId: hit.id };
  return fallbackTeam(teams, user);
}

function fallbackTeam(teams: CrmTeam[], user: SessionUser): TeamView {
  const mine = user.teamId && teams.find((t) => t.id === user.teamId);
  if (mine) return { kind: "team", teamId: mine.id };
  if (teams[0]) return { kind: "team", teamId: teams[0].id };
  // An org with no teams yet. The caller renders the empty board / empty list.
  return { kind: "all" };
}

/**
 * THE "ONLY MINE" CHIP IS ON BY DEFAULT, and `?mine=0` is the only way to turn it off.
 *
 * Why the default matters: the CRM read is company-wide now, so a rep landing on an unfiltered
 * board would have their own handful of buildings buried under every building in the company.
 * Defaulting to "mine" keeps the CRM a working tool and makes seeing everyone else's book a
 * deliberate, one-click act — and it is in the URL, so it survives a refresh and can be shared.
 */
export function resolveMineOnly(raw: string | undefined): boolean {
  return raw !== "0";
}

/** Keeps `?teamId=`/`?mine=` together when one of them changes. */
export function crmQuery(opts: { teamId?: string; mine?: boolean; q?: string; stageId?: string }): string {
  const sp = new URLSearchParams();
  if (opts.teamId) sp.set("teamId", opts.teamId);
  if (opts.mine === false) sp.set("mine", "0");
  if (opts.q) sp.set("q", opts.q);
  if (opts.stageId) sp.set("stageId", opts.stageId);
  const s = sp.toString();
  return s ? `?${s}` : "";
}
