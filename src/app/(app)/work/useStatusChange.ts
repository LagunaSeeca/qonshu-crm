"use client";
import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { useT } from "@/lib/i18n/client";
import { serverText } from "@/lib/i18n/server-text";
import type { WorkBoardItem, WorkStatus } from "@/lib/work-board-types";
import { canChangeStatus, statusUrl, withStatus } from "./board";
import { refusalKey } from "./forms";

// One entry per card, kept for as long as that card needs it:
//   saving  the request is on its way. A second move on the card is refused until it settles.
//   saved   the server accepted it. Kept only until a list arrives that shows it, so a refresh that
//           another card started cannot flash the old status back.
type Pending = { status: WorkStatus; from: WorkStatus; reason?: string; saving: boolean };

/**
 * OPTIMISTIC STATUS CHANGES. The card moves the moment it is dropped or picked; the request follows
 * and carries the status the person saw (`from`), so the server can tell when someone else got
 * there first. A failure puts only that card back, and a toast says why.
 */
export function useStatusChange(items: WorkBoardItem[]) {
  const t = useT();
  const router = useRouter();
  const [pending, setPending] = useState<Record<string, Pending>>({});
  // Cancelling needs a reason, so that one move waits for the dialog before anything is sent.
  const [cancelling, setCancelling] = useState<WorkBoardItem | null>(null);

  // A saved change is forgotten once the list stops showing the status it started from: either
  // the server caught up, or someone else moved the card again, and then the server's copy rules.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- reconciling with a list that arrived from the server
    setPending((p) => {
      let next: Record<string, Pending> | null = null;
      for (const [key, e] of Object.entries(p)) {
        if (e.saving) continue;
        const item = items.find((i) => i.key === key);
        if (!item || item.status !== e.from) {
          next ??= { ...p };
          delete next[key];
        }
      }
      return next ?? p;
    });
  }, [items]);

  const shown = useMemo(
    () => items.map((i) => (pending[i.key] ? withStatus(i, pending[i.key].status, pending[i.key].reason) : i)),
    [items, pending],
  );
  const saving = useMemo(() => new Set(Object.keys(pending).filter((k) => pending[k].saving)), [pending]);

  async function change(item: WorkBoardItem, status: WorkStatus, reason?: string) {
    const shownStatus = pending[item.key]?.status ?? item.status;
    if (!canChangeStatus(item) || shownStatus === status || pending[item.key]?.saving) return;
    if (status === "CANCELLED" && !reason) return setCancelling(item);
    const key = item.key;
    const drop = () =>
      setPending((p) => {
        const next = { ...p };
        delete next[key];
        return next;
      });
    setPending((p) => ({ ...p, [key]: { status, from: shownStatus, reason, saving: true } }));
    const fallback = t("Couldn't change the status. Please try again.");
    try {
      const res = await fetch(statusUrl(item), {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ status, from: shownStatus, reason }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as Record<string, unknown> | null;
        drop();
        const known = refusalKey(res.status, body);
        toast.error(known ? t(known) : serverText(t, body?.message, fallback));
        if (res.status === 409) router.refresh();
        return;
      }
      setPending((p) => (p[key] ? { ...p, [key]: { ...p[key], saving: false } } : p));
      router.refresh();
    } catch {
      drop();
      toast.error(fallback);
    }
  }

  const cancelDialog = {
    item: cancelling,
    onClose: () => setCancelling(null),
    onConfirm: (reason: string) => {
      if (cancelling) void change(cancelling, "CANCELLED", reason);
      setCancelling(null);
    },
  };
  return { shown, change, saving, cancelDialog };
}
