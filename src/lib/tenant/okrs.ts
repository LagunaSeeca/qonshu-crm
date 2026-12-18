import type { OkrKeyResult, OkrObjective, OkrUnit, Prisma, PrismaClient } from "@prisma/client";
import { assertCan, can, ForbiddenError, NotFoundError, type SessionUser } from "@/lib/auth/guards";
import {
  DAY_MS,
  type FiscalQuarter,
  daysIn,
  monthsIn,
  previousQuarter,
  quarterBounds,
  quarterLabel,
  quarterOf as quarterAt,
  weeksIn,
} from "@/lib/fiscal-quarter";
import {
  attainment,
  attainmentVsExpected,
  expectedToDate,
  objectiveScore,
  splitTarget,
  status,
  type OkrAggregation,
  type OkrStatus,
} from "@/lib/okr/pacing";
import {
  MANUAL_METRIC,
  OKR_METRIC_LIST,
  getMetric,
  isKeyResultMetric,
  type MetricContext,
  type MetricDef,
} from "@/lib/okr/metrics";
import {
  computeCompanyPartnerTotals,
  getCompanyPartnerTotals,
  partnerWindowKey,
  type PartnerTotals,
} from "@/lib/okr/company-partner-totals";

// ================================= OKRs ARE COMPANY-WIDE ======================================
//
// There is no team or owner scope here, and that is deliberate: an objective is the COMPANY's
// quarter. A MEMBER reads the same board an admin reads (minus money, see below) because a
// personal slice of a company-wide target is a different and misleading number — "28 of my 40" is
// not what "sign 40 buildings this quarter" means. So every read and write in this file is scoped
// by `companyId` ALONE, and the only variable is the caller's capability:
//
//   view_okrs    MEMBER | COMPANY_ADMIN | SUPER_ADMIN      read the board
//   manage_okrs  COMPANY_ADMIN | SUPER_ADMIN               create/edit/delete/reorder/close
//
// PARTNER_VIEWER holds NEITHER (guards.ts says why: the board is Qonshu's internal intent about
// the buildings, and the building's own representative is on the other side of it), and ONBOARDING
// holds neither either. Both therefore get ForbiddenError from the FIRST line of every function
// here, before any id or body is looked at.
//
// EVERY WRITE ASSERTS BEFORE IT READS AN ID. The gate is the first statement, ahead of the
// `findFirst` that resolves the row — otherwise a caller who may not write still learns, from the
// difference between 403 and 404, whether a given id exists.
//
// A CROSS-COMPANY ID IS A 404, NEVER A 403. Every lookup is `findFirst({ where: { id, companyId } })`
// — scoped in the query, not fetched and then compared — so another company's row is simply not
// found. Fetch-then-compare is the shape that leaks existence (and the shape that, one refactor
// later, forgets the comparison).
//
// UNITS: `weight` and `weightsSum` are PERCENT POINTS (0..100, integers; the DB CHECK enforces the
// range). `score`, `attainment` and `expectedToDate`-relative figures are FRACTIONS — a score of
// 0.62 is 62%. `target`, `baseline`, `actual`, `monthTarget` and `weekTarget` are in the key
// result's own unit (a count, a percentage expressed as 0..100, or an amount in AZN).
// ==============================================================================================

type Db = PrismaClient;
type Tx = Prisma.TransactionClient;

const num = (d: { toNumber: () => number }) => d.toNumber();
const numOrNull = (d: { toNumber: () => number } | null) => (d === null ? null : d.toNumber());

// SUPER_ADMIN carries companyId null (it sits above every company), so it fails closed here, the
// same way tenant scope.ts fails closed for it. It is on the capability lists because a super
// admin acting INSIDE a company context is meant to pass them; it is not a licence to read every
// company's board from one call.
function requireCompany(user: SessionUser): string {
  if (!user.companyId) {
    throw new ForbiddenError(
      `no company context for ${user.role}` +
        (user.role === "SUPER_ADMIN" ? " — super-admin OKR reads must name a company explicitly" : ""),
    );
  }
  return user.companyId;
}

function assertQuarter(fq: FiscalQuarter): FiscalQuarter {
  if (!Number.isInteger(fq.fy) || fq.fy < 2000 || fq.fy > 2100) throw new RangeError("fiscalYear out of range");
  if (![1, 2, 3, 4].includes(fq.q)) throw new RangeError("quarter must be 1..4");
  return fq;
}

// ---------------------------------------------------------------------------------------------
// THE METRIC COLUMN IS A FREE STRING, AND THIS IS THE ONLY THING KEEPING IT HONEST.
//
// `OkrKeyResult.metric` is TEXT rather than an enum so that adding a metric needs no migration
// (schema.prisma says so). The cost of that choice is that nothing in the database rejects
// `"metric": "sum_of_everything"` — a row with an unknown key would resolve to no_data forever,
// silently, and would look like a broken metric rather than a bad write. So every write path
// validates against the catalogue via `isKeyResultMetric`, whose allowlist is "a catalogue key, or
// the MANUAL sentinel", and nothing else is stored.
//
// CASE IS NORMALISED ON THE WAY IN. The sentinel is canonically `"MANUAL"`, but clients send
// `"manual"` — so the comparison that decides "is this the manual sentinel" is case-insensitive
// while the value STORED is always the canonical uppercase one. Doing it the other way round
// (accepting both into the column) would mean `metric === MANUAL_METRIC` is false for half the
// rows, and those rows would try to resolve through a catalogue that has no `"manual"` entry.
// Catalogue keys themselves are NOT case-folded: they are exact ids and a near-miss must fail.
// ---------------------------------------------------------------------------------------------
function canonicalMetric(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.toUpperCase() === MANUAL_METRIC) return MANUAL_METRIC;
  if (!isKeyResultMetric(trimmed)) throw new RangeError(`unknown metric: ${raw}`);
  return trimmed;
}

export const isManualMetric = (metric: string) => metric === MANUAL_METRIC;

