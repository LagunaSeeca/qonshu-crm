// FILTER + GROUP LOGIC for the buildings register. Pure functions over rows so the tab, the page
// (which parses the URL) and the tests all agree. Nothing here reads the clock: `nowIso` is the
// server's one "now" for the render.

import type { Translator } from "@/lib/i18n/core";
import {
  DUE_BUCKET_LABELS,
  adoptAreaKey,
  dueBucket,
  localAreaKey,
  rowStatus,
  type DueBucket,
  type ProspectRow,
} from "./types";

export type DueFilter = "all" | "overdue" | "today" | "next7" | "none";
export type StatusFilter = "open" | "planned" | "attempted" | "promoted" | "all";
export type TypeFilter = "all" | "BUSINESS" | "RESIDENTIAL";
export type GroupBy = "area" | "plan" | "due";

export type Filters = {
  /** A display name or a key; resolved against the rows with adoptAreaKey. "" = all areas. */
  area: string;
  /** "" = all plans, "none" = unplanned, otherwise a plan id. */
  plan: string;
  due: DueFilter;
  type: TypeFilter;
  /** "open" = planned + attempted: promoted rows are hidden by default. */
  status: StatusFilter;
  q: string;
  group: GroupBy;
};

export const DEFAULT_FILTERS: Filters = {
  area: "",
  plan: "",
  due: "all",
  type: "all",
  status: "open",
  q: "",
  group: "area",
};

function pick<T extends string>(v: unknown, allowed: readonly T[], fallback: T): T {
  return typeof v === "string" && (allowed as readonly string[]).includes(v) ? (v as T) : fallback;
}

/** Search params -> Filters. Unknown values fall back to the default instead of throwing. */
export function parseFilters(sp: Record<string, string | string[] | undefined>): Filters {
  const s = (k: string) => (typeof sp[k] === "string" ? (sp[k] as string).trim() : "");
  return {
    area: s("area"),
    plan: s("plan"),
    due: pick(s("due"), ["all", "overdue", "today", "next7", "none"], "all"),
    type: pick(s("type"), ["all", "BUSINESS", "RESIDENTIAL"], "all"),
    status: pick(s("status"), ["open", "planned", "attempted", "promoted", "all"], "open"),
    q: s("q"),
    group: pick(s("group"), ["area", "plan", "due"], "area"),
  };
}

/** The key the area filter resolves to against the current rows ("" when no area is chosen). */
export function areaKeyOf(rows: ProspectRow[], area: string): string {
  if (!area) return "";
  return adoptAreaKey(rows, { key: localAreaKey(area), label: area });
}

export function applyFilters(rows: ProspectRow[], f: Filters, nowIso: string): ProspectRow[] {
  const areaKey = areaKeyOf(rows, f.area);
  const q = f.q.trim().toLowerCase();
  return rows.filter((r) => {
    if (areaKey && r.areaKey !== areaKey) return false;
    if (f.plan === "none" ? r.planId : f.plan && r.planId !== f.plan) return false;
    if (f.type !== "all" && r.buildingType !== f.type) return false;
    const status = rowStatus(r);
    if (f.status === "open" ? status === "promoted" : f.status !== "all" && status !== f.status) return false;
    if (f.due !== "all") {
      const b = dueBucket(r, nowIso);
      if (f.due === "none" ? r.dueDate : b !== f.due) return false;
    }
    if (q) {
      const hay = [r.buildingName, r.address, r.street, r.contactName, r.phone, r.email, r.notes, r.planName];
      if (!hay.some((v) => v?.toLowerCase().includes(q))) return false;
    }
    return true;
  });
}

export type RowGroup = { key: string; label: string; rows: ProspectRow[] };

const BUCKET_ORDER: DueBucket[] = ["overdue", "today", "next7", "later", "done", "none"];

export function groupRows(rows: ProspectRow[], by: GroupBy, nowIso: string, t: Translator): RowGroup[] {
  const map = new Map<string, RowGroup>();
  for (const r of rows) {
    let key: string;
    let label: string;
    if (by === "area") {
      key = r.areaKey;
      label = r.area || t("No area");
    } else if (by === "plan") {
      key = r.planId ?? "";
      label = r.planName ?? t("No plan");
    } else {
      key = dueBucket(r, nowIso);
      label = t(DUE_BUCKET_LABELS[key as DueBucket]);
    }
    const g = map.get(key) ?? { key, label, rows: [] };
    g.rows.push(r);
    map.set(key, g);
  }
  const groups = [...map.values()];
  if (by === "due") {
    return groups.sort((a, b) => BUCKET_ORDER.indexOf(a.key as DueBucket) - BUCKET_ORDER.indexOf(b.key as DueBucket));
  }
  // The unlabelled group ("No area" / "No plan") always last.
  return groups.sort((a, b) => (a.key === "" ? 1 : b.key === "" ? -1 : a.label.localeCompare(b.label)));
}
