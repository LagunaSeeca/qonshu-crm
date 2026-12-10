// One file per area, so a screen's strings sit together. A key may appear in two areas only with
// the SAME translation (i18n.test.ts fails otherwise): a spread would silently pick the last one.
import { common } from "./common";
import { shell } from "./shell";

export const areas = { common, shell };

export const az = { ...common, ...shell } as const;