// For an AUTO metric the unit/aggregation/money triple comes FROM THE CATALOGUE and anything the
// client sent is DISCARDED, not merged. The triple is what the resolver's number MEANS — a client
// that could relabel `collected_amount` as COUNT/non-money would move a money figure onto a board
// a MEMBER is allowed to read, which is the money filter below bypassed through the front door.
// For MANUAL the client does choose, and `money` is FORCED true for a MONEY unit because the unit
// is the stronger of the two statements.
function shapeOf(
  metric: string,
  client: { unit?: OkrUnit; aggregation?: OkrAggregation; money?: boolean },
): { unit: OkrUnit; aggregation: OkrAggregation; money: boolean } {
  const def = getMetric(metric);
  if (def) return { unit: def.unit, aggregation: def.aggregation, money: def.money };
  const unit = client.unit ?? "COUNT";
  return {
    unit,
    aggregation: client.aggregation ?? "SUM",
    money: unit === "MONEY" ? true : (client.money ?? false),
  };
}

// Rounding precision for the month/week split. Whole events for a count; two decimals for a
// percentage or an amount, where rounding to the unit would land "30% penetration" on a different
// number in each month of the quarter.
const precisionFor = (unit: OkrUnit) => (unit === "COUNT" ? 0 : 2);

// =============================== METRIC RESOLUTION, ONCE PER BOARD ============================
//
// Every key result on one board shares one company and one quarter, so two key results on the same
// AUTO metric are the same query run twice. `metricResolver` memoises per metric KEY, and the
// partner fan-out — by far the expensive one, one HTTP call per partner-linked building — is
// memoised PER DISTINCT WINDOW and passed BY REFERENCE into every metric context, which is the
// contract metrics.ts asks for.
//
// WHY PER WINDOW AND NOT ONCE PER BOARD. A board's partner metrics are not all measured over the
// same period: the LEVEL ones ("how many app users") are read over the quarter, while
// PAYMENT_TURNOVER is a MONTHLY_RATE whose target is per-month and whose actual must therefore be
// the CURRENT MONTH's turnover. One shared quarter-window fan-out served both, so a ₼200,000-a-
// month target was scored against up to three months of turnover: ~260% attainment on 20 February,
// permanently on_track, and `closeQuarter` then froze a quarter total into a field that means a
// monthly rate. The window a metric asks for is now the metric's own decision (metrics.ts) and the
// memo key is the window itself, so two windows can never share one answer.
//
// COST, EXACTLY: no partner metric on the board -> 0 fan-outs (nothing calls the function, and
// `autoStatus.skippedAccounts` is 0 because nothing was skipped). One kind present, however many
// key results -> 1. Both kinds -> 2, one per window.
// =============================================================================================

/**
 * How the board obtains partner totals for a WINDOW. Not a thunk: the window is an argument,
 * because it is what the returned figure means (see metrics.ts).
 */
export type PartnerTotalsFetcher = (window: { start: Date; end: Date }) => Promise<PartnerTotals>;

type MetricResolver = {
  resolve(def: MetricDef): Promise<number | null>;
  /** The partner roll-up, but only if a metric actually asked for one. */
  totalsIfUsed(): Promise<PartnerTotals | null>;
};

function metricResolver(
  db: Db, companyId: string, fq: FiscalQuarter, now: Date, override?: PartnerTotalsFetcher,
): MetricResolver {
  const { start, end } = quarterBounds(fq);
  // The month the board is "in": the one containing `now`, or the last month once the quarter is
  // over — mirroring how expectedToDate in pacing.ts paces a MONTHLY_RATE target. Clamped into the
  // quarter, so a board for a PAST quarter asks for that quarter's last month and not for today's,
  // which would be a month outside the quarter being scored.
  const months = monthsIn(fq);
  const t = Math.min(Math.max(now.getTime(), start.getTime()), end.getTime());
  const month = months.find((m) => t < m.end.getTime()) ?? months[months.length - 1];

  // `override` exists for tests and scripts: getCompanyPartnerTotals wraps unstable_cache, which
  // throws Next's "incrementalCache missing" invariant outside a request or render.
  const fetchTotals: PartnerTotalsFetcher =
    override ?? ((window) => getCompanyPartnerTotals(db, companyId, window));

  // Keyed by `partnerWindowKey` — the SAME function the upstream cache key is built from, so "same
  // memo entry" and "same upstream request" are one statement rather than two that can drift.
  const byWindow = new Map<string, Promise<PartnerTotals>>();
  const partnerTotals: PartnerTotalsFetcher = (window) => {
    const key = partnerWindowKey(window);
    let hit = byWindow.get(key);
    if (!hit) {
      hit = fetchTotals(window);
      byWindow.set(key, hit);
    }
    return hit;
  };

  const ctx: MetricContext = {
    db,
    companyId,
    quarter: fq,
    windowStart: start,
    windowEnd: end,
    monthStart: month.start,
    monthEnd: month.end,
    partnerTotals,
  };

  const cache = new Map<string, Promise<number | null>>();
  return {
    resolve(def) {
      const hit = cache.get(def.key);
      if (hit) return hit;
      // A metric that throws must not take the whole board down: one unreachable partner backend
      // would otherwise turn every objective on the page into a 500. It becomes no_data instead,
      // which is what `autoStatus.skippedAccounts` is there to explain.
      const p = Promise.resolve()
        .then(() => def.resolve(ctx))
        .then((v) => (typeof v === "number" && Number.isFinite(v) ? v : null))
        .catch(() => null);
      cache.set(def.key, p);
      return p;
    },
    // Swallowed on purpose: if a fan-out failed outright the metrics built on it are already
    // no_data, and the board must still render.
    //
    // With more than one window in play the board still reports ONE `skippedAccounts`, and it is
    // the WORST of them: the figure's job is "some partner-backed number on this page is a floor",
    // and the same buildings are skipped for every window (the skip reasons — no credentials, a
    // pending link, a duplicate partner name, an upstream failure — are properties of the account,
    // not of the dates). Taking the max cannot under-report; averaging or summing could.
    totalsIfUsed: async () => {
      if (byWindow.size === 0) return null;
      const settled = await Promise.all(
        [...byWindow.values()].map((p) => p.catch(() => null)),
      );
      const got = settled.filter((t): t is PartnerTotals => t !== null);
      if (got.length === 0) return null;
      return got.reduce((worst, t) => (t.skippedAccounts > worst.skippedAccounts ? t : worst));
    },
  };
}

