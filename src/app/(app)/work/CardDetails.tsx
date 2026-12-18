"use client";
import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { bakuToday, fmtBaku } from "@/lib/baku-time";
import { useT } from "@/lib/i18n/client";
import { serverText } from "@/lib/i18n/server-text";
import type { WorkBoardItem } from "@/lib/work-board-types";
import { STATUS_LABELS, dueClock, whenLabel } from "./board";
import { editRequest, planEditRequest, refusalKey, validateEdit, type EditDraft, type PlanEdit } from "./forms";
import { TypeBadge, buildingHref, parentHref } from "./WorkCard";

// WHERE EDIT AND DELETE GO. Tasks, planned meetings and free-standing entries share one route
// keyed by source; a building plan has its own. LOGGED_MEETING is history, and `canEdit` is the
// server's answer for everything else.
function routeFor(item: WorkBoardItem): string | null {
  if (!item.canEdit) return null;
  if (item.source === "BUILDING_PLAN") return `/api/prospect-plans/${encodeURIComponent(item.id)}`;
  if (item.source === "LOGGED_MEETING") return null;
  return `/api/work/items/${item.source}/${encodeURIComponent(item.id)}`;
}

const timeOf = (v: string | null) => (v ? fmtBaku(v, "time") : "");

export function CardDetails({
  item,
  people,
  onClose,
}: {
  item: WorkBoardItem | null;
  /** Who a task can be given to. Present for admins only. */
  people?: { id: string; name: string }[];
  onClose(): void;
}) {
  return (
    <Dialog open={item !== null} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-md">
        {item && <Body key={item.key} item={item} people={people} onClose={onClose} />}
      </DialogContent>
    </Dialog>
  );
}

