// Per-building usage figures for the Buildings list: app users, apartments, penetration. Server-only.
import type { Account } from "@prisma/client";
import { unstable_cache } from "next/cache";
import { assertCan, type SessionUser } from "@/lib/auth/guards";
import { bakuToday } from "@/lib/baku-time";
import { fetchPartnerStats } from "@/lib/partner-api/client";
import { resolvePartnerCredentials, type PartnerCredentials } from "@/lib/partner-api/credentials";
import { penetrationPct } from "@/lib/penetration";
import { inclusiveEndDate, resolvePeriod } from "@/lib/reports/period";

/** Null means "no figure" and renders as a dash. It is never replaced with 0. */
export type BuildingUsage = { appUsers: number | null; apartments: number | null; penetration: number | null };

const CACHE_SECONDS = 300;

type Window = { dateFrom: string; dateTo: string };
type ReadAppUsers = (creds: PartnerCredentials, window: Window) => Promise<number>;

// THE NUMERATOR IS `logged_in_users` ("installed and logged in"), the ACTIVE half of the dashboard's
// "App users (active/total)". Not `total_users`: the contract lets that exceed installs, so it counts
// residents who do not have the app, and the owner asked for "users using the app".
// pageSize 1 because the payment rows are never read.
export const fetchAppUsers: ReadAppUsers = async (creds, window) =>
  (await fetchPartnerStats({ ...creds, ...window, page: 1, pageSize: 1 })).logged_in_users;

// Same cache the OKR totals use (../okr/company-partner-totals.ts), and like there the value is a bare
// number: the response also carries a payer's name, which must not be cached. Keyed on partner and
// window only, never the key. A failure throws, so it is retried on the next view, not remembered.
const readAppUsersCached: ReadAppUsers = (creds, window) =>
  unstable_cache(
    () => fetchAppUsers(creds, window),
    ["building-app-users", creds.partner, window.dateFrom, window.dateTo],
    { revalidate: CACHE_SECONDS },
  )();

/**
 * `accounts` MUST come from a scope-aware reader (listAccounts): this adds figures to rows the caller
 * may already see and does no scoping of its own.
 *
 * Never rejects because of the upstream: a building whose fetch fails just has no app-user figure.
 * It can still take as long as the slowest partner request (10s at most), so the page streams it.
 * `read` exists for tests, because unstable_cache throws outside a Next request.
 */
export async function getBuildingUsage(
  user: SessionUser,
  accounts: Account[],
  read: ReadAppUsers = readAppUsersCached,
): Promise<Record<string, BuildingUsage>> {
  assertCan(user, "view_usage_analytics");
  // The dashboard's default window. logged_in_users does not depend on it, but the API requires one.
  const period = resolvePeriod({ type: "MONTH" });
  const window = { dateFrom: bakuToday(period.from), dateTo: inclusiveEndDate(period.to) };

  const entries = await Promise.all(
    accounts.map(async (a): Promise<[string, BuildingUsage]> => {
      let appUsers: number | null = null;
      try {
        // The consent gate runs BEFORE the cache, so a revoked link stops showing a cached figure.
        const creds = resolvePartnerCredentials(a);
        if (creds) appUsers = await read(creds, window);
      } catch {
        // Upstream or credential failure: no figure. The cause is deliberately not logged.
      }
      const apartments = storedApartments(a);
      return [a.id, { appUsers, apartments, penetration: penetrationPct(appUsers, apartments) }];
    }),
  );
  return Object.fromEntries(entries);
}

/** What the list can show at once, before any partner request has answered. */
export function storedApartments(account: Account): number | null {
  return account.partnerLinkConfirmedAt ? account.unitCount : null;
}
