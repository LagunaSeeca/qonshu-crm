"use client";

import * as React from "react";
import { MapPin, SearchX, Building2, CheckCheck } from "lucide-react";
import { PageHeader } from "@/components/PageHeader";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { AreaChips, AreaPicker, type AreaSelection } from "./AreaPicker";
import { ProspectPanel } from "./ProspectPanel";
import { ProspectTable } from "./ProspectTable";
import { PromoteDialog, type PromoteFieldErrors, type PromotePayload } from "./PromoteDialog";
import { api, failureMessage } from "./api";
import { toClientRow, type ServiceRowLike } from "./adapt";
import { adoptAreaKey, areaOptions, localAreaKey, type ProspectAttempt, type ProspectRow } from "./types";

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

export function ProspectsView({
  rows: initialRows,
  initialArea,
  initialShowPromoted,
  nowIso,
}: {
  rows: ProspectRow[];
  initialArea: string;
  initialShowPromoted: boolean;
  nowIso: string;
}) {
  const [rows, setRows] = React.useState(initialRows);
  const [area, setArea] = React.useState(initialArea);
  const [showPromoted, setShowPromoted] = React.useState(initialShowPromoted);
  const [search, setSearch] = React.useState("");
  const [openId, setOpenId] = React.useState<string | null>(null);

  const options = React.useMemo(() => areaOptions(rows), [rows]);
  const selected: AreaSelection | null = area
    ? { label: area, key: adoptAreaKey(rows, { key: localAreaKey(area), label: area }) }
    : null;
  // The area's display name as the register already spells it, so a quick-add never re-cases it.
  const areaLabel = selected ? (rows.find((r) => r.areaKey === selected.key)?.area ?? selected.label) : "";

  const inArea = selected ? rows.filter((r) => r.areaKey === selected.key) : [];
  const liveInArea = inArea.filter((r) => !r.promotedLeadId);
  const pool = showPromoted ? inArea : liveInArea;
  const q = search.trim().toLowerCase();
  const shown = q
    ? pool.filter((r) =>
        [r.buildingName, r.address, r.contactName, r.phone, r.email, r.notes].some((v) =>
          v?.toLowerCase().includes(q),
        ),
      )
    : pool;

  function selectArea(s: AreaSelection) {
    setArea(s.label);
    setSearch("");
    replaceUrlParams((p) => p.set("area", s.label));
  }

  function toggleShowPromoted(next: boolean) {
    setShowPromoted(next);
    replaceUrlParams((p) => (next ? p.set("promoted", "1") : p.delete("promoted")));
  }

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
    if (!selected) return setAddError("Choose an area first.");
    if (!name.trim()) return setAddError("Enter a building name.");
    setAddError(null);
    setAdding(true);
    const res = await api("POST", "/api/prospects", { area: areaLabel, buildingName: name.trim() });
    if (!res.ok || !res.body) {
      setAdding(false);
      setAddError(
        res.body?.error === "conflict"
          ? "That building is already on your list."
          : failureMessage(res, "Couldn't add that building. Please try again."),
      );
      return;
    }
    const created = res.body as unknown as ServiceRowLike;
    // The POST returns the bare row; the duplicate warnings only come with the read.
    const read = await api("GET", `/api/prospects/${created.id}`);
    const row: ProspectRow = toClientRow(
      read.ok && read.body
        ? (read.body as unknown as ServiceRowLike)
        : { ...created, warnings: [], attemptCount: 0, lastAttemptAt: null },
      [],
    );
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

  // ---- promote ---------------------------------------------------------------------------------
  const [promoteId, setPromoteId] = React.useState<string | null>(null);
  const [promoting, setPromoting] = React.useState(false);
  const [promoteError, setPromoteError] = React.useState<string | null>(null);
  const [promoteFields, setPromoteFields] = React.useState<PromoteFieldErrors>({});
  const promoteRow = promoteId ? (rows.find((r) => r.id === promoteId) ?? null) : null;

  async function confirmPromote(payload: PromotePayload) {
    if (!promoteRow) return;
    setPromoting(true);
    setPromoteError(null);
    setPromoteFields({});

    // The promote body carries only `nextActivity`, so contact details corrected in the dialog are
    // saved on the prospect FIRST; otherwise the server's own contact check reads the old values.
    const saved = await api("PATCH", `/api/prospects/${promoteRow.id}`, payload.details);
    if (!saved.ok) {
      setPromoting(false);
      setPromoteError(failureMessage(saved, "Couldn't save the contact details. Please try again."));
      return;
    }
    updateRow(promoteRow.id, (r) => ({ ...r, ...payload.details }));

    const res = await api("POST", `/api/prospects/${promoteRow.id}/promote`, {
      nextActivity: payload.nextActivity,
    });
    setPromoting(false);
    if (!res.ok || typeof res.body?.leadId !== "string") {
      setPromoteError(failureMessage(res, "Couldn't promote this building. Please try again."));
      if (res.body?.error === "contact_required" && Array.isArray(res.body.fields)) {
        const labels: Record<string, string> = { contactName: "Contact name", phone: "Phone" };
        const fields: PromoteFieldErrors = {};
        for (const f of res.body.fields as string[]) {
          if (f === "contactName" || f === "phone") fields[f] = `${labels[f]} is required.`;
        }
        setPromoteFields(fields);
      }
      return; // The dialog stays open with everything typed.
    }
    const leadId = res.body.leadId;
    updateRow(promoteRow.id, (r) => ({ ...r, promotedLeadId: leadId, promotedAt: new Date().toISOString() }));
    setPromoteId(null);
    // The panel stays on the row, now read-only with its "Promoted → lead" link, so the outcome is
    // visible without a toast.
    setOpenId(promoteRow.id);
  }

  // ---- render ----------------------------------------------------------------------------------
  const noRowsAnywhere = rows.length === 0;

  let body: React.ReactNode;
  if (!selected) {
    body = noRowsAnywhere ? (
      <EmptyState icon={<MapPin size={32} />} title="No buildings yet">
        Choose an area above to begin — type a district such as Bayil. Buildings you plan to approach
        are listed here, and every call or visit you log is kept against them.
      </EmptyState>
    ) : (
      <EmptyState icon={<MapPin size={32} />} title="Choose an area">
        Pick one of your areas above, or type a new one. The buildings you have planned in it will
        appear here.
      </EmptyState>
    );
  } else if (inArea.length === 0) {
    body = (
      <EmptyState icon={<Building2 size={32} />} title={`Nothing in ${areaLabel} yet`}>
        Add the first building with the row above. It will appear here, ready for you to log outreach.
      </EmptyState>
    );
  } else if (!showPromoted && liveInArea.length === 0) {
    body = (
      <EmptyState icon={<CheckCheck size={32} />} title={`Everything in ${areaLabel} is promoted`}>
        Promoted buildings are leads in the CRM now, so they are hidden here. Turn on Show promoted to
        see them, or add a new building above.
      </EmptyState>
    );
  } else if (shown.length === 0) {
    body = (
      <EmptyState icon={<SearchX size={32} />} title="No buildings match your search">
        <p>
          Nothing in {areaLabel} matches &ldquo;{search.trim()}&rdquo;.
        </p>
        <Button type="button" variant="outline" size="sm" className="mt-3" onClick={() => setSearch("")}>
          Clear search
        </Button>
      </EmptyState>
    );
  } else {
    body = <ProspectTable rows={shown} nowIso={nowIso} onOpen={setOpenId} />;
  }

  return (
    <div className="space-y-5">
      <PageHeader
        title="Prospects"
        subtitle="Buildings you plan to approach, by area — log every call or visit, then promote the ones that go somewhere"
        action={
          <div className="flex items-center gap-2">
            <Switch
              id="show-promoted"
              size="sm"
              checked={showPromoted}
              onCheckedChange={toggleShowPromoted}
            />
            <Label htmlFor="show-promoted" className="text-sm">
              Show promoted
            </Label>
          </div>
        }
      />

      <div className="space-y-3">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
          <AreaPicker options={options} value={selected} onSelect={selectArea} />
          {selected && (
            <div className="w-full sm:w-72">
              <Label htmlFor="prospect-search" className="mb-1.5 block text-xs text-muted-foreground">
                Search
              </Label>
              <Input
                id="prospect-search"
                type="search"
                placeholder="Building, contact, phone…"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </div>
          )}
        </div>
        <AreaChips options={options} activeKey={selected?.key ?? null} onSelect={selectArea} />
      </div>

      {/* Quick add: only the name is required; the area is inherited and cannot be edited here. */}
      <form onSubmit={handleAdd} noValidate className="space-y-1.5">
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
          <Label htmlFor="quick-add-name" className="sr-only">
            Building name
          </Label>
          <Input
            id="quick-add-name"
            ref={nameRef}
            placeholder="Building name — press Enter to add"
            autoComplete="off"
            className="sm:max-w-sm"
            value={name}
            aria-invalid={!!addError}
            aria-describedby={addError ? "quick-add-error" : undefined}
            onChange={(e) => setName(e.target.value)}
          />
          <span className="inline-flex items-center gap-1 self-start rounded-full border border-border bg-muted/40 px-2.5 py-1 text-xs text-muted-foreground sm:self-auto">
            <MapPin size={12} aria-hidden="true" />
            {selected ? `in ${areaLabel}` : "no area chosen"}
          </span>
          <Button type="submit" size="sm">
            {adding ? "Adding…" : "Add"}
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
        onPromote={(id) => {
          setPromoteError(null);
          setPromoteFields({});
          setPromoteId(id);
        }}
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
