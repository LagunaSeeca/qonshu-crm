// THE DUPLICATE WARNING. Deliberately loud, deliberately non-blocking.
//
// Two people MAY work the same building — that is a product decision, not an oversight — so there
// is nothing to refuse. The warning is therefore the only thing standing between the viewer and a
// wasted phone call, which rules out a tooltip: a hover affordance does not exist on the phone
// that most of this register is filled in on, and it is invisible exactly when it matters.
//
// So: an amber chip with a Users icon, always rendered on the row and on the card, plus a
// full-width callout at the top of the row panel and (for the two strong kinds) in the promote
// dialog. Nothing here can stop a submit.

import Link from "next/link";
import { Users } from "lucide-react";
import { useT } from "@/lib/i18n/client";
import { cn } from "@/lib/utils";
import { sortWarnings, warningKey, warningText, type ProspectWarning } from "./types";

/** One amber chip. Compact enough to sit in a table cell next to the building name. */
export function WarningChip({ warning, className }: { warning: ProspectWarning; className?: string }) {
  const t = useT();
  return (
    <span
      className={cn(
        "inline-flex max-w-full items-center gap-1 rounded-full border border-amber-500/40 bg-amber-500/10 px-2 py-0.5 text-[11px] font-medium text-amber-700 dark:text-amber-300",
        className,
      )}
    >
      <Users size={11} className="shrink-0" aria-hidden="true" />
      <span className="truncate">{warningText(warning, t)}</span>
    </span>
  );
}

/**
 * Every warning on a row, strongest first. Stacks rather than collapsing to a count: "already a
 * client AND already a lead" are two different things to go and check.
 */
export function WarningChips({ warnings, className }: { warnings: readonly ProspectWarning[]; className?: string }) {
  if (warnings.length === 0) return null;
  return (
    <span className={cn("flex flex-wrap items-center gap-1", className)}>
      {sortWarnings(warnings).map((w, i) => (
        <WarningChip key={warningKey(w, i)} warning={w} />
      ))}
    </span>
  );
}

/**
 * The full-width amber callout for the panel header and the promote dialog.
 *
 * The LEAD variant is the only one that links anywhere: its id is the one identifier the server
 * discloses, and opening the lead is the action the viewer wants. An ACCOUNT warning carries no id
 * — so there is no link, and none is fabricated from the name.
 */
export function WarningCallout({
  warnings,
  className,
}: {
  warnings: readonly ProspectWarning[];
  className?: string;
}) {
  const t = useT();
  if (warnings.length === 0) return null;
  return (
    <div
      role="alert"
      className={cn(
        "w-full rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-xs text-amber-800 dark:text-amber-200",
        className,
      )}
    >
      <div className="flex items-start gap-2">
        <Users size={14} className="mt-px shrink-0" aria-hidden="true" />
        <div className="min-w-0 space-y-1">
          <p className="font-medium">{t("Someone is already on this building")}</p>
          <ul className="space-y-1">
            {sortWarnings(warnings).map((w, i) => (
              <li key={warningKey(w, i)} className="flex flex-wrap items-center gap-2">
                <span>{warningText(w, t)}</span>
                {w.kind === "LEAD" && (
                  <Link
                    href={`/crm/${w.leadId}`}
                    className="font-medium underline underline-offset-2 hover:no-underline"
                  >
                    {t("Open lead")}
                  </Link>
                )}
              </li>
            ))}
          </ul>
          {/* Said out loud, because the chip alone reads like a refusal. */}
          <p className="text-amber-700/80 dark:text-amber-300/80">
            {t("You can still work it — check with them first so the building is not called twice.")}
          </p>
        </div>
      </div>
    </div>
  );
}
