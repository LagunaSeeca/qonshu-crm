"use client";

import * as React from "react";
import { MapPin, SearchX, Building2, CheckCheck, ChevronDown, ChevronRight, FilterX } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ProspectPanel } from "./ProspectPanel";
import { ProspectTable } from "./ProspectTable";
import { PromoteDialog, type PromoteFieldErrors, type PromotePayload } from "./PromoteDialog";
import { api, failureMessage } from "./api";
import { toClientRow, type ServiceRowLike } from "./adapt";
import { applyFilters, areaKeyOf, groupRows, DEFAULT_FILTERS, type Filters, type GroupBy } from "./filters";
import { useT } from "@/lib/i18n/client";
import type { MessageKey } from "@/lib/i18n/core";
import { PLAN_NOUN, areaOptions, type ProspectAttempt, type ProspectRow } from "./types";

export type PlanOption = { id: string; name: string };

function EmptyState({
  icon,
  title,
  children,
}: {
  icon: React.ReactNode;
  title: string;
  children: React.ReactNode;
}) {
  // Not role="alert": an empty register is the normal first state, not a failure.
  return (
    <div className="flex flex-col items-center justify-center rounded-lg border border-dashed border-border px-4 py-10 text-center">
      <div className="mb-2 text-muted-foreground opacity-60">{icon}</div>
      <p className="text-sm font-medium">{title}</p>
      <div className="mt-1 max-w-sm text-sm text-muted-foreground">{children}</div>
    </div>
  );
}

function replaceUrlParams(mutate: (p: URLSearchParams) => void) {
  const params = new URLSearchParams(window.location.search);
  mutate(params);
  const qs = params.toString();
  // replaceState, not router.replace: the rows are already here and the server has nothing new to
  // say, so a refetch would only throw away optimistic rows. Next syncs useSearchParams to this.
  window.history.replaceState(null, "", qs ? `?${qs}` : window.location.pathname);
}

type Opt = { value: string; label: string };
/** An option whose label is a dictionary key, translated where it is rendered. */
type KeyOpt = { value: string; label: MessageKey };

