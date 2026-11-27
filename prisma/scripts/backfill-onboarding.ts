import "dotenv/config";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient, type Prisma } from "@prisma/client";
import { ONBOARDING_TEMPLATE } from "../../src/lib/tenant/onboarding-template";
import {
  planOnboardingTemplateSync,
  syncOnboardingTemplate,
  type OnboardingSyncPlan,
} from "../../src/lib/tenant/onboarding-seed";
import { describeTarget } from "./reset-data";

// RECONCILE EVERY ACTIVE ACCOUNT'S ONBOARDING CHECKLIST WITH THE CURRENT TEMPLATE.
//
//   npm run backfill-onboarding              # DRY RUN (default): prints the plan, writes nothing
//   npm run backfill-onboarding -- --apply   # performs it, ONE TRANSACTION PER ACCOUNT
//
// WHY A SCRIPT AND NOT A MIGRATION. A migration would have to restate ONBOARDING_TEMPLATE in SQL,
// where it would immediately start drifting from the code constant that the app actually reads --
// and it would run unattended on deploy, with no dry run, against production. This is a one-off
// data change over a double-digit number of buildings: it wants an operator looking at the plan.
//
// WHY A DRY RUN IS THE DEFAULT: see reset-data.ts. The difference is that this script's apply path
// is non-destructive by construction (it inserts unchecked steps, retitles, renumbers, and only
// ever deletes a retired row nobody has touched), so `--apply` alone is the gate -- there is no
// RESET_I_UNDERSTAND here because there is no outcome worth that much friction.
//
// WHAT IT DOES PER ACCOUNT is entirely syncOnboardingTemplate's business; this file only chooses
// the accounts, prints, and commits. The dry run prints the plan from the SAME pure planner the
// apply path uses (planOnboardingTemplateSync), so the preview cannot drift from the action.

const DRY_RUN_NOTE = "DRY RUN -- nothing was written";

type AccountForSync = {
  id: string;
  name: string;
  status: string;
  onboardingSeededAt: Date | null;
  team: { name: string };
};

export type SkipReason = "not ACTIVE" | "account vanished mid-run";

export type AccountOutcome = {
  account: AccountForSync;
  /** null when the account was skipped before planning. */
  plan: OnboardingSyncPlan | null;
  changed: boolean;
  skipped: SkipReason | null;
  stampedSeededAt: boolean;
  /** Set when this account's transaction threw. The run CONTINUES; see the catch in runBackfill. */
  error: string | null;
};

// Generous, and deliberately so. Prisma's defaults are maxWait 2s / timeout 5s, and a worst-case
// account issues FOR UPDATE + findMany + a delete + a createMany + one round-trip per update patch
// — roughly fifteen statements. Run from an operator's laptop against Neon at ~100ms RTT that is
// close enough to 5s that a transient latency spike would abort an account with P2028 for no good
// reason. This is a one-off over a double-digit number of buildings, so there is nothing to gain
// from a tight limit and a stalled half-finished run to lose.
const TX_OPTIONS = { timeout: 20_000, maxWait: 10_000 } as const;

function fmtPlan(plan: OnboardingSyncPlan, before: number): string[] {
  const lines: string[] = [];
  lines.push(
    `    steps now: ${before}  ->  after: ${plan.totalAfter} (template is ${ONBOARDING_TEMPLATE.length} steps)`,
  );
  lines.push(
    plan.insert.length
      ? `    + add ${plan.insert.length} missing key(s), all unchecked: ${plan.insert
          .map((i) => i.templateKey)
          .join(", ")}`
      : "    + add: nothing (every template key already present)",
  );
  for (const d of plan.delete) {
    lines.push(`    - DELETE retired ${d.key} (untouched: not done, no assignee, note or due date)`);
  }
  for (const d of plan.demoted) {
    lines.push(
      `    ~ KEEP retired ${d.key} as a CUSTOM step (templateKey -> null); its done/assignee/note/due date are preserved`,
    );
  }
  if (!plan.delete.length && !plan.demoted.length) {
    lines.push("    retired rows: none on this account");
  }
  const renumbered = plan.update.filter((u) => u.position !== undefined && !u.clearTemplateKey);
  const retitled = plan.update.filter((u) => u.title !== undefined);
  lines.push(
    `    ~ retitle ${retitled.length} row(s), renumber ${renumbered.length} row(s) (template 1..${ONBOARDING_TEMPLATE.length}, custom steps ${ONBOARDING_TEMPLATE.length + 1}+)`,
  );
  if (plan.unknownKeys.length) {
    lines.push(
      `    ! UNKNOWN templateKey(s) left untouched, sorted into the custom tail: ${plan.unknownKeys.join(", ")}`,
    );
  }
  return lines;
}

