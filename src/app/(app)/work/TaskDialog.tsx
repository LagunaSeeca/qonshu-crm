"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { bakuToday } from "@/lib/baku-time";
import { useT } from "@/lib/i18n/client";
import { serverText } from "@/lib/i18n/server-text";
import { api } from "./buildings/api";
import { refusalKey, taskRequest, validateTask, type TaskDraft, type TaskKind } from "./forms";

const FORM_ID = "work-task-form";
const NO_LINK = "__none";

function FieldError({ message }: { message?: string }) {
  return message ? <p className="text-xs text-destructive">{message}</p> : null;
}

// ONE FORM FOR A TASK AND A MEETING. Pick which first: a meeting happens at a time, a task is just
// due. Linking it to a lead or building is optional.
export function TaskDialog({
  leads,
  accounts,
  people,
  meId,
  role,
  openOnMount = false,
  initialKind = "TASK",
}: {
  leads: { id: string; title: string }[];
  accounts: { id: string; name: string }[];
  /** Who it can be given to. One entry (the viewer) hides the picker. */
  people: { id: string; name: string }[];
  meId: string;
  role?: string;
  openOnMount?: boolean;
  initialKind?: TaskKind;
}) {
  const t = useT();
  const router = useRouter();
  const [open, setOpen] = useState(openOnMount);
  const blank = (kind: TaskKind): TaskDraft => ({ kind, title: "", date: bakuToday(), from: "", until: "", notes: "", link: "", personId: "" });
  const [d, setD] = useState<TaskDraft>(() => blank(initialKind));
  const [problems, setProblems] = useState<ReturnType<typeof validateTask>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const set = <K extends keyof TaskDraft>(k: K, v: TaskDraft[K]) => {
    setD((x) => ({ ...x, [k]: v }));
    setProblems((p) => ({ ...p, [k === "personId" ? "person" : k]: undefined }));
  };
  const message = (k?: Parameters<typeof t>[0]) => (k ? t(k) : undefined);

  const links = [
    { key: NO_LINK, label: t("No link") },
    ...leads.map((l) => ({ key: `LEAD:${l.id}`, label: t("Lead — {name}", { name: l.title }) })),
    ...accounts.map((a) => ({ key: `ACCOUNT:${a.id}`, label: t("Building — {name}", { name: a.name }) })),
  ];
  const linkItems = Object.fromEntries(links.map((l) => [l.key, l.label]));
  const personItems = Object.fromEntries(people.map((p) => [p.id, p.name]));
  const pastDate = d.date !== "" && d.date < bakuToday();

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const found = validateTask(d, role === "SUPER_ADMIN");
    setProblems(found);
    setFormError(null);
    if (Object.keys(found).length > 0) return;
    setSaving(true);
    const req = taskRequest(d, meId);
    const res = await api("POST", req.url, req.body);
    setSaving(false);
    if (res.ok) {
      toast.success(d.kind === "MEETING" ? t("Meeting added.") : t("Task added."));
      setD(blank(d.kind));
      setOpen(false);
      router.refresh();
      return;
    }
    const known = refusalKey(res.status, res.body);
    setFormError(
      known
        ? t(known)
        : res.status === 403
        ? serverText(t, res.body?.message, t("You don't have permission to add this."))
        : serverText(t, res.body?.message, t("Failed to add task. Please try again.")),
    );
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (!o) {
          setProblems({});
          setFormError(null);
        }
      }}
    >
      <DialogTrigger
        render={
          <Button size="sm">
            <Plus className="mr-1.5 size-4" aria-hidden />
            {t("Add task")}
          </Button>
        }
      />
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t("Add task")}</DialogTitle>
        </DialogHeader>
        <form id={FORM_ID} noValidate onSubmit={submit} className="space-y-4 pt-1">
          <div className="space-y-1.5">
            <span className="text-sm font-medium">{t("What is it?")}</span>
            <div role="group" aria-label={t("What is it?")} className="flex gap-1">
              {(["TASK", "MEETING"] as const).map((k) => (
                <Button
                  key={k}
                  type="button"
                  size="sm"
                  variant={d.kind === k ? "default" : "outline"}
                  aria-pressed={d.kind === k}
                  onClick={() => set("kind", k)}
                >
                  {k === "TASK" ? t("Task") : t("Meeting")}
                </Button>
              ))}
            </div>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="tk-title">{t("Title")} <span className="text-destructive">*</span></Label>
            <Input
              id="tk-title"
              value={d.title}
              maxLength={120}
              aria-invalid={!!problems.title}
              placeholder={d.kind === "MEETING" ? t("e.g. Meeting with the building manager") : t("e.g. Send the offer")}
              onChange={(e) => set("title", e.target.value)}
            />
            <FieldError message={message(problems.title)} />
          </div>

          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            <div className="col-span-2 space-y-1.5 sm:col-span-1">
              <Label htmlFor="tk-date">{t("Date")} <span className="text-destructive">*</span></Label>
              <Input id="tk-date" type="date" value={d.date} aria-invalid={!!problems.date} onChange={(e) => set("date", e.target.value)} />
              <FieldError message={message(problems.date)} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="tk-from">
                {t("Time")} {d.kind === "MEETING" ? <span className="text-destructive">*</span> : null}
              </Label>
              <Input id="tk-from" type="time" value={d.from} aria-invalid={!!problems.from} onChange={(e) => set("from", e.target.value)} />
              <FieldError message={message(problems.from)} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="tk-until">{t("Until")}</Label>
              <Input id="tk-until" type="time" value={d.until} aria-invalid={!!problems.until} onChange={(e) => set("until", e.target.value)} />
              <FieldError message={message(problems.until)} />
            </div>
          </div>
          {pastDate && !problems.date && (
            <p className="-mt-2 text-xs text-muted-foreground">{t("This date is in the past — it will show as overdue.")}</p>
          )}

          {people.length > 1 && (
            <div className="space-y-1.5">
              <Label htmlFor="tk-person">
                {t("Person in charge")} {role === "SUPER_ADMIN" && !d.link ? <span className="text-destructive">*</span> : null}
              </Label>
              <Select items={personItems} value={d.personId} onValueChange={(v) => set("personId", v ?? "")}>
                <SelectTrigger id="tk-person" className="w-full" aria-invalid={!!problems.person}>
                  <SelectValue placeholder={t("Me")} />
                </SelectTrigger>
                <SelectContent>
                  {people.map((p) => (
                    <SelectItem key={p.id} value={p.id}>{p.name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <FieldError message={message(problems.person)} />
            </div>
          )}

          <div className="space-y-1.5">
            <Label htmlFor="tk-link">{t("Linked to (optional)")}</Label>
            <Select items={linkItems} value={d.link || NO_LINK} onValueChange={(v) => set("link", !v || v === NO_LINK ? "" : v)}>
              <SelectTrigger id="tk-link" className="w-full">
                <SelectValue placeholder={t("No link")} />
              </SelectTrigger>
              <SelectContent>
                {links.map((l) => (
                  <SelectItem key={l.key} value={l.key}>{l.label}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="tk-notes">{t("Notes")}</Label>
            <Textarea id="tk-notes" value={d.notes} maxLength={2000} placeholder={t("Optional")} onChange={(e) => set("notes", e.target.value)} />
          </div>

          {formError && <p role="alert" className="text-xs text-destructive">{formError}</p>}
        </form>
        <DialogFooter className="pt-1">
          <Button type="button" variant="outline" disabled={saving} onClick={() => setOpen(false)}>{t("Cancel")}</Button>
          <Button type="submit" form={FORM_ID} disabled={saving}>{saving ? t("Saving…") : t("Add task")}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
