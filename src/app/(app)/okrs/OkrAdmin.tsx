"use client";
import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import {
  ArrowDown,
  ArrowUp,
  ChevronLeft,
  ChevronRight,
  Loader2,
  Lock,
  Pencil,
  Plus,
  Target,
  Trash2,
} from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  ActualSuffix, CadenceChip, MonthCell, SkippedAccountsBanner, SourceBadge, StatusPill, WeightsWarning, fmtPct, fmtScore, fmtValue,
  type Aggregation, type Status, type Unit,
} from "@/components/okr/okr-ui";
import { quarterLabel } from "@/lib/fiscal-quarter";
import { cn } from "@/lib/utils";


type KeyResult = {
  id: string;
  name: string;
  metric: string;
  isAuto: boolean;
  unit: Unit;
  aggregation: Aggregation;
  weight: number;
  target: number;
  baseline: number | null;
  monthTarget: number | null;
  weekTarget: number | null;
  expectedToDate: number | null;
  actual: number | null;
  attainment: number | null;
  status: Status;
  // Absent for a caller without money access (the server omits the key); the UI never reads it.
  money?: boolean;
  source: "auto" | "manual" | "frozen";
};
type Objective = {
  id: string;
  name: string;
  score: number | null;
  weightsSum: number;
  weightsWarning: boolean;
  keyResults: KeyResult[];
};
type Board = {
  quarter: {
    fy: number;
    q: 1 | 2 | 3 | 4;
    label: string;
    start: string;
    end: string;
    daysTotal: number;
    daysElapsed: number;
    closed: boolean;
  };
  canManage: boolean;
  score: number | null;
  objectives: Objective[];
  autoStatus: { skippedAccounts: number };
};
type MetricOption = { key: string; label: string; unit: Unit; aggregation: Aggregation; money: boolean };

// The canonical sentinel the service stores for a hand-filled key result. The server matches it
// case-insensitively, so older rows may hold "manual"; always test with isManualMetric().
const MANUAL_METRIC = "MANUAL";
const isManualMetric = (metric: string) => metric.trim().toUpperCase() === MANUAL_METRIC;

const UNIT_LABEL: Record<Unit, string> = { COUNT: "Count", PERCENT: "Percent", MONEY: "Money (₼)" };
const AGG_LABEL: Record<Aggregation, string> = {
  SUM: "Quarterly total",
  MONTHLY_RATE: "Per-month rate",
  LEVEL: "Level to reach",
};


// ---- error messages ---------------------------------------------------------------------------

async function failure(res: Response, what: string): Promise<string> {
  let detail = "";
  try {
    const j = (await res.json()) as { error?: unknown; message?: unknown };
    const d = j.error ?? j.message;
    if (typeof d === "string") detail = d;
  } catch {
    /* body is not JSON */
  }
  switch (res.status) {
    case 400:
      return `${what}: the values were not accepted${detail ? ` (${detail})` : ""}. Check the fields and try again.`;
    case 401:
      return "Your session has expired. Sign in again.";
    case 403:
      return `You do not have permission to ${what.toLowerCase()}.`;
    case 404:
      return `${what}: that item no longer exists. The board has been refreshed.`;
    case 409:
      return `${what}: this quarter is closed or the item changed underneath you${detail ? ` (${detail})` : ""}. The board has been refreshed.`;
    default:
      return `${what} failed (error ${res.status}). Try again.`;
  }
}

// ---- small presentational pieces --------------------------------------------------------------


// ---- main component ---------------------------------------------------------------------------

type Dlg =
  | { kind: "objective"; obj?: Objective }
  | { kind: "kr"; objective: Objective; kr?: KeyResult }
  | { kind: "deleteObjective"; obj: Objective }
  | { kind: "deleteKr"; kr: KeyResult }
  | { kind: "close" }
  | null;

