"use client";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useT } from "@/lib/i18n/client";
import { CANCEL_REASON_MAX, type WorkBoardItem } from "@/lib/work-board-types";

type Props = { item: WorkBoardItem | null; onClose(): void; onConfirm(reason: string): void };

/** Asks why before a card is cancelled. Closing it leaves the card where it was. */
export function CancelDialog({ item, onClose, onConfirm }: Props) {
  return (
    <Dialog open={item !== null} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md">
        {item && <Body key={item.key} item={item} onClose={onClose} onConfirm={onConfirm} />}
      </DialogContent>
    </Dialog>
  );
}

function Body({ item, onClose, onConfirm }: Props & { item: WorkBoardItem }) {
  const t = useT();
  const [reason, setReason] = useState("");
  const [tried, setTried] = useState(false);
  const missing = tried && !reason.trim();
  return (
    <form
      noValidate
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        setTried(true);
        if (reason.trim()) onConfirm(reason.trim());
      }}
    >
      <DialogHeader>
        <DialogTitle>{t("Why is this cancelled?")}</DialogTitle>
        <DialogDescription>{t.dyn(item.title)}</DialogDescription>
      </DialogHeader>
      <div className="space-y-1.5">
        <Label htmlFor="cancel-reason">{t("Reason")}</Label>
        <Textarea
          id="cancel-reason" autoFocus value={reason} maxLength={CANCEL_REASON_MAX} onChange={(e) => setReason(e.target.value)}
          aria-invalid={missing || undefined} aria-describedby={missing ? "cancel-reason-err" : undefined}
        />
        {missing && <p id="cancel-reason-err" role="alert" className="text-xs text-destructive">{t("Write the reason.")}</p>}
      </div>
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onClose}>{t("Back")}</Button>
        <Button type="submit">{t("Mark as cancelled")}</Button>
      </DialogFooter>
    </form>
  );
}
