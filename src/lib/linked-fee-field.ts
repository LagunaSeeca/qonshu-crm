// Pure (client-safe). A custom account field with one of these labels (trimmed, case-insensitive) is
// not free-standing: it IS Account.monthlyServiceFee. See account-fields.ts.
export const LINKED_FEE_LABELS = ["contract value", "monthly service fee"];
export function isLinkedFeeLabel(label: string): boolean {
  return LINKED_FEE_LABELS.includes(label.trim().toLowerCase());
}
