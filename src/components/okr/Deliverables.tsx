"use client";
import { useRef, useState } from "react";
import Link from "next/link";
import { toast } from "sonner";
import { CheckCircle2, ChevronLeft, ChevronRight, ListChecks, Loader2, Lock, Pencil, Plus, Target, X, XCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { SortableHead, useTableSort } from "@/components/ui/sortable-head";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { nextQuarter, previousQuarter, quarterLabel, type FiscalQuarter } from "@/lib/fiscal-quarter";
import { useT } from "@/lib/i18n/client";
import type { Translator } from "@/lib/i18n/core";
import { cn } from "@/lib/utils";
import {
  quarterPhase, startMonth, summarize, toRows, type DeliverableBoard, type DeliverableRow, type Outcome,
} from "./deliverable-rows";
import { AttainmentCell, SkippedAccountsBanner, StatusPill, fmtPct, fmtValue, type Aggregation, type Unit } from "./okr-ui";

const MANUAL = "MANUAL";
type Metric = { key: string; label: string; unit: Unit; aggregation: Aggregation };
const OUTCOME_RANK: Record<Outcome, number> = { reached: 0, on_track: 1, at_risk: 2, behind: 3, not_reached: 4, no_data: 5 };

export function Deliverables({
  current, initial, metrics,
}: { current: FiscalQuarter; initial: DeliverableBoard | null; metrics: Metric[] }) {
  const t = useT();
  const [fq, setFq] = useState<FiscalQuarter>(current);
  const [board, setBoard] = useState(initial);
  const [failed, setFailed] = useState(initial === null);
  const [loading, setLoading] = useState(false);
  const [dialog, setDialog] = useState<{ row: DeliverableRow | null } | null>(null);
  const [choosing, setChoosing] = useState(false);
  const request = useRef(0);

  async function load(next: FiscalQuarter) {
    const id = ++request.current;
    if (next.fy !== fq.fy || next.q !== fq.q) setBoard(null);
    setFq(next);
    setLoading(true);
    setFailed(false);
    try {
      const res = await fetch(`/api/okrs?fy=${next.fy}&q=${next.q}`, { cache: "no-store" });
      if (!res.ok) throw new Error(String(res.status));
      const data = (await res.json()) as DeliverableBoard;
      if (id === request.current) setBoard(data); // a slower answer for a quarter already left is dropped
    } catch {
      if (id === request.current) setFailed(true);
    } finally {
      if (id === request.current) setLoading(false);
    }
  }

  const phase = quarterPhase({ ...fq, daysTotal: 0, daysElapsed: 0, closed: false }, current);
  const rows = board ? toRows(board, phase === "past") : [];
  const { rows: sorted, sort } = useTableSort(rows, {
    no: (r) => r.no,
    objective: (r) => r.objective,
    name: (r) => r.name,
    baseline: (r) => r.baseline,
    actual: (r) => r.actual,
    target: (r) => r.target,
    attainment: (r) => r.attainment,
    outcome: (r) => OUTCOME_RANK[r.outcome],
  });
  const stats = summarize(rows);
  const canChoose = board?.canManage === true && board.objectives.some((o) => o.keyResults.length > 0);
  const editable = board?.canManage === true && !board.quarter.closed;

  async function remove(row: DeliverableRow) {
    // Only off the dashboard: the OKR, its target and its figures stay on the OKRs page.
    const res = await fetch(`/api/okrs/key-results/${row.id}`, {
      method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ featured: false }),
    }).catch(() => null);
    if (res?.ok) toast.success(t("Taken off the dashboard. It is still in the OKRs."));
    else toast.error(saveError(res, t));
    await load(fq);
  }

  return (
    <Card>
      <CardHeader className="gap-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0 space-y-1">
            <CardTitle className="flex items-center gap-2 text-base font-semibold">
              <Target className="size-4 text-muted-foreground" aria-hidden="true" />
              <h2>{t("Quarterly deliverables")}</h2>
              {board?.quarter.closed && (
                <span className="inline-flex items-center gap-1 text-xs font-normal text-muted-foreground">
                  <Lock className="size-3" aria-hidden="true" />{t("Closed")}
                </span>
              )}
            </CardTitle>
            <p className="text-sm text-muted-foreground" aria-live="polite">{quarterLabel(fq, t.locale)}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="outline" size="icon-sm" aria-label={t("Previous quarter")} title={t("Previous quarter")} onClick={() => void load(previousQuarter(fq))}>
              <ChevronLeft className="size-4" />
            </Button>
            <Button variant="outline" size="sm" disabled={phase === "current"} onClick={() => void load(current)}>{t("Current quarter")}</Button>
            <Button variant="outline" size="icon-sm" aria-label={t("Next quarter")} title={t("Next quarter")} onClick={() => void load(nextQuarter(fq))}>
              <ChevronRight className="size-4" />
            </Button>
            {canChoose && (
              <Button variant="outline" size="sm" onClick={() => setChoosing(true)}>
                <ListChecks className="size-4" />{t("Choose deliverables")}
              </Button>
            )}
            {editable && (
              <Button size="sm" onClick={() => setDialog({ row: null })}>
                <Plus className="size-4" />{t("Add deliverable")}
              </Button>
            )}
          </div>
        </div>
      </CardHeader>
      <CardContent className={cn("space-y-4", loading && "opacity-60")} aria-busy={loading}>
        {failed ? (
          <p role="alert" className="text-sm text-muted-foreground">
            {t("Couldn't load the deliverables.")}{" "}
            <button type="button" className="font-medium text-foreground underline underline-offset-4" onClick={() => void load(fq)}>{t("Retry")}</button>
          </p>
        ) : !board ? (
          <div className="flex h-32 items-center justify-center"><Loader2 className="size-5 animate-spin text-muted-foreground" aria-label={t("Loading…")} /></div>
        ) : rows.length === 0 ? (
          <p className="rounded-lg border border-dashed border-border py-8 text-center text-sm text-muted-foreground">
            {canChoose ? t("Nothing chosen yet. Use “Choose deliverables” to pick the OKRs that matter most this quarter.")
              : t("No deliverables for this quarter yet.")}
          </p>
        ) : (
          <>
            {board.autoStatus.skippedAccounts > 0 && <SkippedAccountsBanner count={board.autoStatus.skippedAccounts} t={t} />}
            <dl className="grid grid-cols-2 gap-3 lg:grid-cols-4">
              <Stat label={t("Targets reached")} value={t("{done} of {total}", { done: stats.reached, total: stats.total })} share={stats.reached / stats.total} />
              <Stat label={t("Average progress")} value={fmtPct(stats.progress)} share={stats.progress ?? 0} />
              <Stat label={t("On track / at risk / behind")} value={`${stats.onTrack} / ${stats.atRisk} / ${stats.behind}`} />
              <Stat
                label={t("Time passed")}
                value={phase === "past" ? t("Quarter ended") : phase === "future" ? t("Not started yet")
                  : t("Day {day} of {total}", { day: Math.min(board.quarter.daysElapsed + 1, board.quarter.daysTotal), total: board.quarter.daysTotal })}
                share={board.quarter.daysElapsed / board.quarter.daysTotal}
              />
            </dl>
            <div className="overflow-hidden rounded-lg border border-border">
              <Table className="min-w-[56rem]">
                <TableHeader>
                  <TableRow className="bg-muted/40 hover:bg-muted/40">
                    <SortableHead sortKey="no" sort={sort}>#</SortableHead>
                    <SortableHead sortKey="objective" sort={sort}>{t("Objective")}</SortableHead>
                    <SortableHead sortKey="name" sort={sort}>{t("Key result")}</SortableHead>
                    <SortableHead sortKey="baseline" sort={sort} align="right">{t("Actual ({month})", { month: startMonth(fq, t.locale) })}</SortableHead>
                    <SortableHead sortKey="actual" sort={sort} align="right">{t("Current")}</SortableHead>
                    <SortableHead sortKey="target" sort={sort} align="right">{t("Q{q} target", { q: fq.q })}</SortableHead>
                    <SortableHead sortKey="attainment" sort={sort} align="right">{t("Attainment")}</SortableHead>
                    <SortableHead sortKey="outcome" sort={sort}>{t("Status")}</SortableHead>
                    {editable && <TableHead className="w-20"><span className="sr-only">{t("Actions")}</span></TableHead>}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {sorted.map((r) => (
                    <TableRow key={r.id}>
                      <TableCell className="tabular-nums text-muted-foreground">{r.no}</TableCell>
                      <TableCell className="max-w-56 whitespace-normal text-muted-foreground">{r.objective}</TableCell>
                      <TableCell className="max-w-72 whitespace-normal font-medium">{r.name}</TableCell>
                      <TableCell className="text-right tabular-nums">{r.baseline === null ? "—" : fmtValue(r.baseline, r.unit, t.locale)}</TableCell>
                      <TableCell className="text-right font-semibold tabular-nums">{r.actual === null ? "—" : fmtValue(r.actual, r.unit, t.locale)}</TableCell>
                      <TableCell className="text-right tabular-nums">{fmtValue(r.target, r.unit, t.locale)}</TableCell>
                      <TableCell><AttainmentCell value={r.attainment === null ? null : Math.max(0, r.attainment)} t={t} /></TableCell>
                      <TableCell><OutcomePill outcome={r.outcome} t={t} /></TableCell>
                      {editable && (
                        <TableCell className="text-right">
                          <Button variant="ghost" size="icon-sm" aria-label={t("Edit {name}", { name: r.name })} title={t("Edit deliverable")} onClick={() => setDialog({ row: r })}>
                            <Pencil className="size-4" />
                          </Button>
                          <Button variant="ghost" size="icon-sm" aria-label={t("Take {name} off the dashboard", { name: r.name })} title={t("Take off the dashboard")} onClick={() => void remove(r)}>
                            <X className="size-4" />
                          </Button>
                        </TableCell>
                      )}
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          </>
        )}
        <Link href={`/okrs?fy=${fq.fy}&q=${fq.q}`} className="inline-block text-sm font-medium underline underline-offset-4">{t("Manage OKRs")}</Link>
      </CardContent>
      {choosing && board && (
        <ChooseDialog fq={fq} board={board} onClose={() => setChoosing(false)} onSaved={() => { setChoosing(false); void load(fq); }} />
      )}
      {dialog && (
        <DeliverableDialog
          fq={fq} row={dialog.row} metrics={metrics}
          objectives={board?.objectives.map((o) => o.name) ?? []}
          onClose={() => setDialog(null)}
          onSaved={() => { setDialog(null); void load(fq); }}
        />
      )}
    </Card>
  );
}

function ChooseDialog({
  fq, board, onClose, onSaved,
}: { fq: FiscalQuarter; board: DeliverableBoard; onClose: () => void; onSaved: () => void }) {
  const t = useT();
  const [ids, setIds] = useState(() => new Set(board.objectives.flatMap((o) => o.keyResults.filter((k) => k.featured).map((k) => k.id))));
  const [busy, setBusy] = useState(false);

  function toggle(id: string) {
    setIds((cur) => {
      const next = new Set(cur);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    const res = await fetch("/api/okrs/deliverables", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ fiscalYear: fq.fy, quarter: fq.q, ids: [...ids] }),
    }).catch(() => null);
    setBusy(false);
    if (!res?.ok) { toast.error(res?.status === 404 ? t("The OKRs changed meanwhile. Reload the page and choose again.") : saveError(res, t)); return; }
    toast.success(t("Deliverables updated."));
    onSaved();
  }

  return (
    <Dialog open onOpenChange={(o) => { if (!o && !busy) onClose(); }}>
      <DialogContent>
        <form className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-4" onSubmit={(e) => void submit(e)}>
          <DialogHeader>
            <DialogTitle>{t("Choose deliverables")}</DialogTitle>
            <DialogDescription>{t("Tick the OKRs to track at the top of the dashboard. The rest stay on the OKRs page.")}</DialogDescription>
          </DialogHeader>
          <div className="max-h-[55vh] space-y-4 overflow-y-auto pr-1">
            {board.objectives.filter((o) => o.keyResults.length > 0).map((o) => (
              <fieldset key={o.id} className="min-w-0 space-y-1">
                <legend className="text-xs font-medium text-muted-foreground">{o.name}</legend>
                {o.keyResults.map((k) => (
                  <label key={k.id} className="flex cursor-pointer items-start gap-2.5 rounded-md px-2 py-1.5 text-sm hover:bg-muted/60">
                    <input type="checkbox" className="mt-0.5 size-4 shrink-0 accent-primary" checked={ids.has(k.id)} onChange={() => toggle(k.id)} />
                    <span className="min-w-0 flex-1">{k.name}</span>
                    <span className="shrink-0 tabular-nums text-muted-foreground">
                      {t("Q{q} target", { q: fq.q })}: {fmtValue(k.target, k.unit, t.locale)}
                    </span>
                  </label>
                ))}
              </fieldset>
            ))}
          </div>
          <DialogFooter className="items-center">
            <span className="text-sm text-muted-foreground sm:mr-auto" aria-live="polite">{t("{n} chosen", { n: ids.size })}</span>
            <Button type="button" variant="ghost" disabled={busy} onClick={onClose}>{t("Cancel")}</Button>
            <Button type="submit" disabled={busy}>{busy && <Loader2 className="size-4 animate-spin" />}{t("Save")}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function Stat({ label, value, share }: { label: string; value: string; share?: number }) {
  return (
    <div className="rounded-lg border border-border p-3">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="mt-1 text-lg font-semibold tabular-nums">{value}</dd>
      {share !== undefined && (
        <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-muted" aria-hidden="true">
          <div className="h-full rounded-full bg-accent" style={{ width: `${Math.min(1, Math.max(0, share)) * 100}%` }} />
        </div>
      )}
    </div>
  );
}

function OutcomePill({ outcome, t }: { outcome: Outcome; t: Translator }) {
  if (outcome !== "reached" && outcome !== "not_reached") return <StatusPill status={outcome} t={t} />;
  const ok = outcome === "reached";
  const Icon = ok ? CheckCircle2 : XCircle;
  return (
    <span className={cn(
      "inline-flex items-center gap-1 whitespace-nowrap rounded-full border px-2 py-0.5 text-xs font-medium",
      ok ? "border-emerald-600 bg-emerald-600 text-white dark:border-emerald-500 dark:bg-emerald-700"
        : "border-red-300 bg-red-50 text-red-800 dark:border-red-800 dark:bg-red-950 dark:text-red-300",
    )}>
      <Icon className="size-3.5" aria-hidden="true" />{ok ? t("Target reached") : t("Target missed")}
    </span>
  );
}

function saveError(res: Response | null, t: Translator): string {
  if (!res) return t("Could not save. Check the fields and try again.");
  if (res.status === 401) return t("Your session has expired. Sign in again.");
  if (res.status === 409) return t("This quarter is closed, so it can no longer be changed.");
  return t("Could not save. Check the fields and try again.");
}

// "" is "left empty" (null); undefined is "not a number". Accepts 4500, 4 500, 4,500 and 12.5 / 12,5.
export function parseAmount(text: string): number | null | undefined {
  let s = text.trim().replace(/[\s\u00a0]/g, "");
  if (s === "") return null;
  s = /^\d{1,3}(,\d{3})+(\.\d+)?$/.test(s) ? s.replaceAll(",", "") : s.replace(",", ".");
  return /^\d+(\.\d+)?$/.test(s) ? Number(s) : undefined;
}

function DeliverableDialog({
  fq, row, metrics, objectives, onClose, onSaved,
}: {
  fq: FiscalQuarter; row: DeliverableRow | null; metrics: Metric[]; objectives: string[];
  onClose: () => void; onSaved: () => void;
}) {
  const t = useT();
  const str = (n: number | null | undefined) => (n == null ? "" : String(n));
  const [objective, setObjective] = useState(row?.objective ?? "");
  const [name, setName] = useState(row?.name ?? "");
  const [metric, setMetric] = useState(row?.metric ?? MANUAL);
  const [unit, setUnit] = useState<Unit>(row?.unit ?? "COUNT");
  const [baseline, setBaseline] = useState(str(row?.baseline));
  const [actual, setActual] = useState(row?.source === "manual" ? str(row.actual) : "");
  const [target, setTarget] = useState(str(row?.target));
  const [busy, setBusy] = useState(false);
  const [tried, setTried] = useState(false);

  const manual = metric === MANUAL;
  const def = metrics.find((m) => m.key === metric);
  const aggregation: Aggregation = manual ? (row?.metric === MANUAL ? row.aggregation : "LEVEL") : def?.aggregation ?? "LEVEL";
  const level = aggregation === "LEVEL";
  const nums = { baseline: parseAmount(baseline), actual: parseAmount(actual), target: parseAmount(target) };
  const bad = {
    baseline: level && nums.baseline === undefined,
    actual: manual && nums.actual === undefined,
    target: nums.target == null,
  };
  const valid = objective.trim() !== "" && name.trim() !== "" && !bad.baseline && !bad.actual && !bad.target;

  const metricItems: Record<string, string> = {
    [MANUAL]: t("I will type the number myself"),
    ...Object.fromEntries(metrics.map((m) => [m.key, t.dyn(m.label)])),
  };
  const unitItems: Record<Unit, string> = { COUNT: t("Count"), PERCENT: t("Percent"), MONEY: t("Money (₼)") };

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setTried(true);
    if (!valid || busy) return;
    setBusy(true);
    const res = await fetch(row ? `/api/okrs/deliverables/${row.id}` : "/api/okrs/deliverables", {
      method: row ? "PATCH" : "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        ...(row ? {} : { fiscalYear: fq.fy, quarter: fq.q }),
        objective: objective.trim(), name: name.trim(), metric, target: nums.target,
        baseline: level ? nums.baseline : null,
        ...(manual ? { unit, manualActual: nums.actual } : {}),
      }),
    }).catch(() => null);
    setBusy(false);
    if (!res?.ok) { toast.error(saveError(res, t)); return; }
    toast.success(row ? t("Deliverable saved.") : t("Deliverable added."));
    onSaved();
  }

  const number = (id: string, label: string, value: string, set: (v: string) => void, invalid: boolean, placeholder?: string) => (
    <div className="grid content-start gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      <Input id={id} inputMode="decimal" value={value} placeholder={placeholder} onChange={(e) => set(e.target.value)}
        aria-invalid={tried && invalid ? true : undefined} aria-describedby={tried && invalid ? `${id}-err` : undefined} />
      {tried && invalid && <p id={`${id}-err`} role="alert" className="text-xs text-destructive">{t("Enter a number, 0 or more.")}</p>}
    </div>
  );

  return (
    <Dialog open onOpenChange={(o) => { if (!o && !busy) onClose(); }}>
      <DialogContent>
        <form className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-4" onSubmit={(e) => void submit(e)}>
          <DialogHeader>
            <DialogTitle>{row ? t("Edit deliverable") : t("Add deliverable")}</DialogTitle>
            <DialogDescription>{quarterLabel(fq, t.locale)}</DialogDescription>
          </DialogHeader>
          <div className="grid gap-1.5">
            <Label htmlFor="dl-objective">{t("Objective")}</Label>
            <Input id="dl-objective" list="dl-objectives" autoFocus maxLength={200} value={objective} onChange={(e) => setObjective(e.target.value)}
              placeholder={t("Example: Increase user base")} aria-invalid={tried && !objective.trim() ? true : undefined} />
            <datalist id="dl-objectives">{objectives.map((o) => <option key={o} value={o} />)}</datalist>
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="dl-name">{t("Key result")}</Label>
            <Input id="dl-name" maxLength={200} value={name} onChange={(e) => setName(e.target.value)}
              placeholder={t("Example: Total app installs with login")} aria-invalid={tried && !name.trim() ? true : undefined} />
          </div>
          <div className={cn("grid gap-3", manual && "sm:grid-cols-[minmax(0,1fr)_8rem]")}>
            <div className="grid gap-1.5">
              <Label>{t("How it is counted")}</Label>
              <Select items={metricItems} value={metric} onValueChange={(v) => { if (v) setMetric(v); }}>
                <SelectTrigger aria-label={t("How it is counted")} className="w-full"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {Object.entries(metricItems).map(([k, label]) => <SelectItem key={k} value={k}>{label}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            {manual && (
              <div className="grid gap-1.5">
                <Label>{t("Unit")}</Label>
                <Select items={unitItems} value={unit} onValueChange={(v) => { if (v) setUnit(v as Unit); }}>
                  <SelectTrigger aria-label={t("Unit")} className="w-full"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {(Object.keys(unitItems) as Unit[]).map((u) => <SelectItem key={u} value={u}>{unitItems[u]}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
            )}
          </div>
          <p className="-mt-2 text-xs text-muted-foreground">
            {manual ? t("Update the current number here whenever it changes.")
              : aggregation === "SUM" ? t("Counts only what is added during the quarter, starting from 0.")
              : aggregation === "MONTHLY_RATE" ? t("Compares this month's figure with a monthly target.")
              : t("The current number is live. Start and target are running totals.")}
          </p>
          <div className="grid gap-3 sm:grid-cols-3">
            {level && number("dl-baseline", t("Actual ({month})", { month: startMonth(fq, t.locale) }), baseline, setBaseline, bad.baseline,
              !manual && !row ? t("Empty = today's number") : undefined)}
            {manual && number("dl-actual", t("Current"), actual, setActual, bad.actual)}
            {number("dl-target", t("Q{q} target", { q: fq.q }), target, setTarget, bad.target)}
          </div>
          <DialogFooter>
            <Button type="button" variant="ghost" disabled={busy} onClick={onClose}>{t("Cancel")}</Button>
            <Button type="submit" disabled={busy}>
              {busy && <Loader2 className="size-4 animate-spin" />}{row ? t("Save") : t("Add deliverable")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