// ============================= A CLOSED QUARTER IS READ-ONLY ==================================
//
// Closedness is DERIVED (no `closed` column — closing IS the act of writing the frozen figures),
// and until now it was enforced NOWHERE on the server: the Admin client hid the buttons behind
// `editable = canManage && !closed` and that was the whole guard. Every write below accepted a
// closed quarter, and because `closed` means "≥1 key result and all of them frozen", ADDING one
// key result to a closed FY2025 Q1 flipped the quarter back to open — at which point the old
// behaviour re-resolved every frozen figure live, rewriting last year's score against today's
// upstream values, for a window the partner API cannot answer historically. The confirm dialog had
// meanwhile told the admin "this cannot be undone".
//
// TWO INDEPENDENT FIXES, BOTH APPLIED, because either alone leaves a hole:
//
//   1. `frozenActual` NOW WINS WHENEVER IT IS PRESENT, regardless of derived closedness
//      (resolveActual). This is the safety net: whatever else goes wrong, a figure captured at
//      closing time can never be rewritten by a later live read. It costs nothing — a frozen value
//      only exists because somebody closed the quarter, and closeQuarter never writes one twice.
//
//   2. EVERY WRITE ASSERTS THE QUARTER IS OPEN, and a closed one is a 409 (QuarterClosedError ->
//      okrErrorResponse), which is the status the client's `failure()` already had a branch for
//      and the API never returned.
//
// THE CHOICE ON CREATING A KEY RESULT IN A CLOSED QUARTER: **REFUSED**, with 409, like every other
// write. Allowing it is precisely the move that reopens a closed quarter, and even with (1)
// protecting the existing rows the NEW row would be resolved live against a quarter that has
// already ended — the partner API answers "how many users NOW", not "on 30 November", so the
// figure it produced would be about today while sitting on last year's board. A quarter that is
// closed is finished; a key result that belongs in it should have been in it before it was closed.
// There is deliberately NO way to reopen one by a side effect. If the owner ever wants one, it must
// be an explicit, audited `reopenQuarter` that CLEARS the frozen values on purpose, not a
// consequence of adding a row.
//
// ORDER WITHIN EACH WRITE: capability -> existence (404) -> closedness (409). The id is resolved
// through a companyId-scoped `findFirst` first, so another company's row is still NOT FOUND and
// never learns, from a 409, that it exists.
// ==============================================================================================

/** A well-formed write against a quarter that has been closed. Mapped to 409 in the OKR routes. */
export class QuarterClosedError extends Error {
  constructor(fq: FiscalQuarter) {
    super(
      `${quarterLabel(fq)} is closed: its figures are frozen. Reopening a quarter would re-resolve ` +
        `them against today's upstream values, which the partner API cannot answer for a past window.`,
    );
    this.name = "QuarterClosedError";
  }
}

const quarterOf = (o: { fiscalYear: number; quarter: number }): FiscalQuarter =>
  ({ fy: o.fiscalYear, q: o.quarter as 1 | 2 | 3 | 4 });

/**
 * THE ONE DEFINITION OF CLOSEDNESS: at least one key result, and every one of them frozen. Used by
 * both the board (which already holds the rows) and the write guard (which fetches them), so the
 * guard and the header a client reads can never disagree about whether a quarter is closed.
 */
function derivedClosed(rows: { frozenActual: unknown }[]): boolean {
  return rows.length > 0 && rows.every((r) => r.frozenActual !== null);
}

/** Throws QuarterClosedError (-> 409) if every key result in the quarter carries a frozen value. */
async function assertQuarterOpen(db: Db | Tx, companyId: string, fq: FiscalQuarter): Promise<void> {
  const rows = await db.okrKeyResult.findMany({
    where: { companyId, objective: { fiscalYear: fq.fy, quarter: fq.q } },
    select: { frozenActual: true },
  });
  if (derivedClosed(rows)) throw new QuarterClosedError(fq);
}

// ======================================== CRUD ================================================

export async function listObjectives(db: Db, user: SessionUser, fq: FiscalQuarter) {
  assertCan(user, "view_okrs");
  const companyId = requireCompany(user);
  assertQuarter(fq);
  return db.okrObjective.findMany({
    where: { companyId, fiscalYear: fq.fy, quarter: fq.q },
    orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
    include: { keyResults: { orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }] } },
  });
}

export type CreateObjectiveInput = { fiscalYear: number; quarter: 1 | 2 | 3 | 4; name: string; sortOrder?: number };

export async function createObjective(db: Db, user: SessionUser, input: CreateObjectiveInput): Promise<OkrObjective> {
  assertCan(user, "manage_okrs");
  const companyId = requireCompany(user);
  assertQuarter({ fy: input.fiscalYear, q: input.quarter });
  // An objective with no key results does not itself reopen the quarter (closedness is derived
  // over KEY RESULTS), but it is still a write into a finished quarter and the only thing it is
  // good for is hanging a key result off, which is refused.
  await assertQuarterOpen(db, companyId, { fy: input.fiscalYear, q: input.quarter });
  // Appended to the end of the quarter unless placed explicitly, so a new objective does not land
  // on top of an existing one's sortOrder and make the pair's order depend on createdAt.
  const sortOrder = input.sortOrder ?? (await db.okrObjective.count({
    where: { companyId, fiscalYear: input.fiscalYear, quarter: input.quarter },
  }));
  return db.okrObjective.create({
    data: {
      companyId,
      fiscalYear: input.fiscalYear,
      quarter: input.quarter,
      name: input.name.trim(),
      sortOrder,
      createdById: user.id,
    },
  });
}