export function OkrAdmin({ initialFy, initialQ }: { initialFy: number; initialQ: number }) {
  const router = useRouter();
  const [fq, setFq] = useState({ fy: initialFy, q: initialQ });
  const [board, setBoard] = useState<Board | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [dlg, setDlg] = useState<Dlg>(null);
  const [busy, setBusy] = useState(false);
  const [metrics, setMetrics] = useState<MetricOption[]>([]);

  // Pure fetch: returns an outcome and sets no state, so the effect below can apply it from a
  // promise callback rather than synchronously in its body.
  const fetchBoard = useCallback(
    async (signal?: AbortSignal): Promise<{ board: Board } | { error: string } | null> => {
      try {
        const res = await fetch(`/api/okrs?fy=${fq.fy}&q=${fq.q}`, { signal });
        if (!res.ok) return { error: await failure(res, "Load OKRs") };
        const j: unknown = await res.json();
        // Validate at the boundary: a board is an object carrying an objectives array.
        if (!j || typeof j !== "object" || !Array.isArray((j as { objectives?: unknown }).objectives)) {
          return { error: "Load OKRs: the server sent an unexpected response. Try again." };
        }
        return { board: j as Board };
      } catch (e) {
        if ((e as Error).name === "AbortError") return null;
        return { error: "Could not reach the server. Check your connection and try again." };
      }
    },
    [fq],
  );

  const apply = useCallback((out: Awaited<ReturnType<typeof fetchBoard>>) => {
    if (!out) return;
    if ("board" in out) {
      setBoard(out.board);
      setLoadError(null);
    } else {
      setLoadError(out.error);
    }
    setLoading(false);
  }, []);

  const load = useCallback(async () => apply(await fetchBoard()), [apply, fetchBoard]);

  useEffect(() => {
    // `loading` is raised by whatever changes the quarter (move) or retries, not here.
    const ac = new AbortController();
    void fetchBoard(ac.signal).then((out) => { if (!ac.signal.aborted) apply(out); });
    return () => ac.abort();
  }, [fetchBoard, apply]);

  const canManage = board?.canManage === true;

  // The metric catalogue is only needed by the key-result form, so only managers fetch it.
  useEffect(() => {
    if (!canManage) return;
    void fetch("/api/okrs/metrics")
      .then((r) => (r.ok ? r.json() : null))
      .then((j: unknown) => {
        // The route answers { metrics: [...] }. Validate the shape; a type annotation on an `any`
        // body checks nothing and a non-array here would crash the key-result dialog.
        const list = (j as { metrics?: unknown } | null)?.metrics;
        setMetrics(Array.isArray(list) ? (list as MetricOption[]) : []);
      })
      .catch(() => setMetrics([]));
  }, [canManage]);

  function move(delta: -1 | 1) {
    setLoading(true);
    // Q1..Q4 -> next/previous with the FY rolling at the Q4/Q1 boundary.
    setFq((cur) => {
      let q = cur.q + delta;
      let fy = cur.fy;
      if (q > 4) { q = 1; fy += 1; }
      if (q < 1) { q = 4; fy -= 1; }
      return { fy, q };
    });
  }

  async function send(method: string, url: string, body: unknown, what: string, ok: string): Promise<boolean> {
    setBusy(true);
    try {
      const res = await fetch(url, {
        method,
        headers: { "content-type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      if (res.ok) {
        toast.success(ok);
        await load();
        router.refresh();
        return true;
      }
      toast.error(await failure(res, what));
      if (res.status === 404 || res.status === 409) {
        await load();
        router.refresh();
      }
      return false;
    } catch {
      toast.error(`${what} failed. Could not reach the server.`);
      return false;
    } finally {
      setBusy(false);
    }
  }

  const quarter = board?.quarter;
  const closed = quarter?.closed === true;
  const editable = canManage && !closed;
  const pct = quarter ? Math.min(100, Math.max(0, (quarter.daysElapsed / Math.max(1, quarter.daysTotal)) * 100)) : 0;
  const label = quarter?.label ?? quarterLabel({ fy: fq.fy, q: fq.q as 1 | 2 | 3 | 4 });

  return (
    <div className="space-y-5">
      {/* Quarter picker + progress */}
      <Card>
        <CardContent className="space-y-3 pt-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <Button type="button" size="icon" variant="outline" onClick={() => move(-1)} aria-label="Previous quarter">
                <ChevronLeft className="size-4" aria-hidden="true" />
              </Button>
              <span className="min-w-[15rem] text-center text-sm font-semibold" aria-live="polite">{label}</span>
              <Button type="button" size="icon" variant="outline" onClick={() => move(1)} aria-label="Next quarter">
                <ChevronRight className="size-4" aria-hidden="true" />
              </Button>
              {closed && (
                <Badge variant="outline" className="gap-1">
                  <Lock className="size-3" aria-hidden="true" />
                  Closed
                </Badge>
              )}
            </div>
            <div className="flex items-center gap-3">
              {board && (
                <div className="text-sm text-muted-foreground">
                  Quarter score <span className="font-semibold tabular-nums text-foreground">{fmtScore(board.score)}</span>
                </div>
              )}
              {editable && (
                <Button type="button" size="sm" variant="destructive" onClick={() => setDlg({ kind: "close" })}>
                  <Lock className="mr-2 size-4" aria-hidden="true" />
                  Close quarter
                </Button>
              )}
            </div>
          </div>
          {quarter && (
            <div className="space-y-1.5">
              <div className="text-xs text-muted-foreground">
                Day {Math.min(quarter.daysElapsed, quarter.daysTotal)} of {quarter.daysTotal}
              </div>
              <div
                className="h-1.5 w-full overflow-hidden rounded-full bg-muted"
                role="progressbar"
                aria-label="Quarter progress"
                aria-valuemin={0}
                aria-valuemax={quarter.daysTotal}
                aria-valuenow={Math.min(quarter.daysElapsed, quarter.daysTotal)}
              >
                <div className="h-full rounded-full bg-accent" style={{ width: `${pct}%` }} />
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      {board && board.autoStatus.skippedAccounts > 0 && <SkippedAccountsBanner count={board.autoStatus.skippedAccounts} />}

      {loading && !board ? (
        <div className="space-y-3">
          <Skeleton className="h-32 w-full" />
          <Skeleton className="h-32 w-full" />
        </div>
      ) : loadError && !board ? (
        <div role="alert" className="space-y-3 rounded-md border border-destructive/40 bg-destructive/5 p-4 text-sm">
          <p>{loadError}</p>
          <Button type="button" size="sm" variant="outline" onClick={() => { setLoading(true); void load(); }}>
            Try again
          </Button>
        </div>
      ) : board && board.objectives.length === 0 ? (
        <Card>
          <CardContent className="flex flex-col items-center gap-3 py-10 text-center">
            <Target className="size-8 text-muted-foreground" aria-hidden="true" />
            <p className="max-w-md text-sm text-muted-foreground">
              An <span className="font-medium text-foreground">Objective</span> is a goal for the quarter; its{" "}
              <span className="font-medium text-foreground">Key Results</span> are the measurable targets that say whether you reached it.
            </p>
            {editable ? (
              <Button type="button" size="sm" onClick={() => setDlg({ kind: "objective" })}>
                <Plus className="mr-2 size-4" aria-hidden="true" />
                Add objective
              </Button>
            ) : (
              <p className="text-xs text-muted-foreground">No objectives have been set for this quarter.</p>
            )}
          </CardContent>
        </Card>
      ) : (
        board && (
          <div className={cn("space-y-5", loading && "opacity-60")} aria-busy={loading}>
            {loadError && <p role="alert" className="text-sm text-destructive">{loadError}</p>}
            {board.objectives.map((obj, i) => (
              <ObjectiveCard
                key={obj.id}
                obj={obj}
                index={i}
                count={board.objectives.length}
                editable={editable}
                busy={busy}
                onEdit={() => setDlg({ kind: "objective", obj })}
                onDelete={() => setDlg({ kind: "deleteObjective", obj })}
                onMove={(d) =>
                  void send("PATCH", `/api/okrs/objectives/${obj.id}`, { position: i + d }, "Reorder objective", "Order updated.")
                }
                onAddKr={() => setDlg({ kind: "kr", objective: obj })}
                onEditKr={(kr) => setDlg({ kind: "kr", objective: obj, kr })}
                onDeleteKr={(kr) => setDlg({ kind: "deleteKr", kr })}
                onSaveActual={(kr, value) =>
                  // `null` CLEARS the actual back to no-data; a number sets it. Never `undefined`
                  // (key omitted = "do not touch"), so the two cannot collapse.
                  send("PATCH", `/api/okrs/key-results/${kr.id}`, { manualActual: value }, "Save actual", "Actual saved.")
                }
              />
            ))}
            {editable && (
              <Button type="button" size="sm" variant="outline" onClick={() => setDlg({ kind: "objective" })}>
                <Plus className="mr-2 size-4" aria-hidden="true" />
                Add objective
              </Button>
            )}
          </div>
        )
      )}

      {/* Dialogs — only ever mounted for managers. */}
      {editable && dlg?.kind === "objective" && (
        <ObjectiveDialog
          obj={dlg.obj}
          busy={busy}
          onClose={() => setDlg(null)}
          onSubmit={async (name) => {
            const ok = dlg.obj
              ? await send("PATCH", `/api/okrs/objectives/${dlg.obj.id}`, { name }, "Rename objective", "Objective renamed.")
              : await send("POST", "/api/okrs/objectives", { name, fiscalYear: fq.fy, quarter: fq.q }, "Add objective", "Objective added.");
            if (ok) setDlg(null);
          }}
        />
      )}
      {editable && dlg?.kind === "kr" && (
        <KeyResultDialog
          kr={dlg.kr}
          metrics={metrics}
          busy={busy}
          onClose={() => setDlg(null)}
          onSubmit={async (body) => {
            const ok = dlg.kr
              ? await send("PATCH", `/api/okrs/key-results/${dlg.kr.id}`, body, "Update key result", "Key result updated.")
              : await send("POST", "/api/okrs/key-results", { objectiveId: dlg.objective.id, ...body }, "Add key result", "Key result added.");
            if (ok) setDlg(null);
          }}
        />
      )}
      <ConfirmDialog
        open={editable && dlg?.kind === "deleteObjective"}
        title="Delete this objective?"
        body={
          dlg?.kind === "deleteObjective"
            ? `"${dlg.obj.name}" and its ${dlg.obj.keyResults.length} key result${dlg.obj.keyResults.length === 1 ? "" : "s"} will be deleted with it. This cannot be undone.`
            : ""
        }
        confirmLabel="Delete objective"
        busy={busy}
        onClose={() => setDlg(null)}
        onConfirm={async () => {
          if (dlg?.kind !== "deleteObjective") return;
          if (await send("DELETE", `/api/okrs/objectives/${dlg.obj.id}`, undefined, "Delete objective", "Objective deleted.")) setDlg(null);
        }}
      />
      <ConfirmDialog
        open={editable && dlg?.kind === "deleteKr"}
        title="Delete this key result?"
        body={dlg?.kind === "deleteKr" ? `"${dlg.kr.name}" and any actual entered for it will be deleted. This cannot be undone.` : ""}
        confirmLabel="Delete key result"
        busy={busy}
        onClose={() => setDlg(null)}
        onConfirm={async () => {
          if (dlg?.kind !== "deleteKr") return;
          if (await send("DELETE", `/api/okrs/key-results/${dlg.kr.id}`, undefined, "Delete key result", "Key result deleted.")) setDlg(null);
        }}
      />
      <ConfirmDialog
        open={editable && dlg?.kind === "close"}
        title={`Close ${label}?`}
        body="Closing freezes every figure for this quarter permanently, so the numbers stop moving. Automatic metrics will no longer update and actuals can no longer be edited. This cannot be undone."
        confirmLabel="Close quarter"
        busy={busy}
        onClose={() => setDlg(null)}
        onConfirm={async () => {
          if (await send("POST", "/api/okrs/close", { fy: fq.fy, q: fq.q }, "Close quarter", "Quarter closed. Figures are now frozen.")) setDlg(null);
        }}
      />
    </div>
  );
}

// ---- objective card ---------------------------------------------------------------------------

function ObjectiveCard({
  obj, index, count, editable, busy, onEdit, onDelete, onMove, onAddKr, onEditKr, onDeleteKr, onSaveActual,
}: {
  obj: Objective;
  index: number;
  count: number;
  editable: boolean;
  busy: boolean;
  onEdit: () => void;
  onDelete: () => void;
  onMove: (d: -1 | 1) => void;
  onAddKr: () => void;
  onEditKr: (kr: KeyResult) => void;
  onDeleteKr: (kr: KeyResult) => void;
  onSaveActual: (kr: KeyResult, value: number | null) => Promise<boolean>;
}) {
  return (
    <Card>
      <CardHeader className="space-y-2 border-b border-border pb-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <CardTitle className="flex min-w-0 items-center gap-2 text-base font-semibold">
            <Target className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
            <span className="truncate">{obj.name}</span>
            <span className="shrink-0 text-sm font-normal text-muted-foreground">
              score <span className="font-semibold tabular-nums text-foreground">{fmtScore(obj.score)}</span>
            </span>
          </CardTitle>
          {editable && (
            <div className="flex items-center gap-1">
              <Button type="button" size="icon" variant="ghost" disabled={busy || index === 0} onClick={() => onMove(-1)} aria-label={`Move ${obj.name} up`}>
                <ArrowUp className="size-4" aria-hidden="true" />
              </Button>
              <Button type="button" size="icon" variant="ghost" disabled={busy || index === count - 1} onClick={() => onMove(1)} aria-label={`Move ${obj.name} down`}>
                <ArrowDown className="size-4" aria-hidden="true" />
              </Button>
              <Button type="button" size="icon" variant="ghost" onClick={onEdit} aria-label={`Rename ${obj.name}`}>
                <Pencil className="size-4" aria-hidden="true" />
              </Button>
              <Button type="button" size="icon" variant="ghost" onClick={onDelete} aria-label={`Delete ${obj.name}`}>
                <Trash2 className="size-4" aria-hidden="true" />
              </Button>
            </div>
          )}
        </div>
        {obj.weightsWarning && <WeightsWarning sum={obj.weightsSum} />}
      </CardHeader>
      <CardContent className="space-y-3 pt-4">
        {obj.keyResults.length === 0 ? (
          <p className="text-sm text-muted-foreground">No key results yet.</p>
        ) : (
          <>
            {/* Desktop table */}
            <div className="hidden overflow-x-auto md:block">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-border text-left text-xs text-muted-foreground">
                    <th className="py-2 pr-3 font-medium">Key result</th>
                    <th className="px-3 py-2 text-right font-medium">Weight</th>
                    <th className="px-3 py-2 font-medium">Target</th>
                    <th className="px-3 py-2 font-medium">This month</th>
                    <th className="px-3 py-2 text-right font-medium">Expected by today</th>
                    <th className="px-3 py-2 font-medium">Actual</th>
                    <th className="px-3 py-2 text-right font-medium">Attainment</th>
                    <th className="px-3 py-2 font-medium">Status</th>
                    {editable && <th className="py-2 pl-3"><span className="sr-only">Actions</span></th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {obj.keyResults.map((kr) => (
                    <tr key={kr.id} className="align-top">
                      <td className="py-3 pr-3">
                        <div className="font-medium text-foreground">{kr.name}</div>
                        <div className="mt-1"><SourceBadge kr={kr} /></div>
                      </td>
                      <td className="px-3 py-3 text-right tabular-nums">{kr.weight}%</td>
                      <td className="px-3 py-3"><TargetCell kr={kr} /></td>
                      <td className="px-3 py-3"><MonthCell kr={kr} /></td>
                      <td className="px-3 py-3 text-right tabular-nums">{kr.expectedToDate == null ? "—" : fmtValue(kr.expectedToDate, kr.unit)}</td>
                      <td className="px-3 py-3"><ActualCell kr={kr} editable={editable} onSave={onSaveActual} /></td>
                      <td className="px-3 py-3 text-right tabular-nums">{fmtPct(kr.attainment)}</td>
                      <td className="px-3 py-3"><StatusPill status={kr.status} /></td>
                      {editable && (
                        <td className="py-3 pl-3">
                          <KrActions kr={kr} onEdit={onEditKr} onDelete={onDeleteKr} />
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {/* Mobile cards */}
            <ul className="space-y-3 md:hidden">
              {obj.keyResults.map((kr) => (
                <li key={kr.id} className="space-y-3 rounded-lg border border-border p-3">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="font-medium text-foreground">{kr.name}</div>
                      <div className="mt-1"><SourceBadge kr={kr} /></div>
                    </div>
                    <StatusPill status={kr.status} />
                  </div>
                  <dl className="grid grid-cols-2 gap-x-3 gap-y-2 text-sm">
                    <Field label="Weight">{kr.weight}%</Field>
                    <Field label="Attainment"><span className="tabular-nums">{fmtPct(kr.attainment)}</span></Field>
                    <Field label="Target"><TargetCell kr={kr} /></Field>
                    <Field label="This month"><MonthCell kr={kr} /></Field>
                    <Field label="Expected by today">
                      <span className="tabular-nums">{kr.expectedToDate == null ? "—" : fmtValue(kr.expectedToDate, kr.unit)}</span>
                    </Field>
                    <Field label="Actual"><ActualCell kr={kr} editable={editable} onSave={onSaveActual} /></Field>
                  </dl>
                  {editable && <KrActions kr={kr} onEdit={onEditKr} onDelete={onDeleteKr} />}
                </li>
              ))}
            </ul>
          </>
        )}
        {editable && (
          <Button type="button" size="sm" variant="outline" onClick={onAddKr}>
            <Plus className="mr-2 size-4" aria-hidden="true" />
            Add key result
          </Button>
        )}
      </CardContent>
    </Card>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0 space-y-0.5">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

function TargetCell({ kr }: { kr: KeyResult }) {
  return <CadenceChip value={kr.target} unit={kr.unit} aggregation={kr.aggregation} />;
}


function KrActions({ kr, onEdit, onDelete }: { kr: KeyResult; onEdit: (kr: KeyResult) => void; onDelete: (kr: KeyResult) => void }) {
  return (
    <div className="flex items-center justify-end gap-1">
      <Button type="button" size="icon" variant="ghost" onClick={() => onEdit(kr)} aria-label={`Edit ${kr.name}`}>
        <Pencil className="size-4" aria-hidden="true" />
      </Button>
      <Button type="button" size="icon" variant="ghost" onClick={() => onDelete(kr)} aria-label={`Delete ${kr.name}`}>
        <Trash2 className="size-4" aria-hidden="true" />
      </Button>
    </div>
  );
}

// ---- actual cell (inline edit for MANUAL rows only) -------------------------------------------

function ActualCell({
  kr, editable, onSave,
}: { kr: KeyResult; editable: boolean; onSave: (kr: KeyResult, value: number | null) => Promise<boolean> }) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState("");
  const [saving, setSaving] = useState(false);

  const shown =
    kr.actual == null ? (
      <span className="text-muted-foreground">—</span>
    ) : (
      <span className="tabular-nums">
        {fmtValue(kr.actual, kr.unit)}
        <ActualSuffix aggregation={kr.aggregation} />
      </span>
    );

  if (kr.isAuto) {
    return (
      <div>
        {shown}
        <div className="text-[11px] text-muted-foreground">Updates itself</div>
      </div>
    );
  }

  if (!editing) {
    return (
      <div className="flex items-center gap-1">
        {shown}
        {editable && (
          <Button
            type="button"
            size="icon"
            variant="ghost"
            className="size-7"
            aria-label={`Enter actual for ${kr.name}`}
            onClick={() => { setText(kr.actual == null ? "" : String(kr.actual)); setEditing(true); }}
          >
            <Pencil className="size-3.5" aria-hidden="true" />
          </Button>
        )}
      </div>
    );
  }

  const parsed = text.trim() === "" ? NaN : Number(text);
  async function save(value: number | null) {
    if (value !== null && !Number.isFinite(value)) return;
    setSaving(true);
    const ok = await onSave(kr, value);
    setSaving(false);
    if (ok) setEditing(false);
  }
  return (
    <form className="flex items-center gap-1" onSubmit={(e) => { e.preventDefault(); void save(parsed); }}>
      <Input
        autoFocus
        inputMode="decimal"
        value={text}
        onChange={(e) => setText(e.target.value)}
        className="h-8 w-24"
        aria-label={`Actual for ${kr.name}${kr.unit === "MONEY" ? " in ₼" : kr.unit === "PERCENT" ? " in %" : ""}`}
        onKeyDown={(e) => { if (e.key === "Escape") setEditing(false); }}
      />
      <Button type="submit" size="sm" disabled={saving || !Number.isFinite(parsed)}>
        {saving && <Loader2 className="mr-1 size-3.5 animate-spin" aria-hidden="true" />}
        Save
      </Button>
      {kr.actual != null && (
        <Button
          type="button"
          size="sm"
          variant="ghost"
          disabled={saving}
          aria-label={`Clear actual for ${kr.name}`}
          onClick={() => void save(null)}
        >
          Clear
        </Button>
      )}
      <Button type="button" size="sm" variant="ghost" disabled={saving} onClick={() => setEditing(false)}>
        Cancel
      </Button>
    </form>
  );
}

// ---- dialogs ----------------------------------------------------------------------------------

function ConfirmDialog({
  open, title, body, confirmLabel, busy, onClose, onConfirm,
}: {
  open: boolean;
  title: string;
  body: string;
  confirmLabel: string;
  busy: boolean;
  onClose: () => void;
  onConfirm: () => void | Promise<void>;
}) {
  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o && !busy) onClose(); }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{body}</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button type="button" variant="ghost" disabled={busy} onClick={onClose}>Cancel</Button>
          <Button type="button" variant="destructive" disabled={busy} onClick={() => void onConfirm()}>
            {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            {confirmLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ObjectiveDialog({
  obj, busy, onClose, onSubmit,
}: { obj?: Objective; busy: boolean; onClose: () => void; onSubmit: (name: string) => Promise<void> }) {
  const [name, setName] = useState(obj?.name ?? "");
  const trimmed = name.trim();
  return (
    <Dialog open onOpenChange={(o) => { if (!o && !busy) onClose(); }}>
      <DialogContent>
        <form onSubmit={(e) => { e.preventDefault(); if (trimmed) void onSubmit(trimmed); }} className="grid gap-4">
          <DialogHeader>
            <DialogTitle>{obj ? "Rename objective" : "Add objective"}</DialogTitle>
            <DialogDescription>A goal for the quarter. You add its key results next.</DialogDescription>
          </DialogHeader>
          <div className="grid gap-1.5">
            <Label htmlFor="okr-obj-name">Name</Label>
            <Input id="okr-obj-name" autoFocus value={name} maxLength={200} onChange={(e) => setName(e.target.value)} />
          </div>
          <DialogFooter>
            <Button type="button" variant="ghost" disabled={busy} onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={busy || !trimmed}>
              {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              {obj ? "Save" : "Add objective"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

type KrBody = {
  name: string;
  metric: string;
  unit?: Unit;
  aggregation?: Aggregation;
  target: number;
  weight: number;
};

function KeyResultDialog({
  kr, metrics, busy, onClose, onSubmit,
}: { kr?: KeyResult; metrics: MetricOption[]; busy: boolean; onClose: () => void; onSubmit: (b: KrBody) => Promise<void> }) {
  const [name, setName] = useState(kr?.name ?? "");
  const [metric, setMetric] = useState<string>(!kr || isManualMetric(kr.metric) ? MANUAL_METRIC : kr.metric);
  const [unit, setUnit] = useState<Unit>(kr?.unit ?? "COUNT");
  const [agg, setAgg] = useState<Aggregation>(kr?.aggregation ?? "SUM");
  const [target, setTarget] = useState(kr ? String(kr.target) : "");
  const [weight, setWeight] = useState(kr ? String(kr.weight) : "");

  const picked = metrics.find((m) => m.key === metric);
  const isManual = isManualMetric(metric);
  // An auto metric dictates its own unit and cadence; only a manual row lets the admin choose.
  const effUnit = isManual ? unit : picked?.unit ?? unit;
  const effAgg = isManual ? agg : picked?.aggregation ?? agg;

  const metricItems: Record<string, string> = { [MANUAL_METRIC]: "Manual entry (typed by hand)" };
  for (const m of metrics) metricItems[m.key] = m.label;

  const t = Number(target);
  const w = Number(weight);
  // Mirrors the server schema (target: finite, >= 0; weight: integer 0..100) with a message per field.
  const targetError =
    target.trim() === "" ? null
    : !Number.isFinite(t) ? "Enter a number."
    : t < 0 ? "Target cannot be negative."
    : null;
  const weightError =
    weight.trim() === "" ? null
    : !Number.isFinite(w) ? "Enter a number."
    : !Number.isInteger(w) ? "Weight must be a whole number."
    : w < 0 || w > 100 ? "Weight must be between 0 and 100."
    : null;
  const valid = name.trim() !== "" && target.trim() !== "" && weight.trim() !== "" && !targetError && !weightError;

  return (
    <Dialog open onOpenChange={(o) => { if (!o && !busy) onClose(); }}>
      <DialogContent>
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (!valid) return;
            void onSubmit({
              name: name.trim(),
              metric,
              ...(isManual ? { unit, aggregation: agg } : {}),
              target: t,
              weight: w,
            });
          }}
        >
          <DialogHeader>
            <DialogTitle>{kr ? "Edit key result" : "Add key result"}</DialogTitle>
            <DialogDescription>Weights across an objective should add up to 100.</DialogDescription>
          </DialogHeader>
          <div className="grid gap-1.5">
            <Label htmlFor="okr-kr-name">Name</Label>
            <Input id="okr-kr-name" autoFocus value={name} maxLength={200} onChange={(e) => setName(e.target.value)} />
          </div>
          <div className="grid gap-1.5">
            <Label>Measured by</Label>
            <Select items={metricItems} value={metric} onValueChange={(v) => { if (v) setMetric(v); }}>
              <SelectTrigger aria-label="Metric" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={MANUAL_METRIC}>{metricItems[MANUAL_METRIC]}</SelectItem>
                {metrics.map((m) => (
                  <SelectItem key={m.key} value={m.key}>{m.label}</SelectItem>
                ))}
              </SelectContent>
            </Select>
            <p className="text-xs text-muted-foreground">
              {isManual ? "You will type the actual yourself." : "Calculated automatically; no typing needed."}
            </p>
          </div>
          {isManual && (
            <div className="grid grid-cols-2 gap-3">
              <div className="grid gap-1.5">
                <Label>Unit</Label>
                <Select items={UNIT_LABEL} value={unit} onValueChange={(v) => { if (v) setUnit(v as Unit); }}>
                  <SelectTrigger aria-label="Unit" className="w-full"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {(Object.keys(UNIT_LABEL) as Unit[]).map((u) => (
                      <SelectItem key={u} value={u}>{UNIT_LABEL[u]}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="grid gap-1.5">
                <Label>Target means</Label>
                <Select items={AGG_LABEL} value={agg} onValueChange={(v) => { if (v) setAgg(v as Aggregation); }}>
                  <SelectTrigger aria-label="Cadence" className="w-full"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {(Object.keys(AGG_LABEL) as Aggregation[]).map((a) => (
                      <SelectItem key={a} value={a}>{AGG_LABEL[a]}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>
          )}
          <div className="grid grid-cols-2 gap-3">
            <div className="grid gap-1.5">
              <Label htmlFor="okr-kr-target">Target</Label>
              <Input
                id="okr-kr-target"
                inputMode="decimal"
                value={target}
                onChange={(e) => setTarget(e.target.value)}
                aria-invalid={targetError ? true : undefined}
                aria-describedby={targetError ? "okr-kr-target-err" : undefined}
              />
              {targetError && <p id="okr-kr-target-err" role="alert" className="text-xs text-destructive">{targetError}</p>}
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="okr-kr-weight">Weight (%)</Label>
              <Input
                id="okr-kr-weight"
                inputMode="numeric"
                value={weight}
                onChange={(e) => setWeight(e.target.value)}
                aria-invalid={weightError ? true : undefined}
                aria-describedby={weightError ? "okr-kr-weight-err" : undefined}
              />
              {weightError && <p id="okr-kr-weight-err" role="alert" className="text-xs text-destructive">{weightError}</p>}
            </div>
          </div>
          {Number.isFinite(t) && target.trim() !== "" && !targetError && (
            <p className="flex items-center gap-2 text-xs text-muted-foreground">
              Reads as <CadenceChip value={t} unit={effUnit} aggregation={effAgg} />
            </p>
          )}
          <DialogFooter>
            <Button type="button" variant="ghost" disabled={busy} onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={busy || !valid}>
              {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              {kr ? "Save" : "Add key result"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
