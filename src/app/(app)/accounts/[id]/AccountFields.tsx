"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { isLinkedFeeLabel } from "@/lib/linked-fee-field";
import { toast } from "sonner";
import { ListChecks, Settings2 } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useT } from "@/lib/i18n/client";

type FieldType = "TEXT" | "NUMBER" | "CURRENCY" | "DATE";
type FieldRow = { fieldDefId: string; label: string; type: FieldType; order: number; value: string };

type Props = {
  accountId: string;
  isAdmin?: boolean;
  /**
   * False renders the VALUES read-only. Separate from `isAdmin`, which only governs the
   * "Manage fields" link (defining the company's columns).
   *
   * An ONBOARDING user is the case this exists for: they may READ an assigned building's custom
   * fields but hold no `edit_accounts`, so the PUT behind these inputs returns 403. Without this,
   * the inputs looked editable and a save failed on blur — the user typed into a field and got an
   * error toast for work the UI had invited. Defaults true so every existing caller is unchanged.
   */
  canEdit?: boolean;
  /**
   * `view_financials`. Without it the server blanks every money column and refuses a write to one, so
   * those rows are left out: an empty box would read as "no figure recorded".
   */
  canEditMoney?: boolean;
  /** `write_settlements`. The linked "Monthly service fee" field is the building's rate: owner-only to edit. */
  canPrice?: boolean;
  /** The account's current monthlyServiceFee (server prop). A change (e.g. saved in Service fees) reloads the rows. */
  feeSyncKey?: string | null;
};

function inputType(type: FieldType): string {
  switch (type) {
    case "NUMBER":
    case "CURRENCY":
      return "number";
    case "DATE":
      return "date";
    default:
      return "text";
  }
}

export function AccountFields({ accountId, isAdmin = false, canEdit = true, canEditMoney = true, canPrice = false, feeSyncKey = null }: Props) {
  const t = useT();
  const router = useRouter();
  const [rows, setRows] = useState<FieldRow[] | null>(null);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [savingId, setSavingId] = useState<string | null>(null);

  async function load() {
    try {
      const res = await fetch(`/api/accounts/${accountId}/fields`);
      if (!res.ok) {
        toast.error(t("Failed to load custom fields."));
        return;
      }
      const all = (await res.json()) as FieldRow[];
      const data = canEditMoney ? all : all.filter((r) => r.type !== "CURRENCY");
      setRows(data);
      setDrafts(Object.fromEntries(data.map((r) => [r.fieldDefId, r.value])));
    } catch {
      toast.error(t("Failed to load custom fields."));
    }
  }

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [accountId, feeSyncKey]);

  async function saveField(fieldDefId: string) {
    const value = drafts[fieldDefId] ?? "";
    const row = rows?.find((r) => r.fieldDefId === fieldDefId);
    if (!row || row.value === value) return; // unchanged, nothing to save
    setSavingId(fieldDefId);
    try {
      const res = await fetch(`/api/accounts/${accountId}/fields`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ fieldDefId, value }),
      });
      if (!res.ok) {
        toast.error(t("Failed to save field. Please try again."));
        return;
      }
      const saved = (await res.json().catch(() => null)) as { value?: string } | null;
      const finalValue = row && isLinkedFeeLabel(row.label) ? (saved?.value ?? value) : value;
      setRows((prev) => (prev ? prev.map((r) => (r.fieldDefId === fieldDefId ? { ...r, value: finalValue } : r)) : prev));
      setDrafts((prev) => ({ ...prev, [fieldDefId]: finalValue }));
      if (row && isLinkedFeeLabel(row.label)) router.refresh(); // Service fees card re-reads the rate
      toast.success(t("Field saved."));
    } catch {
      toast.error(t("Failed to save field. Please try again."));
    } finally {
      setSavingId(null);
    }
  }

  return (
    <Card>
      <CardHeader className="border-b border-border pb-4 flex flex-row items-center justify-between space-y-0">
        <CardTitle className="text-base font-semibold">{t("Details")}</CardTitle>
        {isAdmin && (
          <Link
            href="/accounts/fields"
            className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground transition-colors duration-150"
          >
            <Settings2 className="size-3.5" />
            {t("Manage fields")}
          </Link>
        )}
      </CardHeader>
      <CardContent className="pt-4">
        {rows === null ? (
          <p className="text-sm text-muted-foreground py-2">{t("Loading…")}</p>
        ) : rows.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-8 text-center text-muted-foreground">
            <ListChecks className="size-8 mb-2 opacity-40" />
            <p className="text-sm">{t("No custom fields defined yet")}</p>
            {isAdmin && (
              <Link href="/accounts/fields" className="text-xs text-sky-700 dark:text-sky-400 hover:underline mt-1">
                {t("Define fields")}
              </Link>
            )}
          </div>
        ) : (
          <div className="space-y-3">
            {rows.map((row) => (
              <div key={row.fieldDefId} className="space-y-1.5">
                <Label htmlFor={`field-${row.fieldDefId}`}>{isLinkedFeeLabel(row.label) ? t("Monthly service fee") : row.label}</Label>
                <Input
                  id={`field-${row.fieldDefId}`}
                  type={inputType(row.type)}
                  step={row.type === "CURRENCY" ? "0.01" : undefined}
                  value={drafts[row.fieldDefId] ?? ""}
                  onChange={(e) => setDrafts((prev) => ({ ...prev, [row.fieldDefId]: e.target.value }))}
                  // No blur-save at all without canEdit, rather than letting it fire and 403.
                  onBlur={canEdit && (canPrice || !isLinkedFeeLabel(row.label)) ? () => void saveField(row.fieldDefId) : undefined}
                  readOnly={!canEdit || (isLinkedFeeLabel(row.label) && !canPrice)}
                  disabled={savingId === row.fieldDefId}
                  className={row.type === "NUMBER" || row.type === "CURRENCY" ? "text-right tabular-nums" : undefined}
                />
              </div>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
