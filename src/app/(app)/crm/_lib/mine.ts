// Pure (no server imports) so the "use client" CrmFilters can share it with the server pages.

/**
 * "ONLY MINE" HAS TWO DIFFERENT DEFAULTS ON PURPOSE. Do not "unify" them.
 *
 *  - BOARD: ON unless `?mine=0`. The CRM read is company-wide, so a rep landing on an unfiltered
 *    board would have their own handful of buildings buried under every building in the company.
 *    The board is a working tool; seeing everyone's book is a deliberate, one-click act.
 *  - LIST: OFF unless `?mine=1`. The dashboard's open-leads link lands here with `mine=1` for the
 *    owner's own leads, and the owner then widens freely; a bare `/crm/list` is the registry view
 *    and should show everything.
 *
 * Each surface passes its own default; the URL only carries `mine` when it differs from that
 * default (see `mineParam`), so a bare URL always means that surface's default.
 */
export type MineDefault = boolean;
export const BOARD_MINE_DEFAULT: MineDefault = true;
export const LIST_MINE_DEFAULT: MineDefault = false;

/** `?mine=` resolved against a surface's default: "1" forces on, "0" forces off, else the default. */
export function resolveMineOnly(raw: string | undefined, defaultOn: MineDefault): boolean {
  if (raw === "1") return true;
  if (raw === "0") return false;
  return defaultOn;
}
export const resolveBoardMineOnly = (raw: string | undefined) => resolveMineOnly(raw, BOARD_MINE_DEFAULT);
export const resolveListMineOnly = (raw: string | undefined) => resolveMineOnly(raw, LIST_MINE_DEFAULT);

/** The `mine` query value to write for `mineOnly` on a surface with `defaultOn`; null = omit. */
export function mineParam(mineOnly: boolean, defaultOn: MineDefault): "1" | "0" | null {
  if (mineOnly === defaultOn) return null;
  return mineOnly ? "1" : "0";
}
