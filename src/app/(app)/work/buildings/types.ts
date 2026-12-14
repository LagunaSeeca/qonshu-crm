import { bakuToday } from "@/lib/baku-time";
import type { MessageKey, Translator } from "@/lib/i18n/core";

// THE /api/prospects WIRE CONTRACT, mirrored on the client.
//
// WHY THESE TYPES LIVE HERE AND NOT IN src/lib/tenant. The service and the route handlers are
// written against the same fixed contract in parallel with this page, so the page cannot import
// their types without coupling two work streams that have to compile independently. These are the
// RESPONSE shapes, which is what a client component actually consumes — if the service's own row
// type ever drifts from this file, the route's JSON is the thing that broke, and a test here is
// what says so.
//
// THE WARNING UNION IS CLOSED AND NARROW ON PURPOSE. Each variant carries exactly the fields the
// server is allowed to disclose about somebody else's record, and the renderer is forbidden from
// inferring any more (see warningText below): an ACCOUNT warning has no id, so there is nothing to
// link to, and a LEAD warning's id exists only so the viewer can open the lead they are about to
// duplicate. Widening a variant here is a disclosure decision, not a UI one.

/** Methods of reaching a building. Four, so they render as chips rather than a popup. */
export const OUTREACH_CHANNELS = [
  { value: "CALL", label: "Call" },
  { value: "SMS", label: "SMS" },
  { value: "EMAIL", label: "Email" },
  { value: "VISIT", label: "Visit" },
] as const;

export type OutreachChannel = (typeof OUTREACH_CHANNELS)[number]["value"];

/** Calling is the overwhelmingly common first move, so the log form opens on it. */
export const DEFAULT_CHANNEL: OutreachChannel = "CALL";

export const OUTREACH_OUTCOMES = [
  { value: "NO_ANSWER", label: "No answer" },
  { value: "REACHED", label: "Reached" },
  { value: "CALL_BACK", label: "Call back" },
  { value: "MEETING_ARRANGED", label: "Meeting arranged" },
  { value: "NOT_INTERESTED", label: "Not interested" },
  { value: "WRONG_CONTACT", label: "Wrong contact" },
] as const;

export type OutreachOutcome = (typeof OUTREACH_OUTCOMES)[number]["value"];

export function channelLabel(v: string, t: Translator): string {
  const known = OUTREACH_CHANNELS.find((c) => c.value === v);
  return known ? t(known.label) : v;
}

export function outcomeLabel(v: string, t: Translator): string {
  const known = OUTREACH_OUTCOMES.find((o) => o.value === v);
  return known ? t(known.label) : v;
}

export type ProspectWarning =
  | { kind: "PROSPECT"; ownerName: string }
  | { kind: "LEAD"; ownerName: string; teamName: string; leadId: string }
  | { kind: "ACCOUNT"; name?: string; teamName: string };

/** One logged outreach attempt. `id` is what DELETE .../attempts/[attemptId] addresses. */
export type ProspectAttempt = {
  id: string;
  channel: OutreachChannel;
  outcome: OutreachOutcome;
  note?: string | null;
  /** ISO instant. */
  occurredAt: string;
};

export type ProspectRow = {
  id: string;
  /** Display name of the area, as the person typed it. */
  area: string;
  /** The server's normalised key for `area` — what `?areaKey=` filters on. */
  areaKey: string;
  buildingName: string;
  address?: string | null;
  contactName?: string | null;
  phone?: string | null;
  email?: string | null;
  notes?: string | null;
  status?: string | null;
  buildingType?: "BUSINESS" | "RESIDENTIAL" | null;
  street?: string | null;
  floors?: number | null;
  units?: number | null;
  sourceUrl?: string | null;
  /** ISO instant: the END of the chosen Baku day. */
  dueDate?: string | null;
  planId?: string | null;
  planName?: string | null;
  /** Whose planning row it is. Shown to admins, whose register spans their team. */
  ownerId?: string;
  ownerName?: string | null;
  lastAttempt: { channel: OutreachChannel; outcome: OutreachOutcome; occurredAt: string } | null;
  attemptCount: number;
  /** Non-null once the row has become a lead. Promoted rows are hidden unless `?promoted=1`. */
  promotedLeadId?: string | null;
  promotedAt?: string | null;
  warnings: ProspectWarning[];
  /**
   * The full outreach history, newest-first. OPTIONAL BECAUSE THE CONTRACT DOES NOT PROMISE IT:
   * the row carries `lastAttempt` and `attemptCount` only, and there is no separate attempts GET.
   * The panel renders whatever is here and says so when `attemptCount` disagrees, rather than
   * inventing rows from `lastAttempt` (which has no id and so could not be removed).
   */
  attempts?: ProspectAttempt[];
};

