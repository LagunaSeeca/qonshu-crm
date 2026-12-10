"use client";
import { useState } from "react";
import { toast } from "sonner";
import { Trash2, Plus } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { isStepApplicable } from "@/lib/tenant/onboarding-template";
import { useT } from "@/lib/i18n/client";
import type { MessageKey } from "@/lib/i18n/core";

// Shape of OnboardingStepView, with dates tolerated as Date (server props) or ISO strings (JSON).
export type OnboardingStepData = {
  id: string;
  templateKey: string | null;
  title: string;
  position: number;
  done: boolean;
  applicable: boolean;
  completedAt: Date | string | null;
  completedByName: string | null;
  assigneeId: string | null;
  assigneeName: string | null;
  dueDate: Date | string | null;
  note: string | null;
  isCustom: boolean;
};

export type OnboardingProps = {
  accountId: string;
  initialSteps: OnboardingStepData[];
  assignees: { id: string; name: string }[];
  /** true = takes online payments, false = cash-only, null = not established yet. */
  initialTakesOnlinePayments: boolean | null;
  /** False shows the checklist without any way to change it. */
  canEdit?: boolean;
};

const NONE = "none";
type Flag = "yes" | "no" | "unknown";
const FLAG_OPTIONS: { value: Flag; label: MessageKey }[] = [
  { value: "yes", label: "Yes" },
  { value: "no", label: "No" },
  { value: "unknown", label: "Unknown" },
];
const flagToValue = (f: boolean | null): Flag => (f === true ? "yes" : f === false ? "no" : "unknown");
const valueToFlag = (v: Flag): boolean | null => (v === "yes" ? true : v === "no" ? false : null);

function dateStr(d: Date | string | null): string {
  if (!d) return "";
  const iso = typeof d === "string" ? d : d.toISOString();
  return iso.slice(0, 10);
}