// `companyId` is in the WHERE, so another company's objective is NOT FOUND rather than forbidden.
async function findObjective(db: Db | Tx, companyId: string, id: string): Promise<OkrObjective> {
  const row = await db.okrObjective.findFirst({ where: { id, companyId } });
  if (!row) throw new NotFoundError("objective not found");
  return row;
}

// ---------------------------------------------------------------------------------------------
// REORDER: `position` IS A DESTINATION INDEX, NOT A sortOrder.
//
// The up/down buttons know "this row should now be third", not what number that implies. So the
// whole sibling list is renumbered 0..n-1 with the moved row spliced in at `position`, which keeps
// sortOrder dense and unique and makes a move idempotent.
//
// IN A TRANSACTION, and that is not decoration: a renumber is a read of every sibling followed by
// n writes derived from it. Two admins clicking "up" at the same moment would otherwise both read
// the same pre-move list and interleave their writes into DUPLICATE sortOrders, after which the
// order of the duplicated pair falls back to createdAt and the next click moves an unpredictable
// row. The reads and the writes therefore happen inside one interactive transaction.
// ---------------------------------------------------------------------------------------------
function spliced(ids: string[], moving: string, position: number): string[] {
  const rest = ids.filter((id) => id !== moving);
  const at = Math.min(Math.max(Math.trunc(position), 0), rest.length);
  rest.splice(at, 0, moving);
  return rest;
}

export async function updateObjective(
  db: Db, user: SessionUser, id: string, patch: { name?: string; sortOrder?: number; position?: number },
): Promise<OkrObjective> {
  assertCan(user, "manage_okrs");
  const companyId = requireCompany(user);

  return db.$transaction(async (tx) => {
    const row = await findObjective(tx, companyId, id);
    await assertQuarterOpen(tx, companyId, quarterOf(row));
    const data: Prisma.OkrObjectiveUpdateInput = {};
    if (patch.name !== undefined) data.name = patch.name.trim();
    if (patch.sortOrder !== undefined) data.sortOrder = patch.sortOrder;
    if (Object.keys(data).length > 0) await tx.okrObjective.update({ where: { id }, data });

    if (patch.position !== undefined) {
      const siblings = await tx.okrObjective.findMany({
        where: { companyId, fiscalYear: row.fiscalYear, quarter: row.quarter },
        orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
        select: { id: true },
      });
      const order = spliced(siblings.map((s) => s.id), id, patch.position);
      for (const [i, sid] of order.entries()) {
        await tx.okrObjective.update({ where: { id: sid }, data: { sortOrder: i } });
      }
    }
    // Re-read so the caller always gets the row as it now stands, reorder included.
    return findObjective(tx, companyId, id);
  });
}

/** Deletes the objective AND its key results (OkrKeyResult.objectiveId cascades in the schema). */
export async function deleteObjective(db: Db, user: SessionUser, id: string): Promise<void> {
  assertCan(user, "manage_okrs");
  const companyId = requireCompany(user);
  const row = await findObjective(db, companyId, id);
  // Deleting a closed objective would destroy the frozen figures it carries, which is the one
  // thing closing exists to prevent.
  await assertQuarterOpen(db, companyId, quarterOf(row));
  await db.okrObjective.delete({ where: { id } });
}

export type CreateKeyResultInput = {
  objectiveId: string;
  name: string;
  metric: string;
  target: number;
  weight?: number;
  baseline?: number | null;
  featured?: boolean;
  sortOrder?: number;
  // MANUAL only; DISCARDED for an AUTO metric (see shapeOf).
  unit?: OkrUnit;
  aggregation?: OkrAggregation;
  money?: boolean;
};

export async function createKeyResult(
  db: Db, user: SessionUser, input: CreateKeyResultInput, opts: { partnerTotals?: PartnerTotalsFetcher } = {},
): Promise<OkrKeyResult> {
  assertCan(user, "manage_okrs");
  const companyId = requireCompany(user);
  const metric = canonicalMetric(input.metric);
  const objective = await findObjective(db, companyId, input.objectiveId);
  // REFUSED on a closed quarter — see the section header for why this is a refusal and not an
  // allowance.
  await assertQuarterOpen(db, companyId, quarterOf(objective));
  const shape = shapeOf(metric, input);

  // BASELINE AUTO-FILL, FOR LEVEL METRICS ONLY. A LEVEL target is a stock to REACH ("be at 30%
  // penetration by quarter end") and pacing.ts interpolates from the baseline — so a LEVEL key
  // result with no baseline is quietly measured from zero (pacing's `baselineAssumedZero`), which
  // makes a quarter that moved 28% -> 30% look like one that moved 0% -> 30% and therefore reads
  // as "on track" from the first day to the last. Seeding it with the metric's CURRENT live value
  // is the honest start. Left EDITABLE: the owner may know the quarter really starts elsewhere.
  // SUM and MONTHLY_RATE get nothing: pacing ignores their baseline entirely.
  let baseline = input.baseline ?? null;
  const def = getMetric(metric);
  if (baseline === null && shape.aggregation === "LEVEL" && def) {
    const fq: FiscalQuarter = { fy: objective.fiscalYear, q: objective.quarter as 1 | 2 | 3 | 4 };
    baseline = await metricResolver(db, companyId, fq, new Date(), opts.partnerTotals).resolve(def);
  }

  const sortOrder = input.sortOrder ?? (await db.okrKeyResult.count({ where: { objectiveId: objective.id } }));
  return db.okrKeyResult.create({
    data: {
      companyId,
      objectiveId: objective.id,
      name: input.name.trim(),
      metric,
      unit: shape.unit,
      aggregation: shape.aggregation,
      money: shape.money,
      target: input.target,
      baseline,
      featured: input.featured ?? false,
      weight: input.weight ?? 0,
      sortOrder,
    },
  });
}

async function findKeyResult(db: Db | Tx, companyId: string, id: string): Promise<OkrKeyResult> {
  const row = await db.okrKeyResult.findFirst({ where: { id, companyId } });
  if (!row) throw new NotFoundError("key result not found");
  return row;
}

