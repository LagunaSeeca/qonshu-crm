"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Plus } from "lucide-react";
import { useT } from "@/lib/i18n/client";
import type { MessageKey } from "@/lib/i18n/core";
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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

type EntryMethod = "CASH" | "BANK_TRANSFER" | "MANUAL";
type AccountOption = { id: string; name: string };

const METHOD_LABELS: Record<EntryMethod, MessageKey> = { CASH: "Cash", BANK_TRANSFER: "Bank account", MANUAL: "Manual" };

export function AddSettlementEntry({ accounts }: { accounts: AccountOption[] }) {
  const t = useT();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [accountId, setAccountId] = useState(accounts[0]?.id ?? "");
  const [amount, setAmount] = useState("");
  const [method, setMethod] = useState<EntryMethod>("CASH");
  const [occurredAt, setOccurredAt] = useState("");
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);

  const methodItems = {
    CASH: t(METHOD_LABELS.CASH),
    BANK_TRANSFER: t(METHOD_LABELS.BANK_TRANSFER),
    MANUAL: t(METHOD_LABELS.MANUAL),
  };
  const accountItems = Object.fromEntries(accounts.map((a) => [a.id, a.name]));

  function reset() {
    setAccountId(accounts[0]?.id ?? "");
    setAmount("");
    setMethod("CASH");
    setOccurredAt("");
    setNote("");
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!accountId) {
      toast.error(t("Select a building."));
      return;
    }
    setSaving(true);
    try {
      const res = await fetch(`/api/accounts/${accountId}/settlement`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          type: "TRANSFER",
          amount: Number(amount),
          method,
          occurredAt: occurredAt || new Date().toISOString(),
          note: note || undefined,
        }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => null);
        toast.error(
          body?.error === "self_collecting"
            ? t("This building collects its own money, so transfers can't be recorded.")
            : t("Failed to add entry. Please try again."),
        );
        return;
      }
      toast.success(t("Entry added."));
      reset();
      setOpen(false);
      router.refresh();
    } catch {
      toast.error(t("Failed to add entry. Please try again."));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger render={<Button size="sm"><Plus className="h-4 w-4 mr-1.5" />{t("Add entry")}</Button>} />
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t("Add settlement entry")}</DialogTitle>
        </DialogHeader>
        <form onSubmit={submit} id="settlement-entry-form" className="space-y-4 pt-2">
          <div className="space-y-1.5">
            <Label htmlFor="se-account">
              {t("Building")} <span className="text-destructive">*</span>
            </Label>
            <Select items={accountItems} value={accountId} onValueChange={(v) => { if (v) setAccountId(v); }}>
              <SelectTrigger id="se-account">
                <SelectValue placeholder={t("Select a building")} />
              </SelectTrigger>
              <SelectContent>
                {accounts.map((a) => (
                  <SelectItem key={a.id} value={a.id}>{a.name}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="space-y-3">
            <div className="space-y-1.5">
              <Label htmlFor="se-amount">{t("Amount")} <span className="text-destructive">*</span></Label>
              <Input
                id="se-amount"
                type="number"
                min="0"
                step="0.01"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                className="tabular-nums"
                required
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <Label>
              {t("Method")} <span className="text-destructive">*</span>
            </Label>
            <Select items={methodItems} value={method} onValueChange={(v) => { if (v) setMethod(v as EntryMethod); }}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="CASH">{methodItems.CASH}</SelectItem>
                <SelectItem value="BANK_TRANSFER">{methodItems.BANK_TRANSFER}</SelectItem>
                <SelectItem value="MANUAL">{methodItems.MANUAL}</SelectItem>
              </SelectContent>
            </Select>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="se-date">{t("Date")}</Label>
              <Input
                id="se-date"
                type="date"
                value={occurredAt}
                onChange={(e) => setOccurredAt(e.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="se-note">{t("Note")}</Label>
              <Input
                id="se-note"
                placeholder={t("Optional note…")}
                value={note}
                onChange={(e) => setNote(e.target.value)}
              />
            </div>
          </div>
        </form>
        <DialogFooter className="pt-2">
          <Button variant="outline" type="button" onClick={() => setOpen(false)} disabled={saving}>
            {t("Cancel")}
          </Button>
          <Button type="submit" form="settlement-entry-form" disabled={saving || !accountId}>
            {saving ? t("Adding…") : t("Add entry")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