function Body({ item, people, onClose }: { item: WorkBoardItem; people?: { id: string; name: string }[]; onClose(): void }) {
  const t = useT();
  const router = useRouter();
  const route = routeFor(item);
  const isPlan = item.source === "BUILDING_PLAN";
  const [editing, setEditing] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [area, setArea] = useState(item.areaName ?? "");
  const from0 = item.startAt ? bakuToday(new Date(item.startAt)) : "";
  const to0 = item.dueAt ? bakuToday(new Date(item.dueAt)) : from0;
  const [from, setFrom] = useState(from0);
  const [to, setTo] = useState(to0);
  const [name, setName] = useState(item.title);
  const [notes, setNotes] = useState(item.notes ?? "");
  const planBefore: PlanEdit = { name: item.title, area: item.areaName ?? "", from: from0, to: to0, notes: item.notes ?? "" };

  // A task's own date and time. Something saved with only an end (a meeting due at 14:00) keeps that
  // time as its "until"; a date-only task is stored as 23:59 and shows no time at all.
  const startDay = (item.startAt ?? item.dueAt) ? bakuToday(new Date((item.startAt ?? item.dueAt)!)) : "";
  const initial: EditDraft = {
    title: item.title,
    date: startDay,
    endDate: item.dueAt ? bakuToday(new Date(item.dueAt)) : startDay,
    from: timeOf(item.startAt),
    until: item.startAt ? timeOf(item.dueAt) : dueClock(item),
    notes: item.notes ?? "",
    personId: item.personId ?? "",
  };
  const [draft, setDraft] = useState<EditDraft>(initial);
  const personItems = Object.fromEntries((people ?? []).map((p) => [p.id, p.name]));

  async function send(method: "PATCH" | "DELETE", body?: unknown) {
    if (!route) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(route, {
        method,
        headers: body ? { "content-type": "application/json" } : undefined,
        body: body ? JSON.stringify(body) : undefined,
      });
      if (!res.ok) {
        const data = (await res.json().catch(() => null)) as Record<string, unknown> | null;
        const known = refusalKey(res.status, data);
        setError(known ? t(known) : serverText(t, data?.message, t("Couldn't save the changes. Please try again.")));
        return;
      }
      toast.success(method === "DELETE" ? t("Deleted.") : t("Saved."));
      onClose();
      router.refresh();
    } catch {
      setError(t("Couldn't save the changes. Please try again."));
    } finally {
      setBusy(false);
    }
  }

  function save(e: React.FormEvent) {
    e.preventDefault();
    if (isPlan) {
      if (!area.trim()) return setError(t("Enter the area."));
      if (!name.trim()) return setError(t("Enter the name."));
      if (!from || !to || to < from) return setError(t("To date must not be before the from date."));
      const body = planEditRequest(planBefore, { name, area, from, to, notes }, t.locale);
      if (Object.keys(body).length === 0) return setEditing(false);
      void send("PATCH", body);
    } else {
      const found = validateEdit(initial, draft);
      const first = Object.values(found)[0];
      if (first) return setError(t(first));
      const body = editRequest(initial, draft);
      if (Object.keys(body).length === 0) return setEditing(false);
      void send("PATCH", body);
    }
  }

  if (editing && route) {
    return (
      <form onSubmit={save} noValidate className="space-y-4">
        <DialogHeader>
          <DialogTitle>{isPlan ? t("Edit plan") : t("Edit")}</DialogTitle>
        </DialogHeader>
        {isPlan ? (
          <>
            <div className="space-y-1.5">
              <Label htmlFor="cd-name">{t("Name")}</Label>
              <Input id="cd-name" value={name} maxLength={120} onChange={(e) => setName(e.target.value)} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="cd-area">{t("Area")}</Label>
              <Input id="cd-area" value={area} maxLength={60} onChange={(e) => setArea(e.target.value)} />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label htmlFor="cd-from">{t("From")}</Label>
                <Input id="cd-from" type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="cd-to">{t("To")}</Label>
                <Input id="cd-to" type="date" value={to} onChange={(e) => setTo(e.target.value)} />
              </div>
            </div>
          </>
        ) : (
          <>
            <div className="space-y-1.5">
              <Label htmlFor="cd-title">{t("Title")}</Label>
              <Input id="cd-title" value={draft.title} maxLength={120} onChange={(e) => setDraft({ ...draft, title: e.target.value })} />
            </div>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
              <div className="col-span-2 space-y-1.5 sm:col-span-1">
                <Label htmlFor="cd-date">{t("Date")}</Label>
                <Input id="cd-date" type="date" value={draft.date} onChange={(e) => setDraft({ ...draft, date: e.target.value })} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="cd-time">{t("Time")}</Label>
                <Input id="cd-time" type="time" value={draft.from} onChange={(e) => setDraft({ ...draft, from: e.target.value })} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="cd-until">{t("Until")}</Label>
                <Input id="cd-until" type="time" value={draft.until} onChange={(e) => setDraft({ ...draft, until: e.target.value })} />
              </div>
            </div>
            {people && people.length > 1 && (
              <div className="space-y-1.5">
                <Label htmlFor="cd-person">{t("Person in charge")}</Label>
                <Select items={personItems} value={draft.personId} onValueChange={(v) => setDraft({ ...draft, personId: v ?? "" })}>
                  <SelectTrigger id="cd-person" className="w-full">
                    <SelectValue placeholder={t("Unassigned")} />
                  </SelectTrigger>
                  <SelectContent>
                    {people.map((p) => (
                      <SelectItem key={p.id} value={p.id}>{p.name}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )}
          </>
        )}
        <div className="space-y-1.5">
          <Label htmlFor="cd-notes">{t("Notes")}</Label>
          <Textarea id="cd-notes" value={isPlan ? notes : draft.notes} maxLength={2000} onChange={(e) => (isPlan ? setNotes(e.target.value) : setDraft({ ...draft, notes: e.target.value }))} />
        </div>
        {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
        <DialogFooter>
          <Button type="button" variant="outline" disabled={busy} onClick={() => { setEditing(false); setError(null); }}>
            {t("Cancel")}
          </Button>
          <Button type="submit" disabled={busy}>{busy ? t("Saving…") : t("Save")}</Button>
        </DialogFooter>
      </form>
    );
  }

  return (
    <div className="space-y-4">
      <DialogHeader>
        <div className="mb-1"><TypeBadge item={item} /></div>
        <DialogTitle className="text-base leading-snug">{t.dyn(item.title)}</DialogTitle>
      </DialogHeader>
      <dl className="grid grid-cols-[6rem_1fr] gap-x-3 gap-y-2 text-sm">
        <dt className="text-muted-foreground">{t("Status")}</dt>
        <dd>{t(STATUS_LABELS[item.status])}{item.overdue ? ` · ${t("Overdue")}` : ""}</dd>
        {item.status === "CANCELLED" && item.cancelReason && (
          <>
            <dt className="text-muted-foreground">{t("Reason")}</dt>
            <dd className="whitespace-pre-wrap break-words">{item.cancelReason}</dd>
          </>
        )}
        <dt className="text-muted-foreground">{t("When")}</dt>
        <dd>{whenLabel(item, t)}</dd>
        <dt className="text-muted-foreground">{t("Person in charge")}</dt>
        <dd>{item.personName || t("Unassigned")}</dd>
        {item.areaName && (
          <>
            <dt className="text-muted-foreground">{t("Area")}</dt>
            <dd>{item.areaName}</dd>
          </>
        )}
        {item.parent && (
          <>
            <dt className="text-muted-foreground">{item.parent.type === "LEAD" ? t("Lead") : t("Building")}</dt>
            <dd>
              <Link href={parentHref(item.parent)} className="text-sky-700 hover:underline dark:text-sky-400">
                {item.parent.title}
              </Link>
            </dd>
          </>
        )}
        {item.buildings.length > 0 && (
          <>
            <dt className="text-muted-foreground">{t("Buildings")}</dt>
            <dd>
              <ul className="space-y-1">
                {item.buildings.map((b) => (
                  <li key={b.id}>
                    <Link href={buildingHref(b)} className="text-sky-700 hover:underline dark:text-sky-400">
                      {b.name}
                    </Link>
                  </li>
                ))}
              </ul>
              <p className="mt-1 text-xs text-muted-foreground">
                {t("Open a building to log outreach or move it to Contacted.")}
              </p>
            </dd>
          </>
        )}
        {item.notes && (
          <>
            <dt className="text-muted-foreground">{t("Notes")}</dt>
            <dd className="whitespace-pre-wrap break-words">{item.notes}</dd>
          </>
        )}
      </dl>
      {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
      {route && (
        <DialogFooter>
          {confirmDelete ? (
            <>
              <span className="mr-auto self-center text-sm">
                {item.type === "MEETING" && item.status === "DONE"
                  ? t("Delete this task? The record of the meeting stays in the history.")
                  : t("Delete this for good?")}
              </span>
              <Button type="button" variant="outline" disabled={busy} onClick={() => setConfirmDelete(false)}>
                {t("Keep it")}
              </Button>
              <Button type="button" variant="destructive" disabled={busy} onClick={() => void send("DELETE")}>
                {t("Delete")}
              </Button>
            </>
          ) : (
            <>
              <Button type="button" variant="outline" onClick={() => setConfirmDelete(true)}>{t("Delete")}</Button>
              <Button type="button" onClick={() => setEditing(true)}>{t("Edit")}</Button>
            </>
          )}
        </DialogFooter>
      )}
    </div>
  );
}