function createPrismaClient(url: string): PrismaClient {
  return new PrismaClient({
    adapter: new PrismaPg({ connectionString: url }),
  } as Prisma.PrismaClientOptions);
}

// Count + rows for the dry-run preview. Read OUTSIDE a transaction on purpose: a dry run must not
// hold locks on 17 production accounts while an operator reads the output.
async function previewAccount(prisma: PrismaClient, id: string): Promise<OnboardingSyncPlan> {
  const steps = await prisma.onboardingStep.findMany({
    where: { accountId: id },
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
  return planOnboardingTemplateSync(steps);
}

export async function runBackfill(
  prisma: PrismaClient,
  opts: { apply: boolean; log: (s: string) => void },
): Promise<AccountOutcome[]> {
  // EVERY account is listed, not just the ACTIVE ones, so the summary can state how many buildings
  // were deliberately left alone and why. The gate is `status` alone: never trialEndsAt, which is
  // not cleared when a DEMO converts and would therefore mis-classify live accounts.
  const accounts = (await prisma.account.findMany({
    select: { id: true, name: true, status: true, onboardingSeededAt: true, team: { select: { name: true } } },
    orderBy: [{ status: "asc" }, { name: "asc" }],
  })) as AccountForSync[];

  const outcomes: AccountOutcome[] = [];
  for (const account of accounts) {
    const label = `${account.name} [${account.status}] (team ${account.team.name})`;

    if (account.status !== "ACTIVE") {
      outcomes.push({ account, plan: null, changed: false, skipped: "not ACTIVE", stampedSeededAt: false, error: null });
      opts.log(`  SKIP  ${label} -- not ACTIVE`);
      continue;
    }

    if (!opts.apply) {
      const plan = await previewAccount(prisma, account.id);
      const before = plan.totalAfter - plan.insert.length + plan.delete.length;
      const changed =
        plan.insert.length > 0 ||
        plan.update.length > 0 ||
        plan.delete.length > 0 ||
        account.onboardingSeededAt === null;
      opts.log(`  ${changed ? "PLAN " : "OK   "} ${label}`);
      for (const line of fmtPlan(plan, before)) opts.log(line);
      if (account.onboardingSeededAt === null) {
        opts.log("    ~ onboardingSeededAt is null and would be stamped with now()");
      }
      outcomes.push({
        account,
        plan,
        changed,
        skipped: null,
        stampedSeededAt: account.onboardingSeededAt === null,
        error: null,
      });
      continue;
    }

    // ONE TRANSACTION PER ACCOUNT, not one for all of them: a failure on building 9 must not roll
    // back buildings 1-8, and a single transaction would hold row locks on every ACTIVE account
    // for the duration.
    //
    // AND ONE FAILURE MUST NOT END THE RUN. Letting the throw escape would skip summarise()
    // entirely, so an operator whose building 9 timed out would be told only the error message —
    // with 1-8 committed, 9-17 untouched and no report of which was which. Re-running is safe
    // (syncOnboardingTemplate is idempotent), but only if you know where it stopped.
    let result: Awaited<ReturnType<typeof syncOnboardingTemplate>>;
    try {
      result = await prisma.$transaction((tx) => syncOnboardingTemplate(tx, account), TX_OPTIONS);
    } catch (e: unknown) {
      const message = e instanceof Error ? e.message : String(e);
      outcomes.push({
        account,
        plan: null,
        changed: false,
        skipped: null,
        stampedSeededAt: false,
        error: message,
      });
      opts.log(`  FAIL  ${label} -- ${message.split("\n")[0]}`);
      continue;
    }

    if (result.status === "SKIPPED") {
      const skipped: SkipReason =
        result.reason === "NOT_FOUND" ? "account vanished mid-run" : "not ACTIVE";
      outcomes.push({ account, plan: null, changed: false, skipped, stampedSeededAt: false, error: null });
      opts.log(`  SKIP  ${label} -- ${skipped}${result.actualStatus ? ` (${result.actualStatus})` : ""}`);
      continue;
    }

    const before = result.plan.totalAfter - result.plan.insert.length + result.plan.delete.length;
    opts.log(`  ${result.changed ? "DONE " : "OK   "} ${label}`);
    for (const line of fmtPlan(result.plan, before)) opts.log(line);
    if (result.stampedSeededAt) opts.log("    ~ onboardingSeededAt was null; stamped with now()");
    outcomes.push({
      account,
      plan: result.plan,
      changed: result.changed,
      skipped: null,
      stampedSeededAt: result.stampedSeededAt,
      error: null,
    });
  }
  return outcomes;
}

function summarise(outcomes: AccountOutcome[], log: (s: string) => void): void {
  const failed = outcomes.filter((o) => o.error !== null);
  const skipped = outcomes.filter((o) => o.skipped !== null);
  const considered = outcomes.filter((o) => o.skipped === null && o.error === null);
  const changed = considered.filter((o) => o.changed);
  const byReason = new Map<string, number>();
  for (const o of skipped) {
    const key = `${o.skipped} (${o.account.status})`;
    byReason.set(key, (byReason.get(key) ?? 0) + 1);
  }

  log("");
  log("summary");
  log(`  accounts examined:        ${outcomes.length}`);
  log(`  ACTIVE, in scope:         ${considered.length}`);
  log(`  would change / changed:   ${changed.length}`);
  log(`  already correct:          ${considered.length - changed.length}`);
  log(`  skipped:                  ${skipped.length}`);
  log(`  FAILED:                   ${failed.length}`);
  for (const o of failed) log(`    ! ${o.account.name}: ${o.error}`);
  for (const [reason, n] of [...byReason].sort()) log(`    - ${reason}: ${n}`);

  const inserted = considered.reduce((s, o) => s + (o.plan?.insert.length ?? 0), 0);
  const deleted = considered.reduce((s, o) => s + (o.plan?.delete.length ?? 0), 0);
  const demoted = considered.reduce((s, o) => s + (o.plan?.demoted.length ?? 0), 0);
  log(`  steps inserted (unchecked): ${inserted}`);
  log(`  retired rows deleted:       ${deleted}`);
  log(`  retired rows kept as custom:${demoted}`);
  const unknown = considered.flatMap((o) => o.plan?.unknownKeys ?? []);
  if (unknown.length) {
    log(`  UNKNOWN template keys seen: ${[...new Set(unknown)].join(", ")} -- left untouched`);
  }
}

const USAGE = `Usage:
  npm run backfill-onboarding              dry run (default): print the plan, write nothing
  npm run backfill-onboarding -- --apply   reconcile, one transaction per account

Reconciles every ACTIVE account's onboarding checklist with ONBOARDING_TEMPLATE
(src/lib/tenant/onboarding-template.ts). DEMO, AT_RISK and CHURNED accounts are skipped.
Nothing already ticked is ever un-ticked, and nothing is ever pre-ticked.`;

async function main(argv: string[]): Promise<void> {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL environment variable is not set");

  const unknown = argv.filter((a) => !["--apply", "--help", "-h"].includes(a));
  if (unknown.length) throw new Error(`unknown argument: ${unknown[0]}\n${USAGE}`);
  if (argv.includes("--help") || argv.includes("-h")) {
    console.log(USAGE);
    return;
  }
  const apply = argv.includes("--apply");

  // FIRST, before any read: which database is about to be touched. Same helper reset-data.ts uses,
  // so the two scripts cannot disagree about how a connection is reported, and the password is
  // never read out of the URL at all.
  console.log(`target: ${describeTarget(url)}`);
  console.log(`mode:   ${apply ? "APPLY (--apply)" : "dry run (default)"}`);
  console.log(`template: ${ONBOARDING_TEMPLATE.length} steps`);
  console.log("");

  const prisma = createPrismaClient(url);
  try {
    const outcomes = await runBackfill(prisma, { apply, log: (s) => console.log(s) });
    summarise(outcomes, (s) => console.log(s));
    if (outcomes.some((o) => o.error !== null)) process.exitCode = 1;
    console.log("");
    console.log(apply ? "applied." : `${DRY_RUN_NOTE}. Re-run with --apply to perform it.`);
  } finally {
    await prisma.$disconnect();
  }
}

// Only run when executed directly, never on import (mirrors reset-data.ts).
if (process.argv[1] && /backfill-onboarding\.ts$/.test(process.argv[1])) {
  main(process.argv.slice(2)).catch((e: unknown) => {
    console.error(e instanceof Error ? e.message : e);
    process.exitCode = 1;
  });
}
