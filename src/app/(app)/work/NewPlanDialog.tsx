"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { MapPin, Plus, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { bakuToday } from "@/lib/baku-time";
import { useT } from "@/lib/i18n/client";
import { serverText } from "@/lib/i18n/server-text";
import { AreaPicker, type AreaSelection } from "./buildings/AreaPicker";
import { api } from "./buildings/api";
import type { AreaOption } from "./buildings/types";
import { duplicateNames, parseBuildingNames, planRequest, validatePlan, type PlanDraft } from "./forms";

const FORM_ID = "work-new-plan-form";
const MAX_BUILDINGS = 200;

function FieldError({ message }: { message?: string }) {
  return message ? <p className="text-xs text-destructive">{message}</p> : null;
}

// A PLAN IS A TRIP: where you are going and which buildings in that area you mean to meet. Its name
// is made from the area and the date, so nobody has to invent one.
export function NewPlanDialog({
  areaOptions,
  owners = [],
  role,
  openOnMount = false,
}: {
  areaOptions: AreaOption[];
  /** Admins pick whose plan it is; everyone else plans for themselves. */
  owners?: { id: string; name: string }[];
  role?: string;
  openOnMount?: boolean;
}) {
  const t = useT();
  const router = useRouter();
  const [open, setOpen] = useState(openOnMount);
  const canPickOwner = role === "SUPER_ADMIN" || role === "COMPANY_ADMIN";

  const [area, setArea] = useState<AreaSelection | null>(null);
  const [buildings, setBuildings] = useState<string[]>([]);
  const [typed, setTyped] = useState("");
  const [from, setFrom] = useState(() => bakuToday());
  const [to, setTo] = useState("");
  const [ownerId, setOwnerId] = useState("");
  const [notes, setNotes] = useState("");
  const [problems, setProblems] = useState<ReturnType<typeof validatePlan>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [taken, setTaken] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);

  const ownerItems = Object.fromEntries(owners.map((o) => [o.id, o.name]));
  const message = (k?: Parameters<typeof t>[0]) => (k ? t(k) : undefined);

  function reset() {
    setArea(null);
    setBuildings([]);
    setTyped("");
    setFrom(bakuToday());
    setTo("");
    setOwnerId("");
    setNotes("");
    setProblems({});
    setFormError(null);
    setTaken([]);
  }

  function addTyped(text = typed) {
    const added = parseBuildingNames(text, buildings);
    if (added.length) setBuildings((b) => [...b, ...added].slice(0, MAX_BUILDINGS));
    setTyped("");
    setTaken([]);
    return added.length ? [...buildings, ...added] : buildings;
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    // Whatever is still in the building box counts: nobody should lose a name by not pressing Enter.
    const all = addTyped();
    const draft: PlanDraft = { area: area?.label ?? "", buildings: all, from, to, notes, ownerId };
    const found = validatePlan(draft, role === "SUPER_ADMIN");
    setProblems(found);
    setFormError(null);
    if (Object.keys(found).length > 0) return;

    setSaving(true);
    const req = planRequest(draft, t.locale);
    const res = await api("POST", req.url, req.body);
    setSaving(false);
    if (res.ok) {
      toast.success(t("Plan created."));
      reset();
      setOpen(false);
      router.refresh();
      return;
    }
    if (res.status === 409) {
      const names = duplicateNames(res.body);
      setTaken(names);
      setFormError(
        names.length
          ? t("These buildings are already in the register:")
          : serverText(t, res.body?.message, t("Some of these buildings are already in the register.")),
      );
      return;
    }
    setFormError(serverText(t, res.body?.message, t("Failed to save the plan. Please try again.")));
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (!o) reset();
      }}
    >
      <DialogTrigger
        render={
          <Button size="sm">
            <MapPin className="mr-1.5 size-4" aria-hidden />
            {t("New plan")}
          </Button>
        }
      />
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t("New plan")}</DialogTitle>
        </DialogHeader>
        <form id={FORM_ID} noValidate onSubmit={submit} className="space-y-4 pt-1">
          <div className="space-y-1.5">
            <AreaPicker options={areaOptions} value={area} onSelect={(a) => { setArea(a); setProblems((p) => ({ ...p, area: undefined })); }} />
            <FieldError message={message(problems.area)} />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="np-building">{t("Buildings you will meet")}</Label>
            <div className="flex gap-2">
              <Input
                id="np-building"
                value={typed}
                maxLength={400}
                autoComplete="off"
                placeholder={t("Building name — press Enter to add")}
                onChange={(e) => setTyped(e.target.value)}
                onPaste={(e) => {
                  const text = e.clipboardData.getData("text");
                  if (/[\n\r,;]/.test(text)) {
                    e.preventDefault();
                    addTyped(typed + text);
                  }
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    addTyped();
                  }
                }}
              />
              <Button type="button" variant="outline" onClick={() => addTyped()} aria-label={t("Add building")}>
                <Plus className="size-4" aria-hidden />
              </Button>
            </div>
            {buildings.length > 0 && (
              <ul aria-label={t("Buildings")} className="flex flex-wrap gap-1.5 pt-1">
                {buildings.map((b) => (
                  <li
                    key={b}
                    className={
                      "inline-flex max-w-full items-center gap-1 rounded-full border px-2 py-0.5 text-xs " +
                      (taken.some((n) => n.toLocaleLowerCase() === b.toLocaleLowerCase())
                        ? "border-amber-300 bg-amber-50 text-amber-800 dark:border-amber-700 dark:bg-amber-950 dark:text-amber-300"
                        : "border-border bg-muted/40")
                    }
                  >
                    <span className="truncate">{b}</span>
                    <button
                      type="button"
                      aria-label={t("Remove building {name}", { name: b })}
                      onClick={() => setBuildings((list) => list.filter((x) => x !== b))}
                      className="rounded text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                    >
                      <X className="size-3" aria-hidden />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="np-from">{t("From")} <span className="text-destructive">*</span></Label>
              <Input id="np-from" type="date" value={from} aria-invalid={!!problems.from} onChange={(e) => setFrom(e.target.value)} />
              <FieldError message={message(problems.from)} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="np-to">{t("To (optional)")}</Label>
              <Input id="np-to" type="date" value={to} aria-invalid={!!problems.to} onChange={(e) => setTo(e.target.value)} />
              <FieldError message={message(problems.to)} />
            </div>
          </div>

          {canPickOwner && owners.length > 0 && (
            <div className="space-y-1.5">
              <Label htmlFor="np-owner">
                {t("Person in charge")} {role === "SUPER_ADMIN" && <span className="text-destructive">*</span>}
              </Label>
              <Select items={ownerItems} value={ownerId} onValueChange={(v) => setOwnerId(v ?? "")}>
                <SelectTrigger id="np-owner" className="w-full" aria-invalid={!!problems.owner}>
                  <SelectValue placeholder={role === "SUPER_ADMIN" ? t("Select an owner") : t("Me")} />
                </SelectTrigger>
                <SelectContent>
                  {owners.map((o) => (
                    <SelectItem key={o.id} value={o.id}>{o.name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <FieldError message={message(problems.owner)} />
            </div>
          )}

          <div className="space-y-1.5">
            <Label htmlFor="np-notes">{t("Notes")}</Label>
            <Textarea id="np-notes" value={notes} maxLength={2000} placeholder={t("Optional")} onChange={(e) => setNotes(e.target.value)} />
          </div>

          {formError && (
            <div role="alert" className="space-y-1 text-xs text-destructive">
              <p>{formError}</p>
              {taken.length > 0 && (
                <>
                  <ul className="list-disc pl-4">
                    {taken.map((n) => <li key={n}>{n}</li>)}
                  </ul>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      const gone = new Set(taken.map((n) => n.toLocaleLowerCase()));
                      setBuildings((b) => b.filter((x) => !gone.has(x.toLocaleLowerCase())));
                      setTaken([]);
                      setFormError(null);
                    }}
                  >
                    {t("Remove them from this plan")}
                  </Button>
                </>
              )}
            </div>
          )}
        </form>
        <DialogFooter className="pt-1">
          <Button type="button" variant="outline" disabled={saving} onClick={() => setOpen(false)}>{t("Cancel")}</Button>
          <Button type="submit" form={FORM_ID} disabled={saving}>{saving ? t("Saving…") : t("Create plan")}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
