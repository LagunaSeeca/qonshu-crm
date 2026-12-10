// THE TRANSLATION CORE. Pure: no React, no next/headers, so both the server (server.ts) and the
// browser (client.tsx) build on it and a test can call it directly.
//
// THE KEY IS THE ENGLISH SENTENCE. There is no en.json: `t("Open leads")` returns its own key in
// English and the dictionary entry in Azerbaijani. Two reasons over invented ids:
//   * the JSX keeps reading as the UI it draws, and the component tests that assert on English
//     copy keep asserting on what an English user sees;
//   * MessageKey is `keyof typeof az`, so a string nobody translated is a COMPILE ERROR rather
//     than an English sentence discovered later on an Azerbaijani screen.
import { az } from "./az";

export const LOCALES = ["en", "az"] as const;
export type Locale = (typeof LOCALES)[number];
export const DEFAULT_LOCALE: Locale = "en";
export const LOCALE_COOKIE = "qonshu-locale";
/** Each language named in itself, so a reader who cannot read the current one can find theirs. */
export const LOCALE_NAMES: Record<Locale, string> = { en: "English", az: "Azərbaycan" };

export type MessageKey = keyof typeof az;
export type Vars = Record<string, string | number>;

// A cookie is client input: anything unrecognised is the default, never an error.
export function parseLocale(raw: string | null | undefined): Locale {
  return (LOCALES as readonly string[]).includes(raw ?? "") ? (raw as Locale) : DEFAULT_LOCALE;
}

function interpolate(template: string, vars?: Vars): string {
  if (!vars) return template;
  // An unknown placeholder is left visible rather than rendered as "undefined".
  return template.replace(/\{(\w+)\}/g, (whole, name: string) =>
    Object.hasOwn(vars, name) ? String(vars[name]) : whole,
  );
}

export type Translator = {
  (key: MessageKey, vars?: Vars): string;
  locale: Locale;
  /**
   * For text that arrives as DATA (a stage name, an onboarding step, a server error message). The
   * ones we ship have a translation; the ones a user typed do not, and come back unchanged.
   */
  dyn(text: string): string;
  /**
   * Count-dependent text. `{count}` is filled in (grouped) automatically. Azerbaijani nouns stay
   * singular after a number, so both keys usually share one translation.
   */
  n(count: number, one: MessageKey, other: MessageKey, vars?: Vars): string;
  /** A plain number, grouped for the locale. */
  num(value: number): string;
};

const AZ: Record<string, string> = az;

export function createTranslator(locale: Locale): Translator {
  const lookup = (key: string) => (locale === "az" && Object.hasOwn(AZ, key) ? AZ[key] : key);
  const t = ((key: MessageKey, vars?: Vars) => interpolate(lookup(key), vars)) as Translator;
  t.locale = locale;
  t.dyn = (text) => lookup(text);
  t.num = (value) => localizeNumber(value.toLocaleString("en-US"), locale);
  t.n = (count, one, other, vars) => t(count === 1 ? one : other, { count: t.num(count), ...vars });
  return t;
}

// Re-punctuates an en-US number ("1,234.5") for Azerbaijani ("1 234,5"), rather than asking Intl
// for "az": browsers ship different subsets of locale data, and a browser that lacks it silently
// formats in its own language, which is a hydration mismatch. The separator is a NO-BREAK space so
// an amount never wraps in half.
export function localizeNumber(enUs: string, locale: Locale): string {
  if (locale !== "az") return enUs;
  return enUs.replace(/[.,]/g, (c) => (c === "," ? "\u00a0" : ","));
}

const MONTHS_AZ = ["yanvar", "fevral", "mart", "aprel", "may", "iyun", "iyul", "avqust", "sentyabr", "oktyabr", "noyabr", "dekabr"];
// Written out, not sliced: the first three letters of iyun and iyul are the same.
const MONTHS_AZ_SHORT = ["yan", "fev", "mar", "apr", "may", "iyn", "iyl", "avq", "sen", "okt", "noy", "dek"];
const MONTHS_EN = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const DAYS_AZ = ["bazar", "bazar ertəsi", "çərşənbə axşamı", "çərşənbə", "cümə axşamı", "cümə", "şənbə"];
const DAYS_AZ_SHORT = ["B.", "B.e.", "Ç.a.", "Ç.", "C.a.", "C.", "Ş."];
const DAYS_EN = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/** `month` is 0-based, as Date#getUTCMonth returns it. */
export function monthName(month: number, locale: Locale, width: "long" | "short" = "long"): string {
  if (locale === "az") return (width === "short" ? MONTHS_AZ_SHORT : MONTHS_AZ)[month];
  return width === "short" ? MONTHS_EN[month].slice(0, 3) : MONTHS_EN[month];
}

/** `day` is 0 = Sunday, as Date#getUTCDay returns it. */
export function dayName(day: number, locale: Locale, width: "long" | "short" = "long"): string {
  if (locale === "az") return (width === "short" ? DAYS_AZ_SHORT : DAYS_AZ)[day];
  return width === "short" ? DAYS_EN[day].slice(0, 3) : DAYS_EN[day];
}