/** `GET /api/prospects` — rows grouped by area. */
export type ProspectsResponse = { areas: { area: string; areaKey: string; rows: ProspectRow[] }[] } | { rows: ProspectRow[] };

/** Flattens either grouping shape into one row list, so the view does not care which it got. */
export function rowsOf(body: ProspectsResponse | null | undefined): ProspectRow[] {
  if (!body) return [];
  if ("rows" in body && Array.isArray(body.rows)) return body.rows;
  if ("areas" in body && Array.isArray(body.areas)) return body.areas.flatMap((a) => a.rows ?? []);
  return [];
}

// ---------------------------------------------------------------------------------------------
// AREAS
// ---------------------------------------------------------------------------------------------

/**
 * A LOCAL stand-in for the server's area key, used ONLY for an area that has no rows yet.
 *
 * The server owns the real key, and the view adopts it the moment a row comes back for that area
 * (adoptAreaKey below). Until then the URL needs *something* stable to carry the selection
 * through a reload, and a locally derived key is better than dropping the selection.
 */
export function localAreaKey(area: string): string {
  return area.trim().toLowerCase().replace(/\s+/g, " ");
}

export type AreaOption = { key: string; label: string; count: number; promotedOnly: boolean };

/** The areas the viewer already has, with how many live (non-promoted) rows each holds. */
export function areaOptions(rows: ProspectRow[]): AreaOption[] {
  const byKey = new Map<string, AreaOption>();
  for (const r of rows) {
    const existing = byKey.get(r.areaKey);
    const live = !r.promotedLeadId;
    if (existing) {
      if (live) existing.count += 1;
      if (live) existing.promotedOnly = false;
    } else {
      byKey.set(r.areaKey, { key: r.areaKey, label: r.area, count: live ? 1 : 0, promotedOnly: !live });
    }
  }
  return [...byKey.values()].sort((a, b) => a.label.localeCompare(b.label));
}

/** Suggestions for the combobox: every area whose label contains the query, case-insensitively. */
export function filterAreas(options: AreaOption[], query: string): AreaOption[] {
  const q = query.trim().toLowerCase();
  if (!q) return options;
  return options.filter((o) => o.label.toLowerCase().includes(q));
}

/** Is `query` already one of the viewer's areas? If not, the picker offers to create it. */
export function isExistingArea(options: AreaOption[], query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return options.some((o) => o.label.trim().toLowerCase() === q);
}

/**
 * Swap a locally derived key for the server's real one once a row for that area exists.
 * Returns the key to use — unchanged when there is nothing to adopt.
 */
export function adoptAreaKey(rows: ProspectRow[], selected: { key: string; label: string }): string {
  if (rows.some((r) => r.areaKey === selected.key)) return selected.key;
  const label = selected.label.trim().toLowerCase();
  const match = rows.find((r) => r.area.trim().toLowerCase() === label);
  return match ? match.areaKey : selected.key;
}

// "Plan" the NOUN is the same word in Azerbaijani. The dictionary key "Plan" is the button, a verb
// ("Planla"), so the noun must not go through t().
export const PLAN_NOUN = "Plan";

// ---------------------------------------------------------------------------------------------
// WARNINGS
// ---------------------------------------------------------------------------------------------

/** account → lead → prospect: strongest reason to stop calling first. */
const WARNING_RANK: Record<ProspectWarning["kind"], number> = { ACCOUNT: 0, LEAD: 1, PROSPECT: 2 };

