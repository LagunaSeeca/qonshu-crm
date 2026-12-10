"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useT } from "@/lib/i18n/client";

type Person = { id: string; name: string };

// Everyone on the lead, the person in charge first. Adding somebody lets them edit the lead, move it
// and log activities; removing them takes that away at once. `candidates` absent means read-only.
export function LeadAssignees({ leadId, ownerName, assignees, candidates }: {
  leadId: string; ownerName: string; assignees: Person[]; candidates?: Person[];
}) {
  const t = useT();
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [picked, setPicked] = useState("");

  const assignedIds = new Set(assignees.map((a) => a.id));
  const available = (candidates ?? []).filter((c) => !assignedIds.has(c.id));

  async function change(request: () => Promise<Response>, done: string, failed: string) {
    setBusy(true);
    try {
      const r = await request();
      if (!r.ok) {
        toast.error(failed);
        return;
      }
      setPicked("");
      toast.success(done);
      router.refresh();
    } catch {
      toast.error(failed);
    } finally {
      setBusy(false);
    }
  }

  const base = `/api/leads/${leadId}/assignees`;
  const add = () => change(
    () => fetch(base, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ userId: picked }),
    }),
    t("Person assigned to the lead."), t("That person could not be assigned. Please try again."),
  );
  const remove = (id: string) => change(
    () => fetch(`${base}/${id}`, { method: "DELETE" }),
    t("Person removed from the lead."), t("That person could not be removed. Please try again."),
  );

  return (
    <Card>
      <CardHeader className="border-b border-border pb-4">
        <CardTitle className="text-base font-semibold">{t("People on this lead")}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3 pt-4">
        <ul className="space-y-2 text-sm">
          <li className="flex items-center justify-between gap-2">
            <span className="font-medium">{ownerName}</span>
            <span className="text-xs text-muted-foreground">{t("Person in charge")}</span>
          </li>
          {assignees.map((a) => (
            <li key={a.id} className="flex items-center justify-between gap-2">
              <span>{a.name}</span>
              {candidates && (
                <Button
                  type="button" variant="ghost" size="icon-sm" disabled={busy}
                  aria-label={t("Remove {name} from this lead", { name: a.name })} onClick={() => void remove(a.id)}
                >
                  <X className="size-4" />
                </Button>
              )}
            </li>
          ))}
        </ul>
        {candidates && available.length > 0 && (
          <div className="flex gap-2">
            <Select
              items={Object.fromEntries(available.map((c) => [c.id, c.name]))}
              value={picked} onValueChange={(v) => setPicked(v ?? "")}
            >
              <SelectTrigger className="flex-1" aria-label={t("Person to assign")}>
                <SelectValue placeholder={t("Choose a person")} />
              </SelectTrigger>
              <SelectContent>
                {available.map((c) => <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>)}
              </SelectContent>
            </Select>
            <Button type="button" size="sm" disabled={busy || !picked} onClick={() => void add()}>{t("Assign")}</Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
