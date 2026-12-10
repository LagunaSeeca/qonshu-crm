import { monthName, type Translator } from "./core";

// A machine code ("server_error") or a serialized zod error: nothing a person can read.
const NOT_PROSE = /^(\s*[[{]|[a-z0-9_]+$)/;

/**
 * What to show for a message the SERVER sent: its translation when az/data.ts has one, else the
 * message itself. Outside English, text that was never meant for a reader gives way to `fallback`,
 * which the caller passes already translated. English keeps showing exactly what it always has.
 */
export function serverText(t: Translator, message: unknown, fallback: string): string {
  if (typeof message !== "string" || !message.trim()) return fallback;
  const text = t.dyn(message);
  return t.locale !== "en" && text === message && NOT_PROSE.test(message) ? fallback : text;
}

/**
 * A stage name as the board shows it. Teams may be prefixed ("Baku Sales · Proposal"): only the
 * stage part is ours to translate, the team name stays as typed.
 */
export function stageName(t: Translator, name: string): string {
  const i = name.lastIndexOf(" · ");
  return i < 0 ? t.dyn(name) : name.slice(0, i + 3) + t.dyn(name.slice(i + 3));
}

/**
 * The label resolvePeriod() builds on the server ("May 2026", "Week of 2026-05-04", "Today (2026-05-04)",
 * "2026-05-01 → 2026-05-31", "2026"): English words in it are translated, dates and years are not.
 */
export function periodLabel(t: Translator, label: string): string {
  if (t.locale === "en") return label;
  const today = /^Today \((.+)\)$/.exec(label);
  if (today) return t("Today ({date})", { date: today[1] });
  const week = /^Week of (.+)$/.exec(label);
  if (week) return t("Week of {date}", { date: week[1] });
  const month = /^([A-Za-z]+) (\d{4})$/.exec(label);
  if (month) {
    const i = EN_MONTHS.indexOf(month[1]);
    if (i >= 0) return `${monthName(i, t.locale)} ${month[2]}`;
  }
  return label;
}
const EN_MONTHS = Array.from({ length: 12 }, (_, i) => monthName(i, "en"));
