// Per-building usage figures for the Partner Buildings list: app users, users, apartments, penetration.
// Server-only.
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
export type ApartmentsSource = "api" | "manual";
export type BuildingUsage = {
  appUsers: number | null;
  /** Everyone registered in the partner system for the building (see readStats). */
  users: number | null;
  apartments: number | null;
  /** Where `apartments` came from: the partner API, or the number sales typed in. */
  apartmentsSource: ApartmentsSource | null;
  /** App users / users. */
  penetration: number | null;
};

type Window = { dateFrom: string; dateTo: string };
type Stats = { appUsers: number; users: number };
type ReadStats = (creds: PartnerCredentials, window: Window) => Promise<Stats>;
type ReadApartments = (account: Account) => Promise<number | null>;

// THE NUMERATOR IS `logged_in_users` ("installed and logged in"), the ACTIVE half of the dashboard's
// "App users (active/total)". Not `total_users`: the contract lets that exceed installs, so it counts
// residents who do not have the app, and the owner asked for "users using the app".
//
// USERS IS `total_users`, for both complex types. Live check against the API: for a RESIDENTIAL
// complex total_users = residents_count (every resident added to the system); for a COMMERCIAL one
// total_users = residents_count (the office/property owners) + employees_count, which is exactly
// "employees + office owners". The objects payload carries no employees at all, only owners, so
// stats is the one place the whole figure exists, and it needs no extra request.
// pageSize 1 because the payment rows are never read. Only the two integers leave this function.
export const fetchBuildingStats: ReadStats = async (creds, window) => {
  const s = await fetchPartnerStats({ ...creds, ...window, page: 1, pageSize: 1 });
  return { appUsers: s.logged_in_users, users: s.total_users };
};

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
  read: ReadStats = fetchBuildingStats,
  readApartments: ReadApartments = readApartmentsLive,
): Promise<Record<string, BuildingUsage>> {
  assertCan(user, "view_usage_analytics");
  // The dashboard's default window. logged_in_users does not depend on it, but the API requires one.
  const period = resolvePeriod({ type: "MONTH" });
  const window = { dateFrom: bakuToday(period.from), dateTo: inclusiveEndDate(period.to) };

  const entries = await Promise.all(
    accounts.map(async (a): Promise<[string, BuildingUsage]> => {
      const creds = (() => { try { return resolvePartnerCredentials(a); } catch { return null; } })();
      const [stats, live] = await Promise.all([
        creds ? read(creds, window).catch(() => null) : Promise.resolve(null),
        creds ? readApartments(a).catch(() => null) : Promise.resolve(null),
      ]);
      const appUsers = stats?.appUsers ?? null;
      const users = stats?.users ?? null;
      const { apartments, source } = resolveApartments(live ?? storedApartments(a), a.manualApartmentCount);
      return [a.id, { appUsers, users, apartments, apartmentsSource: source, penetration: penetrationPct(appUsers, users) }];
    }),
  );
  return Object.fromEntries(entries);
}

/**
 * The partner API's count wins when it has one. A COMMERCIAL complex has offices, not apartments, so
 * the API says 0: that is "no apartment count", and the manual number (if any) is used instead.
 */
export function resolveApartments(
  api: number | null, manual: number | null,
): { apartments: number | null; source: ApartmentsSource | null } {
  if (api !== null && api > 0) return { apartments: api, source: "api" };
  if (manual !== null) return { apartments: manual, source: "manual" };
  return api === null ? { apartments: null, source: null } : { apartments: api, source: "api" };
}

/** What the list can show at once, before any partner request has answered. */
export function storedApartments(account: Account): number | null {
  return account.partnerLinkConfirmedAt ? account.unitCount : null;
}

/** The apartments figure available before any partner request has answered. */
export function initialApartments(account: Account): { apartments: number | null; source: ApartmentsSource | null } {
  return resolveApartments(storedApartments(account), account.manualApartmentCount);
}
