// One file per area, so a screen's strings sit together. A key may appear in two areas only with
// the SAME translation (i18n.test.ts fails otherwise): a spread would silently pick the last one.
import { common } from "./common";
import { shell } from "./shell";
import { nav } from "./nav";
import { dashboard } from "./dashboard";
import { crm } from "./crm";
import { buildings } from "./buildings";
import { work } from "./work";
import { okrs } from "./okrs";
import { finance } from "./finance";
import { admin } from "./admin";
import { data } from "./data";

export const areas = { common, shell, nav, dashboard, crm, buildings, work, okrs, finance, admin, data };

export const az = {
  ...common,
  ...shell,
  ...nav,
  ...dashboard,
  ...crm,
  ...buildings,
  ...work,
  ...okrs,
  ...finance,
  ...admin,
  ...data,
} as const;
