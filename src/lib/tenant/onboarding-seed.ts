import type { Prisma } from "@prisma/client";
import { ONBOARDING_TEMPLATE, RETIRED_TEMPLATE_KEYS } from "./onboarding-template";

// Copy the fixed post-contract checklist (./onboarding-template.ts) onto an account, EXACTLY ONCE
// in its lifetime.
//
// TAKES A TransactionClient, NOT A PrismaClient, AND THAT IS THE WHOLE DESIGN. The caller MUST
// already be inside a transaction, because the claim below is only atomic with the inserts while
// they share one. Passing a bare client would type-error here, which is the point: a seeded-but-
// empty account (claim committed, inserts lost) is unrecoverable through the UI — the claim makes
// every later attempt a no-op — so the type forbids the shape that produces it.
//
// THE CONCURRENCY ARGUMENT, in full:
//
//  1. The conditional UPDATE (`status: "ACTIVE"`, `onboardingSeededAt: null`) is the CLAIM. It
//     takes a ROW LOCK on the account.
//  2. Under READ COMMITTED (Postgres' default, and this app's) a second transaction running the
//     same statement BLOCKS on that lock. When the first commits, the second re-reads the row,
//     now sees `onboardingSeededAt` non-null, and its WHERE matches 0 rows.
//  3. `count === 0` therefore means "somebody else already seeded this, or it is not ACTIVE" —
//     and the loser inserts nothing. That is why the return value is a boolean and not void: the
//     caller can tell a real seed from a no-op.
//  4. Claim and inserts are in ONE transaction, so a rollback undoes BOTH. There is no state in
//     which the account is marked seeded but has no steps.
//  5. `@@unique([accountId, templateKey])` plus `skipDuplicates` is the SECOND line of defence,
//     under the first: even if a future caller broke rule 1 (two claims in two transactions, or a
//     hand-written insert), the database still cannot hold two rows for one template key.
//
// THIS FUNCTION STILL NEVER SEEDS A PRE-EXISTING ACCOUNT, AND THAT IS NO LONGER THE WHOLE POLICY.
// The migration backfilled `onboardingSeededAt = createdAt` on every account that existed before
// this feature, so the claim's `onboardingSeededAt: null` filters them out — an old AT_RISK account
// moving back to ACTIVE does not spontaneously grow a checklist years after it signed, which is
// the regression the backfill exists to prevent and remains correct for an automatic status write.
//
// BUT the backfill has since been DELIBERATELY REVERSED for existing ACTIVE buildings, by an
// explicit operator decision: they are supposed to have checklists. That is done OUT OF BAND by
// syncOnboardingTemplate below, driven by `prisma/scripts/backfill-onboarding.ts` with a dry run
// first. So "an existing building has onboarding steps" is EXPECTED STATE, not a bug to be fixed
// by tightening this claim — if you find rows on an account older than this feature, the operator
// put them there on purpose.
export async function seedOnboardingChecklist(
  tx: Prisma.TransactionClient,
  account: { id: string; companyId: string },
): Promise<boolean> {
  const claim = await tx.account.updateMany({
    where: { id: account.id, status: "ACTIVE", onboardingSeededAt: null },
    data: { onboardingSeededAt: new Date() },
  });
  if (claim.count === 0) return false;

  await tx.onboardingStep.createMany({
    data: ONBOARDING_TEMPLATE.map((step, i) => ({
      companyId: account.companyId,
      accountId: account.id,
      templateKey: step.key,
      title: step.title,
      // 1-based and in template order: the checklist is read `orderBy: { position: "asc" }`.
      position: i + 1,
    })),
    skipDuplicates: true,
  });
  return true;
}

// ---------------------------------------------------------------------------
// RECONCILE: bring an already-seeded (or never-seeded) account onto the CURRENT template
// ---------------------------------------------------------------------------
//
// seedOnboardingChecklist above is a ONE-SHOT for a new activation. It cannot help with either of
// the two populations that exist in production once the template itself changes:
//
//   * accounts that pre-date the feature and have NO steps at all (their `onboardingSeededAt` was
//     backfilled from `createdAt`, so the claim can never match), and
//   * accounts activated AFTER the feature shipped, which carry the OLD 6-row set.
//
// syncOnboardingTemplate reconciles either state to ONE template, idempotently. The hard rules,
// all of them deliberate and none of them inferable from the schema:
//
//   1. NEVER TOUCH `done` (or completedAt / completedById / assigneeId / dueDate / note) on a row
//      that already exists. The system does not know what the team has actually finished, so an
//      inserted step is ALWAYS `done: false` and an existing step keeps whatever it has. In
//      particular the retired single "enter the data" step's `done` is NOT copied onto the five
//      new ENTER_* steps: that would assert five categories were entered when nobody knows which.
//   2. Only template titles and positions are rewritten, and only where they actually differ, so
//      a second run writes nothing at all — `@updatedAt` would otherwise make "idempotent" false.
//   3. A retired key (RETIRED_TEMPLATE_KEYS) is DELETED when untouched, and otherwise DEMOTED to a
//      custom step (`templateKey = null`) keeping its state. Deleting a step somebody ticked,
//      assigned, dated or annotated would destroy work; keeping it as a template row would make it
//      undeletable through the UI and would sit in no template order.
//   4. An UNKNOWN non-null key (neither current nor retired - i.e. this code is OLDER than the
//      data) is left exactly as it is, except for being sorted into the custom tail. Guessing a
//      fate for a key this build has never heard of is how a rollback eats rows.
export type OnboardingStepRow = {
  id: string;
  templateKey: string | null;
  title: string;
  position: number;
  done: boolean;
  assigneeId: string | null;
  dueDate: Date | null;
  note: string | null;
  createdAt: Date;
};

