"use client";

// THE WON QUESTIONS, asked before a lead moves into a WON stage. The answers are written onto the
// account the move creates (moveLeadStage -> convertLeadToAccount), so they are asked up front
// rather than left as a chore on the account page.
//
// THREE REAL ANSWERS to the first question, and the third is not the second:
//   Yes      -> takesOnlinePayments: true
//   No       -> takesOnlinePayments: false   (the building is excluded from settlements)
//   Not sure -> takesOnlinePayments: null    (NOT excluded; still to be found out)
// The two are distinguishable in the database on purpose and drive different behaviour downstream,
// which is why nothing is pre-selected: a default would be an answer nobody gave.

import React from "react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { useT } from "@/lib/i18n/client";
import type { MessageKey } from "@/lib/i18n/core";

export type OnlinePaymentsAnswer = "yes" | "no" | "unsure";
export type CollectionAnswer = "QONSHU" | "SELF";

/** Exactly the `wonDetails` member of POST /api/leads/[id]/move's body. */
export type WonDetailsPayload = {
  takesOnlinePayments: boolean | null;
  collectionMode: CollectionAnswer;
};

/**
 * The collection mode the server's schema defaults to (Account.collectionMode @default(QONSHU)).
 * The body requires the field even when the second question is not asked, so a No / Not sure
 * answer sends the default rather than inventing a choice the user never made.
 */
export const DEFAULT_COLLECTION_MODE: CollectionAnswer = "QONSHU";

export type WonDetailsErrors = Partial<Record<"online" | "collection", string>>;

/** Validate the two answers and build the request payload. Pure, so it is testable without a DOM. */
export function buildWonDetails(
  online: OnlinePaymentsAnswer | null,
  collection: CollectionAnswer | null,
): { ok: true; value: WonDetailsPayload } | { ok: false; errors: WonDetailsErrors } {
  if (online === null) return { ok: false, errors: { online: "Pick an answer. “Not sure” is fine." } };
  if (online === "yes") {
    if (collection === null) return { ok: false, errors: { collection: "Pick who collects the payments." } };
    return { ok: true, value: { takesOnlinePayments: true, collectionMode: collection } };
  }
  return {
    ok: true,
    value: { takesOnlinePayments: online === "no" ? false : null, collectionMode: DEFAULT_COLLECTION_MODE },
  };
}

const ONLINE_OPTIONS: readonly { value: OnlinePaymentsAnswer; label: MessageKey }[] = [
  { value: "yes", label: "Yes" },
  { value: "no", label: "No" },
  { value: "unsure", label: "Not sure" },
];

const COLLECTION_OPTIONS: readonly { value: CollectionAnswer; label: MessageKey }[] = [
  { value: "QONSHU", label: "Yes, we collect" },
  { value: "SELF", label: "No, they collect" },
];

function Choice<T extends string>({
  label, options, value, onChange, disabled, error, errorId,
}: {
  label: MessageKey;
  options: readonly { value: T; label: MessageKey }[];
  value: T | null;
  onChange(v: T): void;
  disabled?: boolean;
  error?: string;
  errorId: string;
}) {
  const t = useT();
  const labelId = `${errorId}-label`;
  return (
    <div className="space-y-1.5">
      <p id={labelId} className="text-sm font-medium">{t(label)}</p>
      <div role="radiogroup" aria-labelledby={labelId} aria-describedby={error ? errorId : undefined} className="flex flex-wrap gap-2">
        {options.map((o) => {
          const selected = o.value === value;
          return (
            <button
              key={o.value}
              type="button"
              role="radio"
              aria-checked={selected}
              disabled={disabled}
              onClick={() => onChange(o.value)}
              className={cn(
                "rounded-full border px-3 py-1 text-xs font-medium transition-colors duration-150",
                "focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:opacity-50",
                selected
                  ? "border-primary bg-primary text-primary-foreground"
                  : "border-border bg-background text-muted-foreground hover:text-foreground hover:bg-muted/50",
              )}
            >
              {t(o.label)}
            </button>
          );
        })}
      </div>
      {error && <p id={errorId} className="text-xs text-destructive">{t.dyn(error)}</p>}
    </div>
  );
}

export interface WonDetailsDialogProps {
  open: boolean;
  stageName: string;
  submitting?: boolean;
  onCancel(): void;
  onConfirm(details: WonDetailsPayload): void;
}

export function WonDetailsDialog({ open, stageName, submitting = false, onCancel, onConfirm }: WonDetailsDialogProps) {
  const t = useT();
  const [online, setOnline] = React.useState<OnlinePaymentsAnswer | null>(null);
  const [collection, setCollection] = React.useState<CollectionAnswer | null>(null);
  const [errors, setErrors] = React.useState<WonDetailsErrors>({});

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (submitting) return;
    const result = buildWonDetails(online, collection);
    if (!result.ok) {
      setErrors(result.errors);
      return;
    }
    setErrors({});
    onConfirm(result.value);
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (next || submitting) return;
        onCancel();
      }}
      disablePointerDismissal={submitting}
    >
      <DialogContent showCloseButton={!submitting} className="sm:max-w-md">
        <form onSubmit={handleSubmit} noValidate className="grid gap-4">
          <DialogHeader>
            <DialogTitle>{t("Closing as {stage}", { stage: stageName })}</DialogTitle>
            <DialogDescription>{t("Two quick questions before this lead becomes a building.")}</DialogDescription>
          </DialogHeader>

          <Choice
            label="Does this building accept online payments?"
            options={ONLINE_OPTIONS}
            value={online}
            disabled={submitting}
            error={errors.online}
            errorId="won-online-error"
            onChange={(v) => {
              setOnline(v);
              setErrors({});
            }}
          />

          {online === "yes" && (
            <Choice
              label="Do we collect on their behalf?"
              options={COLLECTION_OPTIONS}
              value={collection}
              disabled={submitting}
              error={errors.collection}
              errorId="won-collection-error"
              onChange={(v) => {
                setCollection(v);
                setErrors({});
              }}
            />
          )}

          <DialogFooter>
            <Button type="button" variant="outline" disabled={submitting} onClick={onCancel}>
              {t("Cancel")}
            </Button>
            <Button type="submit" disabled={submitting}>{t("Continue")}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