export function sortWarnings(warnings: readonly ProspectWarning[]): ProspectWarning[] {
  return [...warnings].sort((a, b) => WARNING_RANK[a.kind] - WARNING_RANK[b.kind]);
}

/**
 * The two kinds that mean the building is already SOMEBODY'S: those also mark the row with a solid
 * amber left border, because a second prospect listing is routine and a live lead or a signed
 * account is not.
 */
export function hasStrongWarning(warnings: readonly ProspectWarning[]): boolean {
  return warnings.some((w) => w.kind === "ACCOUNT" || w.kind === "LEAD");
}

/**
 * The warning sentence — EXACTLY the server's fields and nothing else.
 *
 * No id is ever rendered (an ACCOUNT warning has no id at all, and a LEAD's belongs in the link's
 * href, not in prose), and no detail is invented for a field the server left out: an ACCOUNT
 * warning without a name says only which team holds it, because that is all the server told us.
 */
export function warningText(w: ProspectWarning, t: Translator): string {
  switch (w.kind) {
    case "PROSPECT":
      return t("Also listed by {name}", { name: w.ownerName });
    case "LEAD":
      return t("Already a lead: {name} ({team})", { name: w.ownerName, team: w.teamName });
    case "ACCOUNT":
      return w.name
        ? t("Already a client: {name} ({team})", { name: w.name, team: w.teamName })
        : t("Already a client of {team}", { team: w.teamName });
  }
}

/** A stable key for a list of warnings, which have no ids of their own. */
export function warningKey(w: ProspectWarning, i: number): string {
  return `${w.kind}-${i}`;
}

// ---------------------------------------------------------------------------------------------
// DUE DATES
// ---------------------------------------------------------------------------------------------

export type DueBucket = "overdue" | "today" | "next7" | "later" | "done" | "none";

export const DUE_BUCKET_LABELS: Record<DueBucket, MessageKey> = {
  overdue: "Overdue",
  today: "Today",
  next7: "Next 7 days",
  later: "Later",
  done: "Past, attempted",
  none: "No date",
};

/**
 * Overdue = not promoted, due date passed, and NO attempt logged yet (an attempt clears it).
 * `nowIso` is the server's one "now" for the render; this never reads the clock.
 */
export function isRowOverdue(r: Pick<ProspectRow, "promotedLeadId" | "dueDate" | "attemptCount">, nowIso: string): boolean {
  if (r.promotedLeadId || !r.dueDate || r.attemptCount > 0) return false;
  return new Date(r.dueDate).getTime() < new Date(nowIso).getTime();
}

export function dueBucket(r: ProspectRow, nowIso: string): DueBucket {
  if (!r.dueDate) return "none";
  if (isRowOverdue(r, nowIso)) return "overdue";
  const now = new Date(nowIso);
  const today = bakuToday(now);
  const day = bakuToday(new Date(r.dueDate));
  if (day === today) return "today";
  if (day > today && day <= bakuToday(new Date(now.getTime() + 7 * 86_400_000))) return "next7";
  // A past day with an attempt logged is no longer urgent.
  return day > today ? "later" : "done";
}

/** Unpromoted rows that are overdue or due today: the Today tab's strip and the tab badge. */
export function overdueCount(rows: ProspectRow[], nowIso: string): number {
  return rows.filter((r) => isRowOverdue(r, nowIso)).length;
}

export function dueSoonRows(rows: ProspectRow[], nowIso: string): ProspectRow[] {
  return rows
    .filter((r) => {
      if (r.promotedLeadId) return false;
      const b = dueBucket(r, nowIso);
      return b === "overdue" || b === "today";
    })
    .sort((a, b) => new Date(a.dueDate ?? 0).getTime() - new Date(b.dueDate ?? 0).getTime());
}

/** Derived row status for the Status filter. */
export function rowStatus(r: ProspectRow): "planned" | "attempted" | "promoted" {
  if (r.promotedLeadId) return "promoted";
  return r.attemptCount > 0 ? "attempted" : "planned";
}