/** One row the plan will write. `clearTemplateKey` demotes a retired row to a custom step. */
export type OnboardingStepPatch = {
  id: string;
  key: string | null;
  title?: string;
  position?: number;
  clearTemplateKey?: true;
};

export type OnboardingSyncPlan = {
  /** Template keys with no row yet. Always inserted `done: false`. */
  insert: { templateKey: string; title: string; position: number }[];
  /** Retitles / renumbers / demotions. Only rows that genuinely change appear here. */
  update: OnboardingStepPatch[];
  /** Untouched retired rows. */
  delete: { id: string; key: string }[];
  /** Retired rows that survive as custom steps, for the operator's report. */
  demoted: { id: string; key: string }[];
  /** Non-null keys this build does not recognise. Reported, never rewritten. */
  unknownKeys: string[];
  /** Step count the account ends up with. */
  totalAfter: number;
};

const TEMPLATE_KEYS: ReadonlySet<string> = new Set(ONBOARDING_TEMPLATE.map((s) => s.key));
const RETIRED_KEYS: ReadonlySet<string> = new Set(RETIRED_TEMPLATE_KEYS);

// "Nobody has interacted with this row." `done` is the obvious one; the other three are the ways a
// row can carry work without being ticked. completedAt/completedById cannot be set while done is
// false (updateOnboardingStep clears them on un-tick), so they add nothing here.
function isUntouched(row: OnboardingStepRow): boolean {
  return !row.done && row.assigneeId === null && row.note === null && row.dueDate === null;
}