function FilterSelect({
  id,
  label,
  value,
  options,
  onChange,
}: {
  id: string;
  label: string;
  value: string;
  options: Opt[];
  onChange(v: string): void;
}) {
  return (
    <div className="min-w-0">
      <Label htmlFor={id} className="mb-1.5 block text-xs text-muted-foreground">
        {label}
      </Label>
      <Select items={options} value={value} onValueChange={(v) => v !== null && onChange(v)}>
        <SelectTrigger id={id} className="w-full sm:w-40">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {options.map((o) => (
            <SelectItem key={o.value} value={o.value}>
              {o.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

const DUE_OPTIONS: KeyOpt[] = [
  { value: "all", label: "All" },
  { value: "overdue", label: "Overdue" },
  { value: "today", label: "Today" },
  { value: "next7", label: "Next 7 days" },
  { value: "none", label: "No date" },
];
const TYPE_OPTIONS: KeyOpt[] = [
  { value: "all", label: "All" },
  { value: "BUSINESS", label: "Business" },
  { value: "RESIDENTIAL", label: "Residential" },
];
const STATUS_OPTIONS: KeyOpt[] = [
  { value: "open", label: "Not promoted" },
  { value: "planned", label: "Planned" },
  { value: "attempted", label: "Attempted" },
  { value: "promoted", label: "Promoted" },
  { value: "all", label: "All" },
];
const GROUP_OPTIONS: readonly GroupBy[] = ["area", "plan", "due"];

export function BuildingsTab({
  rows: initialRows,
  plans,
  nowIso,
  initialFilters = DEFAULT_FILTERS,
  showOwner = false,
}: {
  showOwner?: boolean;
  rows: ProspectRow[];
  plans: PlanOption[];
  nowIso: string;
  initialFilters?: Filters;
}) {
  const t = useT();
  const translated = (opts: KeyOpt[]): Opt[] => opts.map((o) => ({ value: o.value, label: t(o.label) }));
  const groupLabel: Record<GroupBy, string> = { area: t("Area"), plan: PLAN_NOUN, due: t("Due") };
  const [rows, setRows] = React.useState(initialRows);
  const [filters, setFilters] = React.useState<Filters>(initialFilters);
  const [collapsed, setCollapsed] = React.useState<Set<string>>(new Set());
  const [openId, setOpenId] = React.useState<string | null>(null);

  // Every filter is URL-synced, and the default is omitted so a clean URL means a clean view.
  function setFilter<K extends keyof Filters>(key: K, value: Filters[K]) {
    setFilters((f) => ({ ...f, [key]: value }));
    replaceUrlParams((p) => {
      if (value === DEFAULT_FILTERS[key]) p.delete(key);
      else p.set(key, String(value));
    });
  }

  function clearFilters() {
    setFilters((f) => ({ ...DEFAULT_FILTERS, group: f.group }));
    replaceUrlParams((p) => {
      for (const k of ["area", "plan", "due", "type", "status", "q"]) p.delete(k);
    });
  }

  const options = React.useMemo(() => areaOptions(rows), [rows]);
  const areaKey = areaKeyOf(rows, filters.area);
  const areaItems: Opt[] = React.useMemo(() => {
    const items: Opt[] = [{ value: "all", label: t("All areas") }];
    for (const o of options) items.push({ value: o.key, label: o.label });
    // An area from the URL that has no rows yet still needs an entry, or the trigger goes blank.
    if (areaKey && !options.some((o) => o.key === areaKey)) items.push({ value: areaKey, label: filters.area });
    return items;
  }, [options, areaKey, filters.area, t]);
  const planItems: Opt[] = [
    { value: "all", label: t("All plans") },
    { value: "none", label: t("No plan") },
    ...plans.map((p) => ({ value: p.id, label: p.name })),
  ];

  const areaLabel = areaKey ? (rows.find((r) => r.areaKey === areaKey)?.area ?? filters.area) : "";
  // Admin-only person filter. Local state: it narrows what the server already scoped to the team.
  const [ownerFilter, setOwnerFilter] = React.useState("all");
  const ownerItems: Opt[] = React.useMemo(() => {
    const seen = new Map<string, string>();
    for (const r of rows) if (r.ownerId) seen.set(r.ownerId, r.ownerName ?? "—");
    return [{ value: "all", label: t("All owners") }, ...[...seen].map(([value, label]) => ({ value, label }))];
  }, [rows, t]);
  const shown = applyFilters(rows, filters, nowIso).filter((r) => ownerFilter === "all" || r.ownerId === ownerFilter);
  const groups = groupRows(shown, filters.group, nowIso, t);
  const filtered =
    !!filters.area || !!filters.plan || filters.due !== "all" || filters.type !== "all" || filters.status !== "open" || !!filters.q.trim();

  const updateRow = React.useCallback((id: string, fn: (r: ProspectRow) => ProspectRow) => {
    setRows((prev) => prev.map((r) => (r.id === id ? fn(r) : r)));
  }, []);

  // ---- quick add -------------------------------------------------------------------------------
  const nameRef = React.useRef<HTMLInputElement>(null);
  const [name, setName] = React.useState("");
  const [addError, setAddError] = React.useState<string | null>(null);
  const [adding, setAdding] = React.useState(false);

  async function handleAdd(e: React.FormEvent) {
    e.preventDefault();
    if (adding) return;
    if (!name.trim()) return setAddError(t("Enter a building name."));
    setAddError(null);
    setAdding(true);
    // The area is optional now: with an area filter active the building lands in it, otherwise it
    // is saved with no area and can be sorted later.
    const res = await api("POST", "/api/prospects", {
      ...(areaLabel ? { area: areaLabel } : {}),
      buildingName: name.trim(),
      ...(filters.plan && filters.plan !== "none" ? { planId: filters.plan } : {}),
    });
    if (!res.ok || !res.body) {
      setAdding(false);
      setAddError(
        res.body?.error === "conflict"
          ? t("That building is already on your list.")
          : failureMessage(t, res, "Couldn't add that building. Please try again."),
      );
      return;
    }
    const created = res.body as unknown as ServiceRowLike;
    // The POST returns the bare row; the duplicate warnings only come with the read.
    const read = await api("GET", `/api/prospects/${created.id}`);
    const base: ServiceRowLike = read.ok && read.body
      ? (read.body as unknown as ServiceRowLike)
      : { ...created, warnings: [], attemptCount: 0, lastAttemptAt: null };
    const row: ProspectRow = {
      ...toClientRow(base, []),
      planName: plans.find((p) => p.id === base.planId)?.name ?? null,
    };
    setRows((prev) => [row, ...prev]);
    setAdding(false);
    setName("");
    // Back to Name for the next building — and deliberately no toast: the row appearing at the top
    // IS the confirmation, and a toast per row is noise in a rapid-entry loop.
    nameRef.current?.focus();
  }

  // ---- panel -----------------------------------------------------------------------------------
  const openRow = openId ? (rows.find((r) => r.id === openId) ?? null) : null;

  function logAttempt(id: string, a: ProspectAttempt) {
    updateRow(id, (r) => {
      const attempts = [a, ...(r.attempts ?? [])].sort(
        (x, y) => new Date(y.occurredAt).getTime() - new Date(x.occurredAt).getTime(),
      );
      const head = attempts[0];
      return {
        ...r,
        attempts,
        attemptCount: r.attemptCount + 1,
        lastAttempt: { channel: head.channel, outcome: head.outcome, occurredAt: head.occurredAt },
      };
    });
  }

  function removeAttempt(id: string, attemptId: string) {
    updateRow(id, (r) => {
      const attempts = (r.attempts ?? []).filter((a) => a.id !== attemptId);
      const head = attempts[0];
      return {
        ...r,
        attempts,
        attemptCount: Math.max(0, r.attemptCount - 1),
        lastAttempt: head ? { channel: head.channel, outcome: head.outcome, occurredAt: head.occurredAt } : null,
      };
    });
  }

  // ---- make qualified --------------------------------------------------------------------------
  const [promoteId, setPromoteId] = React.useState<string | null>(null);
  const [promoting, setPromoting] = React.useState(false);
  const [promoteError, setPromoteError] = React.useState<string | null>(null);
  const [promoteFields, setPromoteFields] = React.useState<PromoteFieldErrors>({});
  const promoteRow = promoteId ? (rows.find((r) => r.id === promoteId) ?? null) : null;

  function startPromote(id: string) {
    setPromoteError(null);
    setPromoteFields({});
    setPromoteId(id);
  }

  async function confirmPromote(payload: PromotePayload) {
    if (!promoteRow) return;
    setPromoting(true);
    setPromoteError(null);
    setPromoteFields({});

    // The promote body carries only `nextActivity`, so contact details corrected in the dialog are
    // saved on the prospect FIRST; otherwise the server's own contact check reads the old values.
    // The server (not this component) takes the building claim and enforces the stage's gate.
    const saved = await api("PATCH", `/api/prospects/${promoteRow.id}`, payload.details);
    if (!saved.ok) {
      setPromoting(false);
      setPromoteError(failureMessage(t, saved, "Couldn't save the contact details. Please try again."));
      return;
    }
    updateRow(promoteRow.id, (r) => ({ ...r, ...payload.details }));

    const res = await api("POST", `/api/prospects/${promoteRow.id}/promote`, {
      nextActivity: payload.nextActivity,
    });
    setPromoting(false);
    if (!res.ok || typeof res.body?.leadId !== "string") {
      setPromoteError(failureMessage(t, res, "Couldn't move this building to Contacted. Please try again."));
      if (res.body?.error === "contact_required" && Array.isArray(res.body.fields)) {
        const fields: PromoteFieldErrors = {};
        for (const f of res.body.fields as string[]) {
          if (f === "contactName" || f === "phone") fields[f] = f === "phone" ? t("Phone is required.") : t("Contact name is required.");
        }
        setPromoteFields(fields);
      }
      return; // The dialog stays open with everything typed.
    }
    const leadId = res.body.leadId;
    updateRow(promoteRow.id, (r) => ({ ...r, promotedLeadId: leadId, promotedAt: new Date().toISOString() }));
    setPromoteId(null);
    // The panel stays on the row, now read-only with its lead link, so the outcome is visible
    // without a toast.
    setOpenId(promoteRow.id);
  }

  // ---- render ----------------------------------------------------------------------------------
  const scoped = areaKey ? rows.filter((r) => r.areaKey === areaKey) : rows;
  const allPromoted = scoped.length > 0 && scoped.every((r) => r.promotedLeadId);

  let body: React.ReactNode;
  if (rows.length === 0) {
    body = (
      <EmptyState icon={<MapPin size={32} />} title={t("No buildings yet")}>
        {t("Add a building with the row above, or use Plan buildings to list several at once. Buildings you plan to approach are kept here, and every call or visit you log stays against them.")}
      </EmptyState>
    );
  } else if (areaKey && !rows.some((r) => r.areaKey === areaKey)) {
    body = (
      <EmptyState icon={<Building2 size={32} />} title={t("Nothing in {area} yet", { area: areaLabel })}>
        {t("Add the first building with the row above. It will appear here, ready for you to log outreach.")}
      </EmptyState>
    );
  } else if (shown.length === 0 && filters.status === "open" && allPromoted) {
    body = (
      <EmptyState icon={<CheckCheck size={32} />} title={areaLabel ? t("Everything in {area} is promoted", { area: areaLabel }) : t("Everything is promoted")}>
        {t("Promoted buildings are leads in the CRM now, so they are hidden here. Set Status to Promoted or All to see them, or add a new building above.")}
      </EmptyState>
    );
  } else if (shown.length === 0 && filters.q.trim()) {
    body = (
      <EmptyState icon={<SearchX size={32} />} title={t("No buildings match your search")}>
        <p>{t("Nothing matches “{query}”.", { query: filters.q.trim() })}</p>
        <Button type="button" variant="outline" size="sm" className="mt-3" onClick={() => setFilter("q", "")}>
          {t("Clear search")}
        </Button>
      </EmptyState>
    );
  } else if (shown.length === 0) {
    body = (
      <EmptyState icon={<FilterX size={32} />} title={t("No buildings match these filters")}>
        <Button type="button" variant="outline" size="sm" className="mt-3" onClick={clearFilters}>
          {t("Clear filters")}
        </Button>
      </EmptyState>
    );
  } else {
    body = (
      <div className="space-y-4">
        {groups.map((g) => {
          const isOpen = !collapsed.has(g.key);
          const panelId = `group-${filters.group}-${g.key || "none"}`;
          return (
            <section key={g.key} aria-label={g.label}>
              <h3 className="mb-2">
                <button
                  type="button"
                  aria-expanded={isOpen}
                  aria-controls={panelId}
                  onClick={() =>
                    setCollapsed((prev) => {
                      const next = new Set(prev);
                      if (next.has(g.key)) next.delete(g.key);
                      else next.add(g.key);
                      return next;
                    })
                  }
                  className="flex items-center gap-1.5 rounded text-sm font-semibold focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                >
                  {isOpen ? <ChevronDown size={16} aria-hidden="true" /> : <ChevronRight size={16} aria-hidden="true" />}
                  {g.label}{" "}
                  <span className="font-normal text-muted-foreground">({g.rows.length})</span>
                </button>
              </h3>
              {isOpen && (
                <div id={panelId}>
                  <ProspectTable rows={g.rows} nowIso={nowIso} onOpen={setOpenId} onPromote={startPromote} showOwner={showOwner} />
                </div>
              )}
            </section>
          );
        })}
      </div>
    );
  }

  return (
    <div className="space-y-5">
      {/* Filter bar. All client-side: toggling one never refetches. */}
      <div className="space-y-3">
        <div className="flex flex-wrap items-end gap-3">
          {showOwner && (
            <FilterSelect id="f-owner" label={t("Owner")} value={ownerFilter} options={ownerItems} onChange={setOwnerFilter} />
          )}
          <FilterSelect id="f-area" label={t("Area")} value={areaKey || "all"} options={areaItems} onChange={(v) => setFilter("area", v === "all" ? "" : v)} />
          <FilterSelect id="f-plan" label={PLAN_NOUN} value={filters.plan || "all"} options={planItems} onChange={(v) => setFilter("plan", v === "all" ? "" : v)} />
          <FilterSelect id="f-due" label={t("Due")} value={filters.due} options={translated(DUE_OPTIONS)} onChange={(v) => setFilter("due", v as Filters["due"])} />
          <FilterSelect id="f-type" label={t("Type")} value={filters.type} options={translated(TYPE_OPTIONS)} onChange={(v) => setFilter("type", v as Filters["type"])} />
          <FilterSelect id="f-status" label={t("Status")} value={filters.status} options={translated(STATUS_OPTIONS)} onChange={(v) => setFilter("status", v as Filters["status"])} />
          <div className="w-full sm:w-64">
            <Label htmlFor="prospect-search" className="mb-1.5 block text-xs text-muted-foreground">
              {t("Search")}
            </Label>
            <Input
              id="prospect-search"
              type="search"
              placeholder={t("Building, contact, phone…")}
              value={filters.q}
              onChange={(e) => setFilter("q", e.target.value)}
            />
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2" role="group" aria-label={t("Group by")}>
          <span className="text-xs text-muted-foreground">{t("Group by")}</span>
          {GROUP_OPTIONS.map((g) => (
            <Button
              key={g}
              type="button"
              size="sm"
              variant={filters.group === g ? "default" : "outline"}
              aria-pressed={filters.group === g}
              onClick={() => setFilter("group", g)}
            >
              {groupLabel[g]}
            </Button>
          ))}
          {filtered && (
            <Button type="button" size="sm" variant="ghost" onClick={clearFilters}>
              {t("Clear filters")}
            </Button>
          )}
        </div>
      </div>

      {/* Quick add: only the name is required; the active area / plan filter is inherited. */}
      <form onSubmit={handleAdd} noValidate className="space-y-1.5">
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
          <Label htmlFor="quick-add-name" className="sr-only">
            {t("Building name")}
          </Label>
          <Input
            id="quick-add-name"
            ref={nameRef}
            placeholder={t("Building name — press Enter to add")}
            autoComplete="off"
            className="sm:max-w-sm"
            value={name}
            aria-invalid={!!addError}
            aria-describedby={addError ? "quick-add-error" : undefined}
            onChange={(e) => setName(e.target.value)}
          />
          <span className="inline-flex items-center gap-1 self-start rounded-full border border-border bg-muted/40 px-2.5 py-1 text-xs text-muted-foreground sm:self-auto">
            <MapPin size={12} aria-hidden="true" />
            {areaLabel ? t("in {area}", { area: areaLabel }) : t("no area chosen")}
          </span>
          <Button type="submit" size="sm">
            {adding ? t("Adding…") : t("Add")}
          </Button>
        </div>
        {addError && (
          <p id="quick-add-error" role="alert" className="text-xs text-destructive">
            {addError}
          </p>
        )}
      </form>

      {body}

      <ProspectPanel
        row={openRow}
        nowIso={nowIso}
        onClose={() => setOpenId(null)}
        onPatch={(id, patch) => updateRow(id, (r) => ({ ...r, ...patch }))}
        onAttemptLogged={logAttempt}
        onAttemptRemoved={removeAttempt}
        onDeleted={(id) => {
          setRows((prev) => prev.filter((r) => r.id !== id));
          setOpenId(null);
        }}
        onPromote={startPromote}
      />

      {promoteRow && (
        <PromoteDialog
          key={promoteRow.id}
          row={promoteRow}
          open
          submitting={promoting}
          error={promoteError}
          serverFieldErrors={promoteFields}
          nowIso={nowIso}
          onCancel={() => setPromoteId(null)}
          onConfirm={confirmPromote}
        />
      )}
    </div>
  );
}
