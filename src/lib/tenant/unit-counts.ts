// The apartment count behind the penetration rate on the Buildings list. Server-only.
//
// The partner stats response carries no unit or resident total, so the count has to come from
// fetchPartnerObjects — a payload holding every resident's name, phone number and debt. THE RULE OF
// THIS FILE: that payload never leaves `countApartments`. What is stored is one integer and a
// timestamp; what is returned and logged is account ids and the fixed reason words below. An
// upstream error object is never logged or re-thrown either: a JSON or schema error can quote the
// body it choked on.
import type { Account, Prisma, PrismaClient } from "@prisma/client";
import { fetchPartnerObjects } from "@/lib/partner-api/client";
import { resolvePartnerCredentials } from "@/lib/partner-api/credentials";
import { InvalidApiKeyError, PartnerApiUnavailableError, UnknownPartnerError } from "@/lib/partner-api/errors";

export type UnitCountFailure =
  | "invalid_key"
  | "unknown_partner"
  | "unavailable"
  | "empty_portfolio"
  | "link_changed"
  | "error";

type Outcome = "updated" | "not_linked" | { failed: UnitCountFailure };

/** Counts only: `total` = approved, linked buildings; `deferred` = not reached in the time budget. */
export type UnitCountSummary = { total: number; updated: number; failed: number; deferred: number };

const CONCURRENCY = 4;
const REQUEST_TIMEOUT_MS = 15_000;
// No new building is started after this, so budget + one request stays inside the routes'
// 60-second maxDuration. The oldest counts go first, so whatever is deferred leads the next run.
const TIME_BUDGET_MS = 40_000;

// Null for a portfolio with no buildings in it at all. A linked complex always has some, so an empty
// list is an upstream fault, and storing 0 would wipe the last good count. (A COMMERCIAL complex
// with buildings and no apartments is a genuine 0.)
async function countApartments(creds: { baseUrl: string | undefined; apiKey: string; partner: string }): Promise<number | null> {
  const { buildings } = await fetchPartnerObjects({ ...creds, timeoutMs: REQUEST_TIMEOUT_MS });
  if (buildings.length === 0) return null;
  const apartments = buildings.reduce((sum, b) => sum + b.blocks.reduce((n, bl) => n + bl.apartments.length, 0), 0);
  // A COMMERCIAL complex has offices instead of apartments (owner decision): count those.
  if (apartments > 0) return apartments;
  return buildings.reduce((sum, b) => sum + b.offices.length, 0);
}

function failureReason(e: unknown): UnitCountFailure {
  if (e instanceof InvalidApiKeyError) return "invalid_key";
  if (e instanceof UnknownPartnerError) return "unknown_partner";
  if (e instanceof PartnerApiUnavailableError) return "unavailable";
  return "error";
}

/**
 * LIVE apartment count for one building, read from the partner API right now and written back to
 * the stored column. Null when unlinked or on any failure (the stored count is then left as it was).
 * Never throws. Used by the Buildings list so every view shows the partner's current figure.
 */
export async function liveApartments(db: PrismaClient, account: Account): Promise<number | null> {
  try {
    const creds = resolvePartnerCredentials(account);
    if (!creds) return null;
    const count = await countApartments(creds);
    if (count === null) return null;
    await db.$executeRaw`
      UPDATE "Account"
      SET "unitCount" = ${count}, "unitCountSyncedAt" = (now() AT TIME ZONE 'UTC')
      WHERE "id" = ${account.id}
        AND "externalPartnerKey" = ${creds.partner}
        AND "partnerLinkConfirmedAt" IS NOT NULL`;
    return count;
  } catch (e) {
    fail(account.id, failureReason(e));
    return null;
  }
}

// NEVER THROWS. A failure leaves the stored count exactly as it was.
async function syncOne(db: PrismaClient, account: Account): Promise<Outcome> {
  try {
    // THE CONSENT GATE, and the only one: null for an unlinked account and for a link still waiting
    // for approval, so neither is ever fetched (see ../partner-api/credentials.ts).
    const creds = resolvePartnerCredentials(account);
    if (!creds) return "not_linked";
    const count = await countApartments(creds);
    if (count === null) return fail(account.id, "empty_portfolio");
    // RAW SQL so that `updatedAt` is not bumped: the Buildings list is ordered by it, and a nightly
    // job must not reshuffle it. The WHERE re-checks the link, because it can be cleared or pointed
    // at another complex while the request is in flight.
    const written = await db.$executeRaw`
      UPDATE "Account"
      SET "unitCount" = ${count}, "unitCountSyncedAt" = (now() AT TIME ZONE 'UTC')
      WHERE "id" = ${account.id}
        AND "externalPartnerKey" = ${creds.partner}
        AND "partnerLinkConfirmedAt" IS NOT NULL`;
    return written === 1 ? "updated" : fail(account.id, "link_changed");
  } catch (e) {
    return fail(account.id, failureReason(e));
  }
}

function fail(accountId: string, reason: UnitCountFailure): Outcome {
  console.warn(`unit count sync failed: account=${accountId} reason=${reason}`);
  return { failed: reason };
}

/** One building, for the moment its partner link is approved. Never throws. */
export async function syncAccountUnitCount(db: PrismaClient, accountId: string): Promise<void> {
  try {
    const account = await db.account.findUnique({ where: { id: accountId } });
    if (account) await syncOne(db, account);
  } catch {
    fail(accountId, "error");
  }
}

/**
 * Every approved, linked building in `where` (the cron passes nothing and covers every company; the
 * owner's button passes their own scope). A failing building is counted and skipped.
 */
export async function syncUnitCounts(
  db: PrismaClient,
  where: Prisma.AccountWhereInput = {},
  opts: { timeBudgetMs?: number } = {},
): Promise<UnitCountSummary> {
  const queue = await db.account.findMany({
    where: { AND: [where, { externalPartnerKey: { not: null } }] },
    orderBy: [{ unitCountSyncedAt: { sort: "asc", nulls: "first" } }, { id: "asc" }],
  });
  const deadline = Date.now() + (opts.timeBudgetMs ?? TIME_BUDGET_MS);
  const summary: UnitCountSummary = { total: 0, updated: 0, failed: 0, deferred: 0 };
  let next = 0;
  async function worker() {
    while (next < queue.length && Date.now() < deadline) {
      const outcome = await syncOne(db, queue[next++]);
      if (outcome === "not_linked") continue;
      summary.total += 1;
      if (outcome === "updated") summary.updated += 1;
      else summary.failed += 1;
    }
  }
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  // Pending links left in the queue are not waiting for a count, so they are not "deferred".
  summary.deferred = queue.slice(next).filter((a) => a.partnerLinkConfirmedAt !== null).length;
  summary.total += summary.deferred;
  return summary;
}
