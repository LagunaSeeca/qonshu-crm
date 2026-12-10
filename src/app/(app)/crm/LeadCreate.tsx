"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
  DialogFooter,
} from "@/components/ui/dialog";
import { OwnerSelectItems } from "@/components/OwnerSelectItems";
import { useT } from "@/lib/i18n/client";
import type { MessageKey } from "@/lib/i18n/core";
import { serverText, stageName } from "@/lib/i18n/server-text";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

type Stage = { id: string; name: string };
type Owner = { id: string; name: string; teamId: string | null; teamName: string | null };
type Team = { id: string; name: string };

const PRIORITY_KEYS: Record<string, MessageKey> = { LOW: "Low", MEDIUM: "Medium", HIGH: "High" };

type Props = {
  /** The pipeline to pick a stage from (the viewer's own team). Ignored for the owner, who uses `stagesByTeam`. */
  stages: Stage[];
  /** SUPER_ADMIN only: every team's pipeline, so the stage picker can follow the chosen owner's team. */
  stagesByTeam?: Record<string, Stage[]>;
  /** People the viewer may assign to (listAssignableUsers). Unused for a MEMBER, who owns what they create. */
  owners?: Owner[];
  /** SUPER_ADMIN only: the teams to choose from when the owner picks THEMSELVES (they have no team). */
  teams?: Team[];
  /** Everyone who can be put on a lead beside its owner, with their team; narrowed to the owner's team. */
  colleagues?: { id: string; name: string; teamId: string }[];
  currentUserId: string;
  role: string;
};