export type UpdateKeyResultPatch = {
  name?: string;
  metric?: string;
  target?: number;
  baseline?: number | null;
  weight?: number;
  featured?: boolean;
  sortOrder?: number;
  position?: number;
  unit?: OkrUnit;
  aggregation?: OkrAggregation;
  money?: boolean;
  /**
   * UNDEFINED MEANS "LEAVE IT ALONE"; NULL MEANS "CLEAR IT". They are different operations and the
   * patch type must not collapse them — a `?: number` field makes clearing unexpressible, and a
   * `?? row.manualActual` fallback makes it unreachable. `manualActualAt` is cleared with it, so a
   * cleared row carries no timestamp claiming somebody entered a figure.
   */
  manualActual?: number | null;
};

export async function updateKeyResult(
  db: Db, user: SessionUser, id: string, patch: UpdateKeyResultPatch,
): Promise<OkrKeyResult> {
  assertCan(user, "manage_okrs");
  const companyId = requireCompany(user);

  return db.$transaction(async (tx) => {
    const row = await findKeyResult(tx, companyId, id);
    await assertQuarterOpen(tx, companyId, quarterOf(await findObjective(tx, companyId, row.objectiveId)));

    // The shape is RE-DERIVED whenever the metric moves, so a key result switched from MANUAL onto
    // an AUTO metric cannot keep the unit/aggregation/money the client chose while it was manual
    // (and a key result switched the other way does not inherit the catalogue's).
    const metric = patch.metric !== undefined ? canonicalMetric(patch.metric) : row.metric;
    const metricChanged = metric !== row.metric;
    const shape = shapeOf(metric, {
      unit: patch.unit ?? (metricChanged ? undefined : row.unit),
      aggregation: patch.aggregation ?? (metricChanged ? undefined : (row.aggregation as OkrAggregation)),
      money: patch.money ?? (metricChanged ? undefined : row.money),
    });

    const data: Prisma.OkrKeyResultUpdateInput = {
      metric,
      unit: shape.unit,
      aggregation: shape.aggregation,
      money: shape.money,
    };
    if (patch.name !== undefined) data.name = patch.name.trim();
    if (patch.target !== undefined) data.target = patch.target;
    if (patch.baseline !== undefined) data.baseline = patch.baseline;
    if (patch.weight !== undefined) data.weight = patch.weight;
    if (patch.featured !== undefined) data.featured = patch.featured;
    if (patch.sortOrder !== undefined) data.sortOrder = patch.sortOrder;
    // `in patch`, not `!== undefined`: null is a real instruction here (clear), and the two must
    // stay distinguishable right up to the write.
    if ("manualActual" in patch && patch.manualActual !== undefined) {
      data.manualActual = patch.manualActual;
      data.manualActualAt = patch.manualActual === null ? null : new Date();
    }
    await tx.okrKeyResult.update({ where: { id }, data });

    if (patch.position !== undefined) {
      const siblings = await tx.okrKeyResult.findMany({
        where: { companyId, objectiveId: row.objectiveId },
        orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
        select: { id: true },
      });
      const order = spliced(siblings.map((s) => s.id), id, patch.position);
      for (const [i, sid] of order.entries()) {
        await tx.okrKeyResult.update({ where: { id: sid }, data: { sortOrder: i } });
      }
    }
    return findKeyResult(tx, companyId, id);
  });
}

export async function deleteKeyResult(db: Db, user: SessionUser, id: string): Promise<void> {
  assertCan(user, "manage_okrs");
  const companyId = requireCompany(user);
  const row = await findKeyResult(db, companyId, id);
  await assertQuarterOpen(db, companyId, quarterOf(await findObjective(db, companyId, row.objectiveId)));
  await db.okrKeyResult.delete({ where: { id } });
}

/**
 * Record a hand-entered actual; `null` clears it back to no-data.
 *
 * Allowed on an AUTO key result too, and deliberately: resolution order is frozen -> manual ->
 * resolver, so a manual value OVERRIDES the live metric. That is the escape hatch for the quarter
 * where the upstream figure is known to be wrong, and `manualActualAt` records that a human did it.
 */
export async function setManualActual(
  db: Db, user: SessionUser, id: string, value: number | null,
): Promise<OkrKeyResult> {
  assertCan(user, "manage_okrs");
  const companyId = requireCompany(user);
  const row = await findKeyResult(db, companyId, id);
  // A closed quarter cannot take a hand-entered figure either: the frozen value is what the
  // quarter scored, and a manual actual written now would be a silent edit of history (and, with
  // the frozen-wins rule, one that never even takes effect on the board).
  await assertQuarterOpen(db, companyId, quarterOf(await findObjective(db, companyId, row.objectiveId)));
  return db.okrKeyResult.update({
    where: { id },
    data: { manualActual: value, manualActualAt: value === null ? null : new Date() },
  });
}

/**
 * Freeze every key result of a quarter.
 *
 * WHY THIS EXISTS: the partner API cannot be queried backwards in time — it answers "how many app
 * users does this building have NOW", not "how many did it have on 30 November". A quarter still
 * resolved live therefore keeps MOVING after it ends, and last quarter's score silently rewrites
 * itself. Closing writes each resolved actual into `frozenActual`, and a closed quarter reads from
 * there instead (see resolveActual).
 *
 * IDEMPOTENT, AND IT DOES NOT OVERWRITE. A key result that already carries a frozen value is left
 * exactly as it is and counted in `alreadyFrozen` — closing twice must not replace a figure
 * captured at the right moment with one captured weeks later. The count is RETURNED rather than
 * swallowed, so the caller can say "3 of 11 were already closed" instead of implying it just froze
 * all 11. A key result that resolves to no data is counted in `noData` and left unfrozen, so the
 * quarter is not sealed around a null that a later fix could have filled.
 */
