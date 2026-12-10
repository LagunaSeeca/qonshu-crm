"use client";

// The two controls that decide WHOSE leads a CRM page shows. Both keep their state in the URL, so
// a refresh, a back button and a pasted link all land on the same view.
//
// They take the current values as PROPS rather than reading `useSearchParams`, which keeps them
// out of the Suspense dance and means the server page stays the single source of truth for what
// "mine" and "which team" currently mean.

import { useRouter } from "next/navigation";
import { Lock, User as UserIcon, Users } from "lucide-react";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { cn } from "@/lib/utils";
import { useT } from "@/lib/i18n/client";
import { rich } from "@/lib/i18n/rich";
import { LIST_MINE_DEFAULT, mineParam } from "./_lib/mine";

export const ALL_TEAMS = "all";

export type CrmTeam = { id: string; name: string };

export type CrmQuery = { q?: string; stageId?: string; status?: string };

function href(pathname: string, teamId: string, mineOnly: boolean, extra: CrmQuery, mineDefault: boolean): string {
  const sp = new URLSearchParams();
  if (teamId) sp.set("teamId", teamId);
  // The URL vocabulary the dashboard links emit: mine=1, status=open|won|lost|all, teamId=<id>|all.
  // `mine` is written only when it differs from the surface's default (the list is OFF by default,
  // the board ON), so a bare URL always means "that surface's default". Absent `status` means all.
  const m = mineParam(mineOnly, mineDefault);
  if (m) sp.set("mine", m);
  if (extra.status && extra.status !== "all") sp.set("status", extra.status);
  if (extra.q) sp.set("q", extra.q);
  if (extra.stageId) sp.set("stageId", extra.stageId);
  const s = sp.toString();
  return s ? `${pathname}?${s}` : pathname;
}

export type TeamSwitcherProps = {
  teams: CrmTeam[];
  /** A team id, or ALL_TEAMS. */
  value: string;
  /** The viewer's own team, which is labelled and listed first. */
  myTeamId?: string | null;
  /** The board has stages per team, so it cannot offer "All teams". */
  includeAll?: boolean;
  mineOnly: boolean;
  /** The surface's default for `mine` (board ON, list OFF); decides when `?mine=` is written. */
  mineDefault?: boolean;
  pathname: string;
  query?: CrmQuery;
};

/**
 * EVERY CRM ROLE GETS THIS NOW, not just the owner. The CRM read is company-wide, so "which
 * team's pipeline am I looking at?" is a question a member has for the first time.
 *
 * `teams` arrives with the viewer's own team first (see crmTeamOptions); this only adds the "My
 * team" label to it, and puts "All teams" last where it belongs — it is the widest, least specific
 * answer, and on the list view it is the one that takes the longest to read.
 */
export function CrmTeamSwitcher({
  teams, value, myTeamId, includeAll = false, mineOnly, mineDefault = LIST_MINE_DEFAULT, pathname, query = {},
}: TeamSwitcherProps) {
  const t = useT();
  const router = useRouter();
  const label = (tm: CrmTeam) => (tm.id === myTeamId ? t("{name} (my team)", { name: tm.name }) : tm.name);

  const items: Record<string, string> = Object.fromEntries(teams.map((tm) => [tm.id, label(tm)]));
  if (includeAll) items[ALL_TEAMS] = t("All teams");

  return (
    <div className="flex items-center gap-2">
      <Label htmlFor="crm-team-switcher" className="text-sm text-muted-foreground">{t("Team")}</Label>
      <Select
        items={items}
        value={value}
        onValueChange={(v) => {
          if (v) router.push(href(pathname, v, mineOnly, query, mineDefault));
        }}
      >
        <SelectTrigger id="crm-team-switcher" className="h-8 min-w-44 text-sm">
          <SelectValue placeholder={t("Select team")} />
        </SelectTrigger>
        <SelectContent>
          {teams.map((tm) => (
            <SelectItem key={tm.id} value={tm.id}>{label(tm)}</SelectItem>
          ))}
          {includeAll && <SelectItem value={ALL_TEAMS}>{t("All teams")}</SelectItem>}
        </SelectContent>
      </Select>
    </div>
  );
}

export type MineChipProps = {
  mineOnly: boolean;
  /** The surface's default for `mine` (board ON, list OFF). */
  mineDefault?: boolean;
  teamId: string;
  pathname: string;
  query?: CrmQuery;
};

/**
 * "Only mine". The default is per surface (see crm-view.ts): the list is OFF unless `?mine=1`,
 * the board ON unless `?mine=0`. The chip says which state it is in, in words, because a filter you cannot tell is
 * on or off is worse than no filter.
 */
export function MineChip({ mineOnly, mineDefault = LIST_MINE_DEFAULT, teamId, pathname, query = {} }: MineChipProps) {
  const t = useT();
  const router = useRouter();
  const Icon = mineOnly ? UserIcon : Users;
  return (
    <button
      type="button"
      aria-pressed={mineOnly}
      title={mineOnly ? t("Showing only the leads you own or are assigned to. Click to see everyone's.") : t("Showing everyone's leads. Click to see only the ones you own or are assigned to.")}
      onClick={() => router.push(href(pathname, teamId, !mineOnly, query, mineDefault))}
      className={cn(
        "inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium transition-colors duration-150",
        "cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
        mineOnly
          ? "border-primary bg-primary text-primary-foreground"
          : "border-border bg-background text-muted-foreground hover:text-foreground hover:bg-muted/50",
      )}
    >
      <Icon className="size-3 shrink-0" aria-hidden />
      {mineOnly ? t("Only mine") : t("Everyone's leads")}
    </button>
  );
}

/**
 * The board's "All teams" consolation note. The board cannot honour the choice — a stage set
 * belongs to one team — so instead of silently showing something else, it says which team it fell
 * back to and points at the view that CAN span teams.
 */
export function AllTeamsFallbackNote({ teamName, listHref }: { teamName: string; listHref: string }) {
  const t = useT();
  return (
    <p
      role="status"
      className="flex items-start gap-2 rounded-lg border border-sky-200 bg-sky-50/70 px-3 py-2 text-sm text-sky-900 dark:border-sky-900 dark:bg-sky-950/50 dark:text-sky-200"
    >
      <Lock className="mt-0.5 size-3.5 shrink-0" aria-hidden />
      <span>
        {rich(t("The board shows one team at a time, because pipeline stages belong to a team. Showing {team}. {link} to see every team together."), {
          team: <span className="font-medium">{teamName}</span>,
          link: <a href={listHref} className="underline underline-offset-2">{t("Open the list view")}</a>,
        })}
      </span>
    </p>
  );
}
