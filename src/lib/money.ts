import { DEFAULT_LOCALE, localizeNumber, type Locale } from "@/lib/i18n/core";

// All amounts from the partner API are AZN. narrowSymbol renders "₼" rather than "AZN".
const FORMATTERS = {
  0: new Intl.NumberFormat("en-US", { style: "currency", currency: "AZN", currencyDisplay: "narrowSymbol", minimumFractionDigits: 0, maximumFractionDigits: 0 }),
  2: new Intl.NumberFormat("en-US", { style: "currency", currency: "AZN", currencyDisplay: "narrowSymbol", minimumFractionDigits: 2, maximumFractionDigits: 2 }),
} as const;

export function formatMoney(n: number, opts?: { decimals?: 0 | 2; locale?: Locale }): string {
  const en = FORMATTERS[opts?.decimals ?? 0].format(n);
  const locale = opts?.locale ?? DEFAULT_LOCALE;
  // Azerbaijani writes the currency after the amount: "1 234 ₼".
  return locale === "az" ? `${localizeNumber(en.replace("₼", ""), locale)}\u00a0₼` : en;
}
