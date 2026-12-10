// Penetration rate = app users / apartments, as a percentage with one decimal place.
//
// NOT CAPPED AT 100. The numerator counts PEOPLE (Partner API `logged_in_users`) and the denominator
// counts APARTMENTS, and several residents of one apartment can each have the app, so a figure above
// 100% is a real answer. Capping it would hide that.
//
// Null when either side is unknown, and when there are no apartments to divide by: the caller shows
// a dash, because a 0% there would be a claim nobody measured. A known zero users IS 0%.
export function penetrationPct(appUsers: number | null, apartments: number | null): number | null {
  if (appUsers === null || apartments === null || apartments <= 0) return null;
  return Math.round((appUsers / apartments) * 1000) / 10;
}
