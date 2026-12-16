// Penetration rate = app users / users, as a percentage with one decimal place.
//
// "App users" is the logged-in count (Partner API `logged_in_users`); "users" is everyone registered
// in the partner system for the building (`total_users`). Apartments are NOT the denominator.
//
// NOT CAPPED AT 100. The two counts come from different places in the partner system and the
// contract does not promise logged_in_users <= total_users, so a figure above 100% is reported as
// it is rather than hidden.
//
// Null when either side is unknown, and when there are no users to divide by: the caller shows a
// dash, because a 0% there would be a claim nobody measured. A known zero app users IS 0%.
export function penetrationPct(appUsers: number | null, users: number | null): number | null {
  if (appUsers === null || users === null || users <= 0) return null;
  return Math.round((appUsers / users) * 1000) / 10;
}