async function send(url: string, method: string, body?: unknown): Promise<Response> {
  return fetch(url, {
    method,
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

export function Onboarding({ accountId, initialSteps, assignees, initialTakesOnlinePayments, canEdit = true }: OnboardingProps) {
  const t = useT();
  const [steps, setSteps] = useState<OnboardingStepData[]>(initialSteps);
  const [flag, setFlag] = useState<boolean | null>(initialTakesOnlinePayments);
  const [busy, setBusy] = useState(false);
  const [newTitle, setNewTitle] = useState("");

  const base = `/api/accounts/${accountId}/onboarding`;
  // Applicability is recomputed from the live flag so the progress count reacts instantly.
  const applicable = (s: OnboardingStepData) => isStepApplicable(s.templateKey, flag);
  const counted = steps.filter(applicable);
  const doneCount = counted.filter((s) => s.done).length;

  const assigneeItems: Record<string, string> = { [NONE]: t("Unassigned") };
  for (const a of assignees) assigneeItems[a.id] = a.name;
  // A read-only viewer gets no candidate list, and a former assignee may have left it.
  for (const s of steps) if (s.assigneeId && s.assigneeName) assigneeItems[s.assigneeId] ??= s.assigneeName;

  async function changeFlag(next: boolean | null) {
    if (next === flag || busy) return;
    setBusy(true);
    try {
      const res = await send(base, "PATCH", { takesOnlinePayments: next });
      if (!res.ok) {
        toast.error(t("Could not update the payment setting."));
        return;
      }
      setFlag(next);
    } catch {
      toast.error(t("Could not update the payment setting."));
    } finally {
      setBusy(false);
    }
  }

  async function patchStep(id: string, patch: Record<string, unknown>) {
    setBusy(true);
    try {
      const res = await send(`${base}/${id}`, "PATCH", patch);
      if (!res.ok) {
        toast.error(t("Could not update the step."));
        return;
      }
      const updated = (await res.json()) as OnboardingStepData;
      setSteps((cur) => cur.map((s) => (s.id === id ? updated : s)));
    } catch {
      toast.error(t("Could not update the step."));
    } finally {
      setBusy(false);
    }
  }

  async function addStep(e: React.FormEvent) {
    e.preventDefault();
    const title = newTitle.trim();
    if (!title) return;
    setBusy(true);
    try {
      const res = await send(base, "POST", { title });
      if (!res.ok) {
        toast.error(t("Could not add the step."));
        return;
      }
      const created = (await res.json()) as OnboardingStepData;
      setSteps((cur) => [...cur, created]);
      setNewTitle("");
    } catch {
      toast.error(t("Could not add the step."));
    } finally {
      setBusy(false);
    }
  }

  async function removeStep(id: string) {
    setBusy(true);
    try {
      const res = await send(`${base}/${id}`, "DELETE");
      if (!res.ok) {
        toast.error(t("Could not delete the step."));
        return;
      }
      setSteps((cur) => cur.filter((s) => s.id !== id));
    } catch {
      toast.error(t("Could not delete the step."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      <CardHeader className="gap-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <CardTitle className="flex items-center gap-2">
            {t("Onboarding")}
            <Badge variant="secondary" data-testid="onboarding-progress">
              {doneCount}/{counted.length}
            </Badge>
          </CardTitle>
          <div className="flex items-center gap-2 text-sm">
            <span id="online-payments-label" className="text-muted-foreground">{t("Takes online payments")}</span>
            <div role="radiogroup" aria-labelledby="online-payments-label" className="flex gap-1">
              {FLAG_OPTIONS.map((o) => (
                <Button
                  key={o.value}
                  type="button"
                  role="radio"
                  aria-checked={flagToValue(flag) === o.value}
                  size="sm"
                  variant={flagToValue(flag) === o.value ? "default" : "outline"}
                  disabled={busy || !canEdit}
                  onClick={() => void changeFlag(valueToFlag(o.value))}
                >
                  {t(o.label)}
                </Button>
              ))}
            </div>
          </div>
        </div>
      </CardHeader>
      <CardContent className="space-y-3">
        <ul className="divide-y">
          {steps.map((s) => {
            const ok = applicable(s);
            return (
              <li key={s.id} className="flex flex-wrap items-start gap-3 py-3" data-applicable={ok}>
                <input
                  type="checkbox"
                  className="mt-1 size-4"
                  aria-label={t("Mark done: {title}", { title: t.dyn(s.title) })}
                  checked={ok && s.done}
                  disabled={!ok || busy || !canEdit}
                  onChange={(e) => void patchStep(s.id, { done: e.target.checked })}
                />
                <div className={`min-w-0 flex-1 space-y-2 ${ok ? "" : "opacity-60"}`}>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className={`text-sm font-medium ${ok && s.done ? "text-muted-foreground line-through" : ""}`}>{t.dyn(s.title)}</span>
                    {!ok && <Badge variant="outline">{t("Not applicable — cash-only")}</Badge>}
                  </div>
                  {ok && (
                    <>
                      <div className="flex flex-wrap items-center gap-2">
                        <Select
                          items={assigneeItems}
                          value={s.assigneeId ?? NONE}
                          disabled={!canEdit}
                          onValueChange={(v) => {
                            if (v) void patchStep(s.id, { assigneeId: v === NONE ? null : v });
                          }}
                        >
                          <SelectTrigger size="sm" className="w-40" aria-label={t("Assignee: {title}", { title: t.dyn(s.title) })}>
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value={NONE}>{t("Unassigned")}</SelectItem>
                            {assignees.map((a) => (
                              <SelectItem key={a.id} value={a.id}>{a.name}</SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                        <Input
                          type="date"
                          className="h-7 w-40"
                          aria-label={t("Due date: {title}", { title: t.dyn(s.title) })}
                          defaultValue={dateStr(s.dueDate)}
                          disabled={!canEdit}
                          onChange={(e) => void patchStep(s.id, { dueDate: e.target.value || null })}
                        />
                      </div>
                      <Input
                        className="h-7"
                        placeholder={t("Note")}
                        aria-label={t("Note: {title}", { title: t.dyn(s.title) })}
                        defaultValue={s.note ?? ""}
                        readOnly={!canEdit}
                        onBlur={(e) => {
                          if (e.target.value !== (s.note ?? "")) void patchStep(s.id, { note: e.target.value || null });
                        }}
                      />
                      {s.done && s.completedByName && (
                        <p className="text-xs text-muted-foreground">{t("Completed by {name}", { name: s.completedByName })}</p>
                      )}
                    </>
                  )}
                </div>
                {canEdit && s.templateKey === null && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    aria-label={t("Delete step: {title}", { title: t.dyn(s.title) })}
                    disabled={busy}
                    onClick={() => void removeStep(s.id)}
                  >
                    <Trash2 className="size-4" />
                  </Button>
                )}
              </li>
            );
          })}
        </ul>
        {canEdit && <form onSubmit={addStep} className="flex gap-2">
          <Input
            value={newTitle}
            onChange={(e) => setNewTitle(e.target.value)}
            placeholder={t("Add a custom step…")}
            aria-label={t("New step title")}
          />
          <Button type="submit" size="sm" disabled={busy || !newTitle.trim()}>
            <Plus className="size-4" /> {t("Add step")}
          </Button>
        </form>}
      </CardContent>
    </Card>
  );
}
