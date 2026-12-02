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

export const ALL_TEAMS = "all";

export type CrmTeam = { id: string; name: string };

export type CrmQuery = { q?: string; stageId?: string };

function href(pathname: string, teamId: string, mineOnly: boolean, extra: CrmQuery): string {
  const sp = new URLSearchParams();
  if (teamId) sp.set("teamId", teamId);
  if (!mineOnly) sp.set("mine", "0");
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
  teams, value, myTeamId, includeAll = false, mineOnly, pathname, query = {},
}: TeamSwitcherProps) {
  const router = useRouter();
  const label = (t: CrmTeam) => (t.id === myTeamId ? `${t.name} (my team)` : t.name);

  const items: Record<string, string> = Object.fromEntries(teams.map((t) => [t.id, label(t)]));
  if (includeAll) items[ALL_TEAMS] = "All teams";

  return (
    <div className="flex items-center gap-2">
      <Label htmlFor="crm-team-switcher" className="text-sm text-muted-foreground">Team</Label>
      <Select
        items={items}
        value={value}
        onValueChange={(v) => {
          if (v) router.push(href(pathname, v, mineOnly, query));
        }}
      >
        <SelectTrigger id="crm-team-switcher" className="h-8 min-w-44 text-sm">
          <SelectValue placeholder="Select team" />
        </SelectTrigger>
        <SelectContent>
          {teams.map((t) => (
            <SelectItem key={t.id} value={t.id}>{label(t)}</SelectItem>
          ))}
          {includeAll && <SelectItem value={ALL_TEAMS}>All teams</SelectItem>}
        </SelectContent>
      </Select>
    </div>
  );
}

export type MineChipProps = {
  mineOnly: boolean;
  teamId: string;
  pathname: string;
  query?: CrmQuery;
};

/**
 * "Only mine", ON BY DEFAULT.
 *
 * This is not a convenience filter, it is what keeps the CRM usable after the read went
 * company-wide: unfiltered, a rep's own eight buildings sit somewhere inside every building the
 * company is working. Off, the chip says so in words ("Everyone's leads"), because a filter you
 * cannot tell is off is worse than no filter.
 */
export function MineChip({ mineOnly, teamId, pathname, query = {} }: MineChipProps) {
  const router = useRouter();
  const Icon = mineOnly ? UserIcon : Users;
  return (
    <button
      type="button"
      aria-pressed={mineOnly}
      title={mineOnly ? "Showing only your leads — click to see everyone's" : "Showing everyone's leads — click to see only yours"}
      onClick={() => router.push(href(pathname, teamId, !mineOnly, query))}
      className={cn(
        "inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium transition-colors duration-150",
        "cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
        mineOnly
          ? "border-primary bg-primary text-primary-foreground"
          : "border-border bg-background text-muted-foreground hover:text-foreground hover:bg-muted/50",
      )}
    >
      <Icon className="size-3 shrink-0" aria-hidden />
      {mineOnly ? "Only mine" : "Everyone's leads"}
    </button>
  );
}

/**
 * The board's "All teams" consolation note. The board cannot honour the choice — a stage set
 * belongs to one team — so instead of silently showing something else, it says which team it fell
 * back to and points at the view that CAN span teams.
 */
export function AllTeamsFallbackNote({ teamName, listHref }: { teamName: string; listHref: string }) {
  return (
    <p
      role="status"
      className="flex items-start gap-2 rounded-lg border border-sky-200 bg-sky-50/70 px-3 py-2 text-sm text-sky-900 dark:border-sky-900 dark:bg-sky-950/50 dark:text-sky-200"
    >
      <Lock className="mt-0.5 size-3.5 shrink-0" aria-hidden />
      <span>
        The board shows one team at a time, because pipeline stages belong to a team. Showing{" "}
        <span className="font-medium">{teamName}</span>.{" "}
        <a href={listHref} className="underline underline-offset-2">Open the list view</a> to see
        every team together.
      </span>
    </p>
  );
}
