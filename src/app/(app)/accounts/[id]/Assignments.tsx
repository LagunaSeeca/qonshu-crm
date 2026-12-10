"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Loader2, Users } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useT } from "@/lib/i18n/client";
import type { MessageKey, Translator } from "@/lib/i18n/core";

export type AssignedStaff = { userId: string; name: string; role: string };
export type AssignmentCandidate = { id: string; name: string; role: string };

const ROLE_LABELS: Record<string, MessageKey> = {
  ONBOARDING: "Onboarding",
  MEMBER: "Sales member",
  COMPANY_ADMIN: "Team admin",
  SUPPORT: "Support",
};
const roleLabel = (t: Translator, r: string) => (ROLE_LABELS[r] ? t(ROLE_LABELS[r]) : r);

// Each row here is an AUTHORIZATION GRANT (see account-assignments.ts), not a tag: adding a person
// lets them see this building, its residents and its tasks; removing one takes that access away.
//
// `candidates` is the signal for whether the viewer may change anything. The API OMITS the key for a
// caller without `manage_account_assignments`, so `candidates === undefined` => read-only, and an
// empty array `[]` => may manage, but nobody is left to add. Never default it to `[]`.
export function Assignments({
  accountId,
  assignees,
  candidates,
}: {
  accountId: string;
  assignees: AssignedStaff[];
  candidates?: AssignmentCandidate[];
}) {
  const t = useT();
  const router = useRouter();
  const [pick, setPick] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [removingId, setRemovingId] = useState<string | null>(null);

  const items: Record<string, string> = {};
  for (const c of candidates ?? []) items[c.id] = `${c.name} · ${roleLabel(t, c.role)}`;

  function failure(status: number, verb: "grant" | "remove") {
    if (status === 403) return verb === "grant" ? t("You do not have permission to grant access to this building.") : t("You do not have permission to remove access to this building.");
    if (status === 404) {
      return verb === "grant"
        ? t("That person or this building could not be found. The list may be out of date, so it has been refreshed.")
        : t("That assignment no longer exists. It may already have been removed.");
    }
    return verb === "grant" ? t("Failed to grant access.") : t("Failed to remove access.");
  }

  async function add() {
    if (!pick) return;
    setAdding(true);
    try {
      const res = await fetch(`/api/accounts/${accountId}/assignments`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ userId: pick }),
      });
      if (res.ok) {
        toast.success(t("Assigned. They can now see this building."));
        setPick(null);
      } else {
        toast.error(failure(res.status, "grant"));
      }
      if (res.ok || res.status === 404) router.refresh();
    } catch {
      toast.error(t("Failed to grant access."));
    } finally {
      setAdding(false);
    }
  }

  async function remove(userId: string) {
    setRemovingId(userId);
    try {
      const res = await fetch(`/api/accounts/${accountId}/assignments/${userId}`, { method: "DELETE" });
      if (res.ok) {
        toast.success(t("Removed. They can no longer see this building through this assignment."));
      } else {
        toast.error(failure(res.status, "remove"));
      }
      if (res.ok || res.status === 404) router.refresh();
    } catch {
      toast.error(t("Failed to remove access."));
    } finally {
      setRemovingId(null);
      setConfirmId(null);
    }
  }

  return (
    <Card>
      <CardHeader className="border-b border-border pb-4">
        <CardTitle className="text-base font-semibold flex items-center gap-2">
          <Users className="size-4 text-muted-foreground" aria-hidden="true" />
          {t("Assigned staff")}
        </CardTitle>
      </CardHeader>
      <CardContent className="pt-4 space-y-4">
        {assignees.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            {t("Nobody is assigned to this building.")}
          </p>
        ) : (
          <ul className="divide-y divide-border">
            {assignees.map((a) => (
              <li key={a.userId} className="flex items-center justify-between gap-3 py-2 first:pt-0 last:pb-0">
                <div className="flex min-w-0 items-center gap-2">
                  <span className="truncate text-sm font-medium text-foreground">{a.name}</span>
                  <Badge variant="outline" className="text-xs shrink-0">{roleLabel(t, a.role)}</Badge>
                </div>
                {candidates !== undefined &&
                  (confirmId === a.userId ? (
                    <div className="flex shrink-0 items-center gap-2">
                      <span className="text-xs text-muted-foreground">{t("Revoke access?")}</span>
                      <Button
                        type="button"
                        size="sm"
                        variant="destructive"
                        disabled={removingId === a.userId}
                        onClick={() => void remove(a.userId)}
                        aria-label={t("Confirm removing {name}", { name: a.name })}
                      >
                        {removingId === a.userId && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                        {t("Confirm")}
                      </Button>
                      <Button type="button" size="sm" variant="ghost" disabled={removingId === a.userId} onClick={() => setConfirmId(null)}>
                        {t("Cancel")}
                      </Button>
                    </div>
                  ) : (
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      className="shrink-0"
                      onClick={() => setConfirmId(a.userId)}
                      aria-label={t("Remove {name}", { name: a.name })}
                    >
                      {t("Remove")}
                    </Button>
                  ))}
              </li>
            ))}
          </ul>
        )}

        {candidates !== undefined && (
          <div className="space-y-2 border-t border-border pt-4">
            {candidates.length === 0 ? (
              <p className="text-xs text-muted-foreground">{t("No one else is available to assign to this building.")}</p>
            ) : (
              <>
                <p className="text-xs text-muted-foreground">
                  {t("Adding a person grants them access to this building, its residents and its tasks.")}
                </p>
                <div className="flex items-center gap-2">
                  <Select items={items} value={pick} onValueChange={(v) => { if (v) setPick(v); }}>
                    <SelectTrigger size="sm" className="w-56" aria-label={t("Person to assign")}>
                      <SelectValue placeholder={t("Select a person…")} />
                    </SelectTrigger>
                    <SelectContent>
                      {candidates.map((c) => (
                        <SelectItem key={c.id} value={c.id}>{items[c.id]}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <Button type="button" size="sm" disabled={!pick || adding} onClick={() => void add()}>
                    {adding && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                    {t("Grant access")}
                  </Button>
                </div>
              </>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