export function LeadCreate({ stages, stagesByTeam, owners = [], teams = [], colleagues = [], currentUserId, role }: Props) {
  const t = useT();
  const PRIORITY_LABELS: Record<string, string> = Object.fromEntries(Object.entries(PRIORITY_KEYS).map(([k, v]) => [k, t(v)]));
  const router = useRouter();
  const isSuper = role === "SUPER_ADMIN";
  // A member always owns what they create — no picker at all (the server ignores a supplied owner).
  const showOwnerPicker = role !== "MEMBER";
  // Default to the CURRENT user, never owners[0]: that is usually the admin, and under owner-only
  // visibility a member's own new lead would vanish from their view. The owner has no default.
  const defaultOwner = isSuper ? "" : currentUserId;
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState("");
  const [buildingName, setBuildingName] = useState("");
  const [contactName, setContactName] = useState("");
  const [phone, setPhone] = useState("");
  const [stageChoice, setStageChoice] = useState("");
  const [ownerId, setOwnerId] = useState(defaultOwner);
  const [teamChoice, setTeamChoice] = useState("");
  const [assigneeChoice, setAssigneeChoice] = useState<string[]>([]);
  const [priority, setPriority] = useState("MEDIUM");
  const [loading, setLoading] = useState(false);

  // The only option with no team of its own is the super admin naming THEMSELVES, and a lead
  // always belongs to a team — so that choice brings up a team picker, and the stage list (and
  // the posted teamId) follow it. Everyone else's team comes from the chosen owner, as before.
  const selectedOwner = owners.find((o) => o.id === ownerId);
  const needsTeamChoice = !!selectedOwner && selectedOwner.teamId === null;
  const ownerTeamId = needsTeamChoice ? (teamChoice || null) : (selectedOwner?.teamId ?? null);
  const stageList: Stage[] = isSuper ? (ownerTeamId ? (stagesByTeam?.[ownerTeamId] ?? []) : []) : stages;
  // The chosen stage only counts while it is still in the list (the owner changing team swaps the list).
  const stageId = stageList.some((s) => s.id === stageChoice) ? stageChoice : (stageList[0]?.id ?? "");

  // Only people on the lead's team can be assigned, and never its owner. A choice that stops being
  // valid when the owner changes is left out of the request, not just hidden.
  const effectiveOwnerId = showOwnerPicker ? ownerId : currentUserId;
  const leadTeamId = showOwnerPicker ? ownerTeamId : (colleagues.find((c) => c.id === currentUserId)?.teamId ?? null);
  const candidates = colleagues.filter((c) => c.teamId === leadTeamId && c.id !== effectiveOwnerId);
  const assigneeIds = candidates.filter((c) => assigneeChoice.includes(c.id)).map((c) => c.id);

  const ownerItems = Object.fromEntries(owners.map((m) => [m.id, m.name]));
  const teamItems = Object.fromEntries(teams.map((tm) => [tm.id, tm.name]));
  const stageItems = Object.fromEntries(stageList.map((s) => [s.id, stageName(t, s.name)]));

  function reset() {
    setTitle("");
    setBuildingName("");
    setContactName("");
    setPhone("");
    setStageChoice("");
    setOwnerId(defaultOwner);
    setTeamChoice("");
    setAssigneeChoice([]);
    setPriority("MEDIUM");
  }

  const needsOwner = showOwnerPicker && !ownerId;
  const needsTeam = needsTeamChoice && !teamChoice;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (needsOwner) {
      toast.error(t("Choose who owns this lead"));
      return;
    }
    if (needsTeam) {
      toast.error(t("Choose which team this lead belongs to"));
      return;
    }
    setLoading(true);
    try {
      const r = await fetch("/api/leads", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          title,
          // The building name is the building's identity (what a lead claims, and what the partner
          // match runs on), which is why it is posted as `companyName`.
          companyName: buildingName,
          contactName,
          phone: phone || undefined,
          stageId,
          ownerId: showOwnerPicker ? ownerId : undefined,
          // Sent only for the teamless owner; the server ignores it for anybody else.
          teamId: needsTeamChoice ? teamChoice : undefined,
          priority,
          assigneeIds: assigneeIds.length > 0 ? assigneeIds : undefined,
        }),
      });
      if (r.ok) {
        toast.success(t("Lead created"));
        reset();
        setOpen(false);
        router.refresh();
      } else {
        const body = await r.json().catch(() => ({}));
        // 409 building_claimed: someone else already registered this building. The server's
        // message names who; show it verbatim and keep the dialog open so the name can be fixed.
        if (r.status === 409 && body?.message) toast.error(serverText(t, body.message, t("Failed to create lead")));
        else toast.error(serverText(t, body?.error, t("Failed to create lead")));
      }
    } catch {
      toast.error(t("Failed to create lead"));
    } finally {
      setLoading(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger render={<Button size="sm"><Plus className="h-4 w-4 mr-1.5" />{t("New Lead")}</Button>} />
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t("Create lead")}</DialogTitle>
        </DialogHeader>
        <form onSubmit={submit} id="lead-create-form" className="space-y-4 pt-2">
          <div className="space-y-1.5">
            <Label htmlFor="lc-title">
              {t("Title")} <span className="text-destructive">*</span>
            </Label>
            <Input
              id="lc-title"
              placeholder={t("Deal title")}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              required
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="lc-building">
              {t("Building name")} <span className="text-destructive">*</span>
            </Label>
            <Input
              id="lc-building"
              placeholder={t("Residential complex / building")}
              value={buildingName}
              onChange={(e) => setBuildingName(e.target.value)}
              required
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="lc-contact">
              {t("Contact name")} <span className="text-destructive">*</span>
            </Label>
            <Input
              id="lc-contact"
              placeholder={t("Contact name")}
              value={contactName}
              onChange={(e) => setContactName(e.target.value)}
              required
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="lc-phone">{t("Contact phone")}</Label>
            <Input
              id="lc-phone"
              type="tel"
              placeholder={t("Contact phone number")}
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
            />
          </div>
          {showOwnerPicker && (
            <div className="space-y-1.5">
              <Label htmlFor="lc-owner">
                {t("Person in charge")} {isSuper && <span className="text-destructive">*</span>}
              </Label>
              <Select items={ownerItems} value={ownerId} onValueChange={(v) => { if (v !== null) setOwnerId(v); }}>
                <SelectTrigger id="lc-owner">
                  <SelectValue placeholder={isSuper ? t("Choose an owner") : t("Assign to me")} />
                </SelectTrigger>
                <SelectContent>
                  <OwnerSelectItems owners={owners} grouped={isSuper} />
                </SelectContent>
              </Select>
            </div>
          )}
          {needsTeamChoice && (
            <div className="space-y-1.5">
              <Label htmlFor="lc-team">
                {t("Team")} <span className="text-destructive">*</span>
              </Label>
              <Select items={teamItems} value={teamChoice} onValueChange={(v) => { if (v !== null) setTeamChoice(v); }}>
                <SelectTrigger id="lc-team">
                  <SelectValue placeholder={t("Choose a team")} />
                </SelectTrigger>
                <SelectContent>
                  {teams.map((tm) => (
                    <SelectItem key={tm.id} value={tm.id}>{tm.name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}
          {candidates.length > 0 && (
            <fieldset className="space-y-1.5">
              <legend className="text-sm font-medium">{t("Also assigned")}</legend>
              <div className="max-h-32 space-y-1 overflow-y-auto rounded-md border border-input p-2">
                {candidates.map((c) => (
                  <label key={c.id} className="flex cursor-pointer items-center gap-2 text-sm">
                    <input
                      type="checkbox"
                      className="size-4"
                      checked={assigneeChoice.includes(c.id)}
                      onChange={(e) =>
                        setAssigneeChoice((cur) => (e.target.checked ? [...cur, c.id] : cur.filter((x) => x !== c.id)))}
                    />
                    {c.name}
                  </label>
                ))}
              </div>
              <p className="text-xs text-muted-foreground">{t("Everyone assigned can edit this lead and move it between stages.")}</p>
            </fieldset>
          )}
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="lc-stage">{t("Stage")}</Label>
              <Select items={stageItems} value={stageId} onValueChange={(v) => { if (v !== null) setStageChoice(v); }}>
                <SelectTrigger id="lc-stage">
                  <SelectValue placeholder={isSuper && !ownerTeamId ? t("Choose an owner first") : t("Select stage")} />
                </SelectTrigger>
                <SelectContent>
                  {stageList.map((s) => (
                    <SelectItem key={s.id} value={s.id}>{stageName(t, s.name)}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="lc-priority">{t("Priority")}</Label>
              <Select items={PRIORITY_LABELS} value={priority} onValueChange={(v) => { if (v !== null) setPriority(v); }}>
                <SelectTrigger id="lc-priority">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="LOW">{PRIORITY_LABELS.LOW}</SelectItem>
                  <SelectItem value="MEDIUM">{PRIORITY_LABELS.MEDIUM}</SelectItem>
                  <SelectItem value="HIGH">{PRIORITY_LABELS.HIGH}</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
        </form>
        <DialogFooter className="pt-2">
          <Button variant="outline" type="button" onClick={() => setOpen(false)} disabled={loading}>
            {t("Cancel")}
          </Button>
          <Button type="submit" form="lead-create-form" disabled={loading || !stageId}>
            {loading ? t("Creating…") : t("Create lead")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
