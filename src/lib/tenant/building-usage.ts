// Per-building usage figures for the Buildings list: app users, apartments, penetration. Server-only.
import type { Account } from "@prisma/client";
import { assertCan, type SessionUser } from "@/lib/auth/guards";
import { bakuToday } from "@/lib/baku-time";
import { fetchPartnerStats } from "@/lib/partner-api/client";
import { resolvePartnerCredentials, type PartnerCredentials } from "@/lib/partner-api/credentials";
import { penetrationPct } from "@/lib/penetration";
import { inclusiveEndDate, resolvePeriod } from "@/lib/reports/period";
import { prisma } from "@/db/client";
import { liveApartments } from "./unit-counts";

/** Null means "no figure" and renders as a dash. It is never replaced with 0. */
export type BuildingUsage = { appUsers: number | null; apartments: number | null; penetration: number | null };

type Window = { dateFrom: string; dateTo: string };
type ReadAppUsers = (creds: PartnerCredentials, window: Window) => Promise<number>;
type ReadApartments = (account: Account) => Promise<number | null>;

// THE NUMERATOR IS `logged_in_users` ("installed and logged in"), the ACTIVE half of the dashboard's
// "App users (active/total)". Not `total_users`: the contract lets that exceed installs, so it counts
// residents who do not have the app, and the owner asked for "users using the app".
// pageSize 1 because the payment rows are never read.
export const fetchAppUsers: ReadAppUsers = async (creds, window) =>
  (await fetchPartnerStats({ ...creds, ...window, page: 1, pageSize: 1 })).logged_in_users;

// NO CACHE (owner decision): partner data changes constantly on the app side, so every view of the
// Buildings list reads the partner API live. Apartments are read live too and written back to the
// stored column, which stays only as the fallback when the live read fails.
const readApartmentsLive: ReadApartments = (account) => liveApartments(prisma, account);

/**
 * `accounts` MUST come from a scope-aware reader (listAccounts): this adds figures to rows the caller
 * may already see and does no scoping of its own.
 *
 * Never rejects because of the upstream: a building whose fetch fails just has no app-user figure.
 * It can still take as long as the slowest partner request (10s at most), so the page streams it.
 * `read` / `readApartments` exist for tests.
 */
export async function getBuildingUsage(
  user: SessionUser,
  accounts: Account[],
  read: ReadAppUsers = fetchAppUsers,
  readApartments: ReadApartments = readApartmentsLive,
): Promise<Record<string, BuildingUsage>> {
  assertCan(user, "view_usage_analytics");
  // The dashboard's default window. logged_in_users does not depend on it, but the API requires one.
  const period = resolvePeriod({ type: "MONTH" });
  const window = { dateFrom: bakuToday(period.from), dateTo: inclusiveEndDate(period.to) };

  const entries = await Promise.all(
    accounts.map(async (a): Promise<[string, BuildingUsage]> => {
      let appUsers: number | null = null;
      const creds = (() => { try { return resolvePartnerCredentials(a); } catch { return null; } })();
      const [users, live] = await Promise.all([
        creds ? read(creds, window).catch(() => null) : Promise.resolve(null),
        creds ? readApartments(a).catch(() => null) : Promise.resolve(null),
      ]);
      appUsers = users;
      // Live figure first; the stored one only when the live read failed.
      const apartments = live ?? storedApartments(a);
      return [a.id, { appUsers, apartments, penetration: penetrationPct(appUsers, apartments) }];
    }),
  );
  return Object.fromEntries(entries);
}

/** What the list can show at once, before any partner request has answered. */
export function storedApartments(account: Account): number | null {
  return account.partnerLinkConfirmedAt ? account.unitCount : null;
}