export async function closeQuarter(
  db: Db, user: SessionUser, fq: FiscalQuarter, opts: { partnerTotals?: PartnerTotalsFetcher } = {},
): Promise<{ frozen: number; alreadyFrozen: number; noData: number }> {
  assertCan(user, "manage_okrs");
  const companyId = requireCompany(user);
  assertQuarter(fq);

  const objectives = await db.okrObjective.findMany({
    where: { companyId, fiscalYear: fq.fy, quarter: fq.q },
    include: { keyResults: true },
  });
  const rows = objectives.flatMap((o) => o.keyResults);
  const resolver = metricResolver(db, companyId, fq, new Date(), opts.partnerTotals);

  let frozen = 0;
  let alreadyFrozen = 0;
  let noData = 0;
  for (const kr of rows) {
    if (kr.frozenActual !== null) { alreadyFrozen++; continue; }
    // The LIVE value: the `frozenActual !== null` rows were skipped by the branch above, so
    // resolveActual's frozen-wins rule cannot fire here.
    const { actual } = await resolveActual(resolver, kr);
    if (actual === null) { noData++; continue; }
    await db.okrKeyResult.update({ where: { id: kr.id }, data: { frozenActual: actual } });
    frozen++;
  }
  return { frozen, alreadyFrozen, noData };
}

/**
 * Freeze the AUTOMATIC figures of the quarter that has just ended, for every company. Run nightly by
 * /api/cron/close-quarter, so last quarter's numbers stay what they were when it ended.
 *
 * Hand-entered rows are left alone: they cannot drift, and the owner may still be typing the final
 * figure. Never overwrites a frozen value. No session: the cron secret is the caller's gate, and
 * only counts are returned.
 *
 * ONLY IN THE WEEK AFTER THE QUARTER ENDS. The partner API answers "now", so a figure taken weeks
 * later is not the quarter's and must not be made permanent without somebody choosing to close it.
 */
const FREEZE_WITHIN_MS = 7 * DAY_MS;
export async function freezeEndedQuarter(
  db: Db, now: Date, opts: { partnerTotals?: (companyId: string) => PartnerTotalsFetcher } = {},
): Promise<{ frozen: number; noData: number }> {
  const fq = previousQuarter(quarterAt(now));
  if (now.getTime() - quarterBounds(fq).end.getTime() > FREEZE_WITHIN_MS) return { frozen: 0, noData: 0 };
  const rows = await db.okrKeyResult.findMany({
    where: {
      frozenActual: null, manualActual: null, metric: { not: MANUAL_METRIC },
      objective: { fiscalYear: fq.fy, quarter: fq.q },
    },
  });
  let frozen = 0;
  let noData = 0;
  for (const companyId of new Set(rows.map((r) => r.companyId))) {
    // A frozen figure is permanent, so a building that did not answer gets one more try.
    const fetcher: PartnerTotalsFetcher = opts.partnerTotals?.(companyId) ?? (async (window) => {
      const first = await computeCompanyPartnerTotals(db, companyId, window);
      if (first.skippedAccounts === 0) return first;
      const second = await computeCompanyPartnerTotals(db, companyId, window);
      return second.skippedAccounts < first.skippedAccounts ? second : first;
    });
    const resolver = metricResolver(db, companyId, fq, now, fetcher);
    for (const kr of rows.filter((r) => r.companyId === companyId)) {
      const { actual } = await resolveActual(resolver, kr);
      if (actual === null) { noData++; continue; }
      const { count } = await db.okrKeyResult.updateMany({
        where: { id: kr.id, frozenActual: null, manualActual: null }, data: { frozenActual: actual },
      });
      frozen += count;
    }
  }
  return { frozen, noData };
}

// ===================================== THE BOARD ==============================================

export type OkrSource = "auto" | "manual" | "frozen";

export type OkrBoardKeyResult = {
  id: string;
  name: string;
  metric: string;
  isAuto: boolean;
  unit: OkrUnit;
  aggregation: OkrAggregation;
  /** PERCENT POINTS, 0..100. */
  weight: number;
  target: number;
  baseline: number | null;
  /** The CURRENT month's / week's slice of the target (splitTarget: LEVEL is never divided). */
  monthTarget: number;
  weekTarget: number;
  expectedToDate: number | null;
  actual: number | null;
  /** A FRACTION: 0.62 is 62%. Uncapped — a 1.3 is a real overshoot. */
  attainment: number | null;
  status: OkrStatus;
  money: boolean;
  source: OkrSource;
  /** Chosen for the dashboard's quarterly deliverables. */
  featured: boolean;
};

// ---------------------------------------------------------------------------------------------
// MONEY FILTERING, AND WHY IT IS TWO SEPARATE RULES.
//
// A caller holding `view_okrs` but NOT `view_money_analytics` (today: MEMBER, the sales manager)
// reads a board with:
//
//   1. NO MONEY ROWS. A key result with money = true is OMITTED FROM THE ARRAY ENTIRELY. Not
//      zeroed, not nulled, not present-with-a-redacted-value: a `0` renders as a real "₼0" and a
//      reader acts on it, and a row present with a null actual still discloses the TARGET, which
//      is itself the figure being withheld ("collect ₼180,000 this quarter"). The `money` flag is
//      stripped from the rows that survive too (OkrBoardKeyResultNoMoney derives from the full row
//      with Omit<>), so the money keys are named ONCE and a new one cannot be added to the full
//      shape and forgotten in the money-free mirror. Same pattern as company-analytics.ts and
//      reports.ts.
//
//   2. A PARTIAL OBJECTIVE SCORE. The score is recomputed over ONLY the key results this caller
//      can see. It is NOT the admin's full-weight score, and THIS IS THE SUBTLE PART: the score is
//      a weighted mean over weights that are themselves visible, so handing a MEMBER the
//      full-weight score next to the visible rows hands them one equation with one unknown —
//
//          Σ(w_hidden · a_hidden) = score · Σw_all − Σ(w_visible · a_visible)
//
//      — in which every term on the right is on their screen (`weightsSum` included). With a
//      single hidden money row, which is the normal case, that solves exactly for its attainment,
//      and multiplying by its target recovers the amount. The filter would then be withholding the
//      money figure while shipping the arithmetic to reconstruct it. So the aggregate is rebuilt
//      from the visible rows only, and the board-level score is built from those.
//
// `weightsSum` / `weightsWarning` are computed over ALL key results for EVERY caller, which is the
// one deliberate exception. They are a statement about how the quarter is CONFIGURED, not about
// performance: recomputing them over the visible subset would show a MEMBER "weights total 60%,
// warning" on a board an admin configured correctly at 100%. Weights alone disclose no attainment
// — in the equation above they are coefficients, not a solution.
// ---------------------------------------------------------------------------------------------
export type OkrKeyResultMoney = Pick<OkrBoardKeyResult, "money">;
const MONEY_KR_KEYS = ["money"] as const satisfies readonly (keyof OkrKeyResultMoney)[];
export type OkrBoardKeyResultNoMoney = Omit<OkrBoardKeyResult, keyof OkrKeyResultMoney>;

