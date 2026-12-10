"use client";

// THE "PLAN BUILDINGS" DIALOG.
//
// Planning a building creates a PROSPECT (never a lead): it becomes a lead only when qualified.
// The owner finds buildings on the internet and adds them with whatever data turns up, so the
// building NAME is the only required field — contact name and phone are optional, on purpose.
//
// A plan is a trip ("Bayil, 5-12 Dec"): it carries the date range; a building carries only a
// due date (contact-or-visit-by), defaulting to the plan's end date.

import * as React from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { ChevronDown, ChevronRight, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { bakuToInstant, bakuToday } from "@/lib/baku-time";
import { useT } from "@/lib/i18n/client";
import { AreaPicker, type AreaSelection } from "./AreaPicker";
import { api, failureMessage } from "./api";
import { PLAN_NOUN, localAreaKey, warningText, type AreaOption, type ProspectWarning } from "./types";

export type PlanOption = {
  id: string;
  name: string;
  areaName?: string | null;
  /** YYYY-MM-DD, or an ISO instant (read as a Baku date). */
  endDate?: string | null;
};
export type OwnerOption = { id: string; name: string };

const NONE = "__none";
const NEW = "__new";
const FORM_ID = "plan-buildings-form";
const NO_TYPE = "__notype";

type Field =
  | "planName" | "startDate" | "endDate" | "buildingName" | "floors" | "units" | "owner";
type Errors = Partial<Record<Field, string>>;

function FieldError({ message }: { message?: string }) {
  if (!message) return null;
  return <p className="text-xs text-destructive">{message}</p>;
}

/** An ISO instant or a plain date, as a Baku YYYY-MM-DD. */
function toBakuDate(v?: string | null): string {
  if (!v) return "";
  return /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : bakuToday(new Date(v));
}

const parseCount = (s: string): number | null | "bad" => {
  const t = s.trim();
  if (!t) return null;
  if (!/^\d+$/.test(t)) return "bad";
  return Number(t);
};

export function PlanBuildings({
  plans = [],
  areaOptions = [],
  owners = [],
  role,
  openOnMount = false,
}: {
  plans?: PlanOption[];
  areaOptions?: AreaOption[];
  /** Used only for SUPER_ADMIN and COMPANY_ADMIN. */
  owners?: OwnerOption[];
  role?: string;
  openOnMount?: boolean;
}) {
  const t = useT();
  const router = useRouter();
  const [open, setOpen] = React.useState(openOnMount);
  const canPickOwner = role === "SUPER_ADMIN" || role === "COMPANY_ADMIN";

  // Plans created inside this dialog, so "Save and add another" can join them before the server
  // refresh delivers them in `plans`. Derived, not synced through an effect: the prop stays the
  // source of truth and a created plan drops out here as soon as the prop contains it.
  const [createdPlans, setCreatedPlans] = React.useState<PlanOption[]>([]);
  const localPlans = React.useMemo(
    () => [...plans, ...createdPlans.filter((c) => !plans.some((p) => p.id === c.id))],
    [plans, createdPlans],
  );

  const [planChoice, setPlanChoice] = React.useState<string>(NONE);
  const [planName, setPlanName] = React.useState("");
  const [planArea, setPlanArea] = React.useState("");
  const [startDate, setStartDate] = React.useState("");
  const [endDate, setEndDate] = React.useState("");
  const [ownerId, setOwnerId] = React.useState("");

  const [name, setName] = React.useState("");
  const [area, setArea] = React.useState<AreaSelection | null>(null);
  const [buildingType, setBuildingType] = React.useState<string>(NO_TYPE);
  const [street, setStreet] = React.useState("");
  const [address, setAddress] = React.useState("");
  const [due, setDue] = React.useState<string | null>(null); // null = follow the plan's end date
  const [showMore, setShowMore] = React.useState(false);
  const [editArea, setEditArea] = React.useState(false); // reveal the area picker despite a plan area
  const [floors, setFloors] = React.useState("");
  const [units, setUnits] = React.useState("");
  const [contactName, setContactName] = React.useState("");
  const [phone, setPhone] = React.useState("");
  const [email, setEmail] = React.useState("");
  const [notes, setNotes] = React.useState("");

  const [errors, setErrors] = React.useState<Errors>({});
  const [formError, setFormError] = React.useState<string | null>(null);
  const [warnings, setWarnings] = React.useState<ProspectWarning[]>([]);
  const [saving, setSaving] = React.useState(false);
  const nameRef = React.useRef<HTMLInputElement>(null);

  const isNew = planChoice === NEW;
  const selectedPlan = localPlans.find((p) => p.id === planChoice);

  const planItems: Record<string, string> = {
    [NONE]: t("None"),
    ...Object.fromEntries(localPlans.map((p) => [p.id, p.name])),
    [NEW]: t("+ New plan"),
  };
  const typeItems = { [NO_TYPE]: t("Not specified"), BUSINESS: t("Business"), RESIDENTIAL: t("Residential") };
  const ownerItems = Object.fromEntries(owners.map((o) => [o.id, o.name]));

  // Defaults that follow the plan until the person overrides them.
  const defaultAreaLabel = (isNew ? planArea.trim() : selectedPlan?.areaName?.trim()) || "";
  const areaValue: AreaSelection | null =
    area ?? (defaultAreaLabel ? { key: localAreaKey(defaultAreaLabel), label: defaultAreaLabel } : null);
  const defaultDue = isNew ? endDate : toBakuDate(selectedPlan?.endDate);
  const dueValue = due ?? defaultDue;

  function clearError(f: Field) {
    setErrors((p) => ({ ...p, [f]: undefined }));
  }

  function validate(): Errors {
    const e: Errors = {};
    if (!name.trim()) e.buildingName = t("Building name is required.");
    else if (name.trim().length > 120) e.buildingName = t("Building name must be 120 characters or fewer.");
    if (isNew) {
      if (!planName.trim()) e.planName = t("Plan name is required.");
      if (!startDate) e.startDate = t("From date is required.");
      if (!endDate) e.endDate = t("To date is required.");
      else if (startDate && endDate < startDate) e.endDate = t("To date must not be before the from date.");
    }
    if (parseCount(floors) === "bad") e.floors = t("Floors must be a whole number.");
    if (parseCount(units) === "bad") e.units = t("Units must be a whole number.");
    if (role === "SUPER_ADMIN" && !ownerId) e.owner = t("Choose who will own this building.");
    return e;
  }

  function resetBuilding() {
    setName("");
    setStreet("");
    setAddress("");
    setFloors("");
    setUnits("");
    setContactName("");
    setPhone("");
    setEmail("");
    setNotes("");
    setErrors({});
  }

  function resetAll() {
    resetBuilding();
    setPlanChoice(NONE);
    setPlanName("");
    setPlanArea("");
    setStartDate("");
    setEndDate("");
    setOwnerId("");
    setArea(null);
    setBuildingType(NO_TYPE);
    setDue(null);
    setShowMore(false);
    setEditArea(false);
    setFormError(null);
    setWarnings([]);
  }

  async function submit(addAnother: boolean) {
    const found = validate();
    setErrors(found);
    setFormError(null);
    if (Object.keys(found).length > 0) return;

    const f = parseCount(floors) as number | null;
    const u = parseCount(units) as number | null;
    const text = (s: string) => s.trim() || undefined;
    const building = {
      buildingName: name.trim(),
      area: areaValue?.label,
      buildingType: buildingType === NO_TYPE ? undefined : buildingType,
      street: text(street),
      address: text(address),
      floors: f ?? undefined,
      units: u ?? undefined,
      contactName: text(contactName),
      phone: text(phone),
      email: text(email),
      notes: text(notes),
    };
    const owner = canPickOwner && ownerId ? ownerId : undefined;

    setSaving(true);
    try {
      let res;
      let createdPlan: PlanOption | null = null;
      if (isNew) {
        res = await api("POST", "/api/prospect-plans", {
          name: planName.trim(),
          areaName: text(planArea),
          startDate: bakuToInstant(startDate),
          endDate: bakuToInstant(endDate),
          ownerId: owner,
          buildings: [{ ...building, dueDate: dueValue ? bakuToInstant(dueValue) : undefined }],
        });
      } else {
        res = await api("POST", "/api/prospects", {
          ...building,
          dueDate: dueValue || undefined,
          planId: selectedPlan ? selectedPlan.id : undefined,
          ownerId: owner,
        });
      }

      if (!res.ok) {
        const message = failureMessage(t, res, "Could not save the building. Please try again.");
        if (res.status === 409) {
          setErrors({ buildingName: t("Already on your list.") });
          setFormError(message);
        } else {
          setFormError(message);
        }
        return;
      }

      if (isNew) {
        const id = res.body?.id;
        if (typeof id === "string") {
          createdPlan = {
            id,
            name: planName.trim(),
            areaName: text(planArea) ?? null,
            endDate,
          };
        }
      }

      const w = res.body?.warnings;
      const returned = Array.isArray(w) ? (w as ProspectWarning[]) : [];
      router.refresh();

      if (addAnother) {
        if (createdPlan) {
          // The plan now exists: later rows join it instead of creating it again.
          setCreatedPlans((p) => [...p, createdPlan!]);
          setPlanChoice(createdPlan.id);
          setArea(areaValue);
          setDue(dueValue || null);
        }
        resetBuilding();
        setWarnings(returned);
        nameRef.current?.focus();
        return;
      }
      toast.success(t("Building planned."));
      resetAll();
      setOpen(false);
    } catch {
      setFormError(t("Could not save the building. Please try again."));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (!o) resetAll();
      }}
    >
      <DialogTrigger
        render={
          <Button size="sm">
            <Plus className="mr-1.5 h-4 w-4" />
            {t("Plan buildings")}
          </Button>
        }
      />
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{t("Plan buildings")}</DialogTitle>
        </DialogHeader>
        <form
          id={FORM_ID}
          noValidate
          className="space-y-4 pt-2"
          onSubmit={(e) => {
            e.preventDefault();
            void submit(false);
          }}
        >
          {canPickOwner && (
            <div className="space-y-1.5">
              <Label htmlFor="pb-owner">
                {t("Owner")} {role === "SUPER_ADMIN" && <span className="text-destructive">*</span>}
              </Label>
              <Select
                items={ownerItems}
                value={ownerId}
                onValueChange={(v) => {
                  setOwnerId(v ?? "");
                  clearError("owner");
                }}
              >
                <SelectTrigger id="pb-owner" className="w-full" aria-invalid={!!errors.owner}>
                  <SelectValue placeholder={role === "SUPER_ADMIN" ? t("Select an owner") : t("Me")} />
                </SelectTrigger>
                <SelectContent>
                  {owners.map((o) => (
                    <SelectItem key={o.id} value={o.id}>{o.name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <FieldError message={errors.owner} />
            </div>
          )}

          <div className="space-y-1.5">
            <Label htmlFor="pb-plan">{PLAN_NOUN}</Label>
            <Select
              items={planItems}
              value={planChoice}
              onValueChange={(v) => {
                setPlanChoice(v ?? NONE);
                setArea(null);
                setEditArea(false);
                setDue(null);
              }}
            >
              <SelectTrigger id="pb-plan" className="w-full">
                <SelectValue placeholder={t("None")} />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={NONE}>{t("None")}</SelectItem>
                {localPlans.map((p) => (
                  <SelectItem key={p.id} value={p.id}>{p.name}</SelectItem>
                ))}
                <SelectItem value={NEW}>{t("+ New plan")}</SelectItem>
              </SelectContent>
            </Select>
          </div>

          {isNew && (
            <div className="space-y-3 rounded-lg border border-border p-3">
              <div className="space-y-1.5">
                <Label htmlFor="pb-plan-name">
                  {t("Plan name")} <span className="text-destructive">*</span>
                </Label>
                <Input
                  id="pb-plan-name"
                  maxLength={120}
                  placeholder={t("e.g. Bayil trip")}
                  value={planName}
                  aria-invalid={!!errors.planName}
                  onChange={(e) => {
                    setPlanName(e.target.value);
                    clearError("planName");
                  }}
                />
                <FieldError message={errors.planName} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="pb-plan-area">{t("Area you will be going to")}</Label>
                <Input
                  id="pb-plan-area"
                  maxLength={60}
                  placeholder={t("e.g. Bayil")}
                  value={planArea}
                  onChange={(e) => setPlanArea(e.target.value)}
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <Label htmlFor="pb-plan-from">
                    {t("From")} <span className="text-destructive">*</span>
                  </Label>
                  <Input
                    id="pb-plan-from"
                    type="date"
                    value={startDate}
                    aria-invalid={!!errors.startDate}
                    onChange={(e) => {
                      setStartDate(e.target.value);
                      clearError("startDate");
                      clearError("endDate");
                    }}
                  />
                  <FieldError message={errors.startDate} />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="pb-plan-to">
                    {t("To")} <span className="text-destructive">*</span>
                  </Label>
                  <Input
                    id="pb-plan-to"
                    type="date"
                    value={endDate}
                    aria-invalid={!!errors.endDate}
                    onChange={(e) => {
                      setEndDate(e.target.value);
                      clearError("endDate");
                    }}
                  />
                  <FieldError message={errors.endDate} />
                </div>
              </div>
            </div>
          )}

          <div className="space-y-1.5">
            <Label htmlFor="pb-name">
              {t("Building name")} <span className="text-destructive">*</span>
            </Label>
            <Input
              id="pb-name"
              ref={nameRef}
              maxLength={120}
              autoComplete="off"
              value={name}
              aria-invalid={!!errors.buildingName}
              onChange={(e) => {
                setName(e.target.value);
                clearError("buildingName");
              }}
            />
            <FieldError message={errors.buildingName} />
          </div>

          {/* The plan already asked "where are you going", so the building inherits that area and
              only shows it. The picker appears when there is no plan area to inherit, or on
              "Change" for a building that is somewhere else. Never optional-to-required: an empty
              area is still fine. */}
          {defaultAreaLabel && !editArea && area === null ? (
            <div className="flex items-center justify-between rounded-md border border-border px-3 py-2 text-sm">
              <span>
                <span className="text-muted-foreground">{t("Area")}: </span>
                <span className="font-medium">{defaultAreaLabel}</span>
                <span className="text-muted-foreground"> {t("(from plan)")}</span>
              </span>
              <button
                type="button"
                onClick={() => setEditArea(true)}
                className="text-xs font-medium text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
              >
                {t("Change")}
              </button>
            </div>
          ) : (
            <AreaPicker options={areaOptions} value={areaValue} onSelect={setArea} />
          )}

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="pb-type">{t("Type")}</Label>
              <Select
                items={typeItems}
                value={buildingType}
                onValueChange={(v) => setBuildingType(v ?? NO_TYPE)}
              >
                <SelectTrigger id="pb-type" className="w-full">
                  <SelectValue placeholder={t("Not specified")} />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={NO_TYPE}>{t("Not specified")}</SelectItem>
                  <SelectItem value="BUSINESS">{t("Business")}</SelectItem>
                  <SelectItem value="RESIDENTIAL">{t("Residential")}</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="pb-due">{t("Due date")}</Label>
              <Input
                id="pb-due"
                type="date"
                value={dueValue}
                onChange={(e) => setDue(e.target.value)}
              />
            </div>
          </div>

          <div>
            <button
              type="button"
              aria-expanded={showMore}
              aria-controls="pb-more"
              onClick={() => setShowMore((s) => !s)}
              className="flex items-center gap-1 text-sm font-medium text-muted-foreground hover:text-foreground"
            >
              {showMore ? <ChevronDown size={14} aria-hidden="true" /> : <ChevronRight size={14} aria-hidden="true" />}
              {t("More details")}
            </button>
            {showMore && (
              <div id="pb-more" className="mt-3 space-y-3">
                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1.5">
                    <Label htmlFor="pb-street">{t("Street")}</Label>
                    <Input id="pb-street" maxLength={200} value={street} onChange={(e) => setStreet(e.target.value)} />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="pb-address">{t("Landmark")}</Label>
                    <Input id="pb-address" maxLength={200} value={address} onChange={(e) => setAddress(e.target.value)} />
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1.5">
                    <Label htmlFor="pb-floors">{t("Floors")}</Label>
                    <Input
                      id="pb-floors"
                      inputMode="numeric"
                      value={floors}
                      aria-invalid={!!errors.floors}
                      onChange={(e) => {
                        setFloors(e.target.value);
                        clearError("floors");
                      }}
                    />
                    <FieldError message={errors.floors} />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="pb-units">{t("Units")}</Label>
                    <Input
                      id="pb-units"
                      inputMode="numeric"
                      value={units}
                      aria-invalid={!!errors.units}
                      onChange={(e) => {
                        setUnits(e.target.value);
                        clearError("units");
                      }}
                    />
                    <FieldError message={errors.units} />
                  </div>
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="pb-contact">{t("Contact name")}</Label>
                  <Input id="pb-contact" maxLength={200} value={contactName} onChange={(e) => setContactName(e.target.value)} />
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1.5">
                    <Label htmlFor="pb-phone">{t("Phone")}</Label>
                    <Input id="pb-phone" maxLength={40} value={phone} onChange={(e) => setPhone(e.target.value)} />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="pb-email">{t("Email")}</Label>
                    <Input id="pb-email" maxLength={200} value={email} onChange={(e) => setEmail(e.target.value)} />
                  </div>
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="pb-notes">{t("Notes")}</Label>
                  <Textarea id="pb-notes" maxLength={2000} value={notes} onChange={(e) => setNotes(e.target.value)} />
                </div>
              </div>
            )}
          </div>

          {formError && (
            <p role="alert" className="text-xs text-destructive">
              {formError}
            </p>
          )}
          {warnings.length > 0 && (
            <ul role="status" className="space-y-0.5 text-xs text-muted-foreground">
              {warnings.map((w, i) => (
                <li key={i}>{warningText(w, t)}</li>
              ))}
            </ul>
          )}
        </form>
        <DialogFooter className="pt-2">
          <Button variant="outline" type="button" onClick={() => setOpen(false)}>
            {t("Cancel")}
          </Button>
          <Button variant="outline" type="button" onClick={() => void submit(true)}>
            {t("Save and add another")}
          </Button>
          <Button type="submit" form={FORM_ID}>
            {saving ? t("Saving…") : t("Save")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