// Stable total order for the custom tail: current position first (so the operator's own ordering
// survives), then createdAt and id to break ties deterministically - without that last tiebreak a
// second run could reshuffle equal-position rows and stop being idempotent.
function byExistingOrder(a: OnboardingStepRow, b: OnboardingStepRow): number {
  return (
    a.position - b.position ||
    a.createdAt.getTime() - b.createdAt.getTime() ||
    (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  );
}

/**
 * PURE. Computes what reconciling these rows would do - no client, no writes. Exported so the
 * backfill script's DRY RUN prints exactly what the apply path will execute, rather than a second,
 * hand-maintained description of it.
 */
export function planOnboardingTemplateSync(rows: readonly OnboardingStepRow[]): OnboardingSyncPlan {
  const plan: OnboardingSyncPlan = {
    insert: [],
    update: [],
    delete: [],
    demoted: [],
    unknownKeys: [],
    totalAfter: 0,
  };

  // At most one row per key: `@@unique([accountId, templateKey])`.
  const byKey = new Map<string, OnboardingStepRow>();
  for (const r of rows) if (r.templateKey !== null) byKey.set(r.templateKey, r);

  // Template rows: positions 1..N in template order, titles refreshed.
  ONBOARDING_TEMPLATE.forEach((step, i) => {
    const position = i + 1;
    const row = byKey.get(step.key);
    if (!row) {
      plan.insert.push({ templateKey: step.key, title: step.title, position });
      return;
    }
    const patch: OnboardingStepPatch = { id: row.id, key: step.key };
    if (row.title !== step.title) patch.title = step.title;
    if (row.position !== position) patch.position = position;
    if (patch.title !== undefined || patch.position !== undefined) plan.update.push(patch);
  });

  const demoting: OnboardingStepRow[] = [];
  for (const row of rows) {
    if (row.templateKey === null || TEMPLATE_KEYS.has(row.templateKey)) continue;
    if (!RETIRED_KEYS.has(row.templateKey)) {
      plan.unknownKeys.push(row.templateKey);
      continue;
    }
    if (isUntouched(row)) {
      plan.delete.push({ id: row.id, key: row.templateKey });
    } else {
      demoting.push(row);
      plan.demoted.push({ id: row.id, key: row.templateKey });
    }
  }

  // The tail: existing custom rows, the rows being demoted into custom rows, and anything with an
  // unrecognised key - renumbered N+1.. in their existing relative order.
  const demotingIds = new Set(demoting.map((r) => r.id));
  const deletedIds = new Set(plan.delete.map((d) => d.id));
  const tail = rows
    .filter(
      (r) => !deletedIds.has(r.id) && (r.templateKey === null || !TEMPLATE_KEYS.has(r.templateKey)),
    )
    .slice()
    .sort(byExistingOrder);
  tail.forEach((row, i) => {
    const position = ONBOARDING_TEMPLATE.length + 1 + i;
    const patch: OnboardingStepPatch = { id: row.id, key: row.templateKey };
    if (demotingIds.has(row.id)) patch.clearTemplateKey = true;
    if (row.position !== position) patch.position = position;
    if (patch.clearTemplateKey || patch.position !== undefined) plan.update.push(patch);
  });

  plan.totalAfter = rows.length - plan.delete.length + plan.insert.length;
  return plan;
}

export type OnboardingSyncResult =
  | { status: "SKIPPED"; reason: "NOT_FOUND" | "NOT_ACTIVE"; actualStatus?: string }
  | { status: "SYNCED"; plan: OnboardingSyncPlan; stampedSeededAt: boolean; changed: boolean };

/**
 * Reconcile ONE account's checklist against the current template. Idempotent: a second call on an
 * unchanged account issues no writes and reports `changed: false`.
 *
 * TRANSACTION CLIENT ONLY, for the same reason as seedOnboardingChecklist: the row lock below and
 * the writes that follow are only atomic together.
 *
 * ACTIVE ONLY, STRICTLY, re-checked INSIDE the transaction after `FOR UPDATE`. DEMO, AT_RISK and
 * CHURNED accounts are skipped: a demo building has not signed, and giving it a post-contract
 * checklist invents a commitment. The gate is `status` and NOTHING ELSE - in particular never
 * `trialEndsAt`, which is not cleared when a DEMO converts and therefore lies about live accounts.
 */
export async function syncOnboardingTemplate(
  tx: Prisma.TransactionClient,
  account: { id: string },
): Promise<OnboardingSyncResult> {
  // FOR UPDATE: serialises two concurrent reconciles of the same account, and pins `status` for
  // the rest of the transaction so a concurrent status change cannot land between the check and
  // the inserts. Raw because Prisma has no row-lock API.
  const locked = await tx.$queryRaw<
    { id: string; companyId: string; status: string; onboardingSeededAt: Date | null }[]
  >`SELECT "id", "companyId", "status"::text AS "status", "onboardingSeededAt"
      FROM "Account" WHERE "id" = ${account.id} FOR UPDATE`;

  const row = locked[0];
  if (!row) return { status: "SKIPPED", reason: "NOT_FOUND" };
  if (row.status !== "ACTIVE") {
    return { status: "SKIPPED", reason: "NOT_ACTIVE", actualStatus: row.status };
  }

  const steps = await tx.onboardingStep.findMany({
    where: { accountId: row.id },
    select: {
      id: true,
      templateKey: true,
      title: true,
      position: true,
      done: true,
      assigneeId: true,
      dueDate: true,
      note: true,
      createdAt: true,
    },
    orderBy: { position: "asc" },
  });
  const plan = planOnboardingTemplateSync(steps);

  if (plan.delete.length) {
    // accountId in the filter as well as the ids: a mis-built plan can then only ever delete rows
    // belonging to the account under lock.
    await tx.onboardingStep.deleteMany({
      where: { accountId: row.id, id: { in: plan.delete.map((d) => d.id) } },
    });
  }

  if (plan.insert.length) {
    await tx.onboardingStep.createMany({
      data: plan.insert.map((ins) => ({
        companyId: row.companyId,
        accountId: row.id,
        templateKey: ins.templateKey,
        title: ins.title,
        position: ins.position,
        // Explicit, though it is also the column default: nothing is ever pre-ticked.
        done: false,
      })),
      // Second line of defence under the row lock, exactly as in seedOnboardingChecklist.
      skipDuplicates: true,
    });
  }

  for (const patch of plan.update) {
    const data: Prisma.OnboardingStepUpdateManyMutationInput = {};
    if (patch.title !== undefined) data.title = patch.title;
    if (patch.position !== undefined) data.position = patch.position;
    if (patch.clearTemplateKey) data.templateKey = null;
    // updateMany + accountId, not update({ where: { id } }), for the same containment reason as
    // the delete above.
    await tx.onboardingStep.updateMany({ where: { accountId: row.id, id: patch.id }, data });
  }

  // ONLY when null. An existing stamp is the real activation date (or the migration's backfill);
  // overwriting it with "today" would make every backfilled building look freshly signed.
  const stampedSeededAt = row.onboardingSeededAt === null;
  if (stampedSeededAt) {
    await tx.account.updateMany({
      where: { id: row.id, onboardingSeededAt: null },
      data: { onboardingSeededAt: new Date() },
    });
  }

  const changed =
    plan.insert.length > 0 || plan.update.length > 0 || plan.delete.length > 0 || stampedSeededAt;
  return { status: "SYNCED", plan, stampedSeededAt, changed };
}