/** Per-ROW narrowing, for a consumer holding one row rather than the whole board. */
export function keyResultHasMoney(kr: OkrBoardKeyResult | OkrBoardKeyResultNoMoney): kr is OkrBoardKeyResult {
  return "money" in kr;
}

type ObjectiveBase = {
  id: string;
  name: string;
  /** A FRACTION, 0..1. Weighted mean of key-result attainment, each clamped to [0, 1]. */
  score: number | null;
  /** PERCENT POINTS over ALL key results, hidden ones included — see the note above. */
  weightsSum: number;
  weightsWarning: boolean;
};
export type OkrBoardObjective = ObjectiveBase & { keyResults: OkrBoardKeyResult[] };
export type OkrBoardObjectiveNoMoney = ObjectiveBase & { keyResults: OkrBoardKeyResultNoMoney[] };

type BoardBase = {
  quarter: {
    fy: number;
    q: 1 | 2 | 3 | 4;
    label: string;
    start: Date;
    end: Date;
    daysTotal: number;
    daysElapsed: number;
    closed: boolean;
  };
  canManage: boolean;
  score: number | null;
  autoStatus: { skippedAccounts: number };
};

// `moneyVisible` is the DISCRIMINANT, not a redaction flag: the money DATA is absent by Omit<> on
// the rows, and this literal is only what lets a consumer narrow a board whose objective list is
// empty (there would otherwise be no row to probe with `keyResultHasMoney`).
export type OkrBoardFull = BoardBase & { moneyVisible: true; objectives: OkrBoardObjective[] };
export type OkrBoardNoMoney = BoardBase & { moneyVisible: false; objectives: OkrBoardObjectiveNoMoney[] };
export type OkrBoard = OkrBoardFull | OkrBoardNoMoney;

export function boardHasMoney(b: OkrBoard): b is OkrBoardFull {
  return b.moneyVisible;
}

type KrRow = Pick<OkrKeyResult, "metric" | "manualActual" | "frozenActual">;

/**
 * ACTUAL RESOLUTION ORDER: frozen -> manual -> the live metric resolver.
 *
 * `frozen` WINS WHENEVER IT IS PRESENT, and the quarter's derived closedness is NOT consulted. It
 * used to be (`closed && kr.frozenActual !== null`), on the reasoning that a quarter reopened by
 * adding a key result should "keep moving" — but a frozen value exists for exactly one reason: an
 * admin closed the quarter and that figure is what it scored. Honouring it only while the quarter
 * still counts as closed meant that adding ONE new key result to a closed quarter discarded EVERY
 * frozen figure on it and re-resolved them against today's upstream values, for a window the
 * partner API cannot answer historically. With this rule a reopened quarter can only ever affect
 * the genuinely new row, and no historical figure can be rewritten by a read.
 *
 * `manual` beats the resolver so a hand-entered correction is honoured, but NOT a frozen value: a
 * manual actual entered before closing is what got frozen, and one entered after is refused by the
 * write guard. A MANUAL key result with nothing entered is null / no_data, which is correct:
 * nobody has said yet.
 */
async function resolveActual(
  resolver: MetricResolver, kr: KrRow,
): Promise<{ actual: number | null; source: OkrSource }> {
  if (kr.frozenActual !== null) return { actual: num(kr.frozenActual), source: "frozen" };
  if (kr.manualActual !== null) return { actual: num(kr.manualActual), source: "manual" };
  if (isManualMetric(kr.metric)) return { actual: null, source: "manual" };
  const def = getMetric(kr.metric);
  // An unknown key in the column despite the write-time validation (a metric retired from the
  // catalogue after the row was written): no_data, never a crash.
  if (!def) return { actual: null, source: "auto" };
  return { actual: await resolver.resolve(def), source: "auto" };
}

export async function getOkrBoard(
  db: Db,
  user: SessionUser,
  fq: FiscalQuarter,
  opts: { now?: Date; partnerTotals?: PartnerTotalsFetcher } = {},
): Promise<OkrBoard> {
  assertCan(user, "view_okrs");
  const companyId = requireCompany(user);
  assertQuarter(fq);
  const now = opts.now ?? new Date();

  const objectives = await db.okrObjective.findMany({
    where: { companyId, fiscalYear: fq.fy, quarter: fq.q },
    orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
    include: { keyResults: { orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }] } },
  });

  const all = objectives.flatMap((o) => o.keyResults);
  // A QUARTER IS CLOSED WHEN EVERY KEY RESULT IN IT CARRIES A FROZEN VALUE. There is no `closed`
  // column — closing IS the act of writing the frozen figures — so closedness is derived, by the
  // same `derivedClosed` the write guard uses so the header and the guard cannot disagree.
  //
  // `closed` is now ONLY a header flag (what the UI shows, and what the guard refuses writes on).
  // It no longer decides whether a frozen value is honoured: resolveActual honours one whenever it
  // is present, so a quarter that goes back to "open" because a key result was added cannot
  // re-resolve the figures that were already frozen.
  const closed = derivedClosed(all);

  const bounds = quarterBounds(fq);
  const daysTotal = daysIn(fq);
  const daysElapsed = Math.min(
    Math.max(Math.floor((now.getTime() - bounds.start.getTime()) / DAY_MS), 0),
    daysTotal,
  );
  const resolver = metricResolver(db, companyId, fq, now, opts.partnerTotals);
  const withMoney = can(user, "view_money_analytics");

  // Which month and week the board is in, so each row carries THIS period's slice of its target.
  // Past the quarter's end both findIndex calls return -1 and the LAST period is used.
  const t = Math.min(Math.max(now.getTime(), bounds.start.getTime()), bounds.end.getTime());
  const monthIndex = monthsIn(fq).findIndex((m) => t < m.end.getTime());
  const weekIndex = weeksIn(fq).findIndex((w) => t < w.end.getTime());

  const built: { objective: (typeof objectives)[number]; rows: OkrBoardKeyResult[] }[] = [];
  for (const o of objectives) {
    const rows: OkrBoardKeyResult[] = [];
    for (const kr of o.keyResults) {
      const aggregation = kr.aggregation as OkrAggregation;
      const target = num(kr.target);
      const baseline = numOrNull(kr.baseline);
      const { actual, source } = await resolveActual(resolver, kr);
      const spec = { aggregation, target, baseline };
      const split = splitTarget(spec, fq, { precision: precisionFor(kr.unit) });
      const expected = expectedToDate(spec, fq, now).value;
      rows.push({
        id: kr.id,
        name: kr.name,
        metric: kr.metric,
        isAuto: !isManualMetric(kr.metric),
        unit: kr.unit,
        aggregation,
        weight: kr.weight,
        target,
        baseline,
        monthTarget: split.months[monthIndex >= 0 ? monthIndex : split.months.length - 1].target,
        weekTarget: split.weeks[weekIndex >= 0 ? weekIndex : split.weeks.length - 1].target,
        expectedToDate: expected,
        actual,
        attainment: attainment(actual, target, baseline, aggregation),
        status: status(attainmentVsExpected(actual, expected, baseline, aggregation)),
        money: kr.money,
        source,
        featured: kr.featured,
      });
    }
    built.push({ objective: o, rows });
  }

  const base: BoardBase = {
    quarter: {
      fy: fq.fy, q: fq.q, label: quarterLabel(fq),
      start: bounds.start, end: bounds.end, daysTotal, daysElapsed, closed,
    },
    canManage: can(user, "manage_okrs"),
    score: null, // replaced below, once the visible objectives are known
    // Non-zero means every partner-backed figure on this board is a FLOOR. Zero for a board that
    // used no partner metric, because nothing was skipped.
    autoStatus: { skippedAccounts: (await resolver.totalsIfUsed())?.skippedAccounts ?? 0 },
  };

  // Weights summed over ALL rows for both shapes — see the money note above.
  const weights = (b: (typeof built)[number]) => {
    const sum = b.objective.keyResults.reduce((a, kr) => a + kr.weight, 0);
    return { weightsSum: sum, weightsWarning: sum !== 0 && sum !== 100 };
  };
  // Nobody set any weight (rows added from the dashboard have none): every key result counts the
  // same. Decided over ALL rows, so a hidden money row's weight still counts as "weights were set".
  const scoreOf = (b: (typeof built)[number], rows: { weight: number; attainment: number | null }[]) =>
    objectiveScore(weights(b).weightsSum === 0 ? rows.map((r) => ({ weight: 1, attainment: r.attainment })) : rows);
  // The board score weights every objective EQUALLY: objectives carry no weight of their own in
  // v1. A null objective (nothing measurable yet) is excluded rather than counted as zero, which
  // is objectiveScore's own rule applied one level up.
  const boardScore = (scores: (number | null)[]) =>
    objectiveScore(scores.map((s) => ({ weight: 1, attainment: s })));

  if (withMoney) {
    const objs: OkrBoardObjective[] = built.map((b) => ({
      id: b.objective.id,
      name: b.objective.name,
      score: scoreOf(b, b.rows),
      ...weights(b),
      keyResults: b.rows,
    }));
    return { ...base, moneyVisible: true, score: boardScore(objs.map((o) => o.score)), objectives: objs };
  }

  const objs: OkrBoardObjectiveNoMoney[] = built.map((b) => {
    const visible = b.rows.filter((r) => !r.money);
    return {
      id: b.objective.id,
      name: b.objective.name,
      // Recomputed over the VISIBLE rows only — NOT the full-weight score, which is back-solvable.
      score: scoreOf(b, visible),
      ...weights(b),
      keyResults: visible.map(stripMoney),
    };
  });
  return { ...base, moneyVisible: false, score: boardScore(objs.map((o) => o.score)), objectives: objs };
}

// Deletes the money keys BY NAME, from the one list the types are derived from, so a key added to
// OkrKeyResultMoney without being added here fails to compile.
function stripMoney(kr: OkrBoardKeyResult): OkrBoardKeyResultNoMoney {
  const copy: Record<string, unknown> = { ...kr };
  for (const k of MONEY_KR_KEYS) delete copy[k];
  return copy as OkrBoardKeyResultNoMoney;
}

// ================================= THE METRIC CATALOGUE =======================================

export type MetricOption = {
  key: string;
  label: string;
  unit: OkrUnit;
  aggregation: OkrAggregation;
  money: boolean;
};

/**
 * The pickable metrics, for the create/edit form. MONEY ENTRIES ARE OMITTED for a caller lacking
 * `view_money_analytics`: a label and a unit are not an amount, but offering "Amount collected" to
 * somebody who cannot read the resulting row invites them to create a key result that vanishes
 * from their own board, and the catalogue is in any case a map of which money figures exist.
 *
 * MANUAL is NOT in this list — it is a sentinel, not a metric, and the form offers it separately.
 */
export function listMetrics(user: SessionUser): MetricOption[] {
  assertCan(user, "view_okrs");
  const withMoney = can(user, "view_money_analytics");
  return OKR_METRIC_LIST.filter((m) => withMoney || !m.money).map((m) => ({
    key: m.key, label: m.label, unit: m.unit, aggregation: m.aggregation, money: m.money,
  }));
}
