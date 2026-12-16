import { Prisma } from "@prisma/client";
import type { PrismaClient, Account, Lead } from "@prisma/client";
import type { SessionUser } from "@/lib/auth/guards";
import { assertCan, can, NotFoundError } from "@/lib/auth/guards";
import { leadScopeWhere } from "./scope";
import { createAccount, getWritableAccount, isPartnerKeyConflict, InvalidTrialError } from "./accounts";
import { carryAssigneesToAccount } from "./lead-assignments";
import { seedOnboardingChecklist } from "./onboarding-seed";
import type { WonDetails } from "./leads";

// Lead -> Account conversion, extracted out of accounts.ts.
//
// WHY ITS OWN MODULE: leads.ts (moveLeadStage, auto-convert on Won) needs this function, and this
// function needs createAccount from accounts.ts. Defining it in accounts.ts made accounts.ts and
// leads.ts import each other — a real cycle that only happened to work because both sides were
// hoisted `function` declarations. One import graph now: leads.ts -> lead-conversion.ts ->
// accounts.ts, with the lead WHERE-builder pulled from scope.ts (which imports neither).

// Scoped lead lookup. Same rule as getLead() in leads.ts, re-derived from the shared
// leadScopeWhere rather than imported, so this module never points back at leads.ts.
function getLeadInScope(db: PrismaClient, user: SessionUser, id: string): Promise<Lead | null> {
  return db.lead.findFirst({ where: { AND: [{ id }, leadScopeWhere(user)] } });
}

// Unscoped by company on purpose: Account.sourceLeadId is @unique platform-wide, so there is at
// most one row to find and the LEAD is what was already scope-checked. Filtering by
// user.companyId here would answer null for a SUPER_ADMIN (whose companyId is null) and
// cheerfully convert the same lead a second time.
function findAccountForLead(db: PrismaClient, leadId: string): Promise<Account | null> {
  return db.account.findUnique({ where: { sourceLeadId: leadId } });
}

// lead.companyId, not user.companyId: the stage belongs to the lead's company, and a SUPER_ADMIN
// has no company of its own to filter by.
function leadStage(db: PrismaClient, lead: Lead) {
  return db.stage.findFirst({ where: { id: lead.stageId, companyId: lead.companyId } });
}

// The account fields a lead hands over, shared by the WON conversion and the TRIAL start so the
// two can never disagree about what a building inherits from its lead.
function accountDataFromLead(lead: Lead) {
  return {
    name: lead.companyName ?? lead.title,
    // The MANAGER is the person who sold it, not whoever clicked the button.
    accountManagerId: lead.ownerId,
    // `contactName` is nullable on a Lead (optional until a stage that requires it), while
    // NewAccountData treats "absent" as undefined. Mapping null straight through would make the
    // account's contact the string "null" or trip the type; collapse it to undefined instead.
    primaryContactName: lead.contactName ?? undefined,
    primaryContactEmail: lead.email ?? undefined,
    primaryContactPhone: lead.phone ?? undefined,
    // Tells createAccount's claim guard that THIS lead's hold on the building is not a clash:
    // the lead and the account it becomes legitimately share one buildingKey (separate tables,
    // separate unique indexes).
    sourceLeadId: lead.id,
    // The apartment count sales entered at Meeting Done; the Partner Buildings list falls back to it.
    manualApartmentCount: lead.apartmentCount ?? undefined,
  };
}

// START A 2-3 MONTH TRIAL from a lead that is still IN THE PIPELINE.
//
// WHY AN ACCOUNT AT ALL, for a building with no signed contract: it is already using the mobile
// app, so the sales team needs its live statistics — and statistics hang off an Account, through
// the partner link. The answer is an account in `DEMO`, which shows up in Accounts with its full
// statistics while being excluded from every "won customer" figure (the dashboard counts
// `status === "ACTIVE"`). The LEAD stays exactly where it is, not-yet-Won: starting a trial is not
// winning a deal.
//
// REFUSED ON A WON OR LOST LEAD. A won lead's building is a customer, not a prospect on trial
// (convertLeadToAccount is its path); a lost one is not getting a trial at all. Both are
// InvalidTrialError -> 400, because both are a mistake the caller can see and correct.
//
// IDEMPOTENT: a lead that already has an account — a trial started twice, a double-click, or a
// lead that was converted outright — gets that account back, UNCHANGED. No second account, no
// status or date overwrite: re-posting a trial must never re-open the window on a signed customer.
//
// IT CREATES THROUGH createAccount, deliberately, and must keep doing so. That is what preserves
// the BUILDING CLAIM — `buildingKey`, `@@unique([companyId, buildingKey])`, the `pg_advisory_xact_lock`
// and the `exceptLeadId` exemption for this lead's own hold on the key — plus the pending
// partner-link rules (name-derived, never confirmed here, two-person approval) and the
// `edit_accounts` gate. A hand-rolled insert here would let a trial grab a building another team
// already sold, which is the exact thing the claim exists to stop.
export async function startTrialFromLead(
  db: PrismaClient, user: SessionUser, leadId: string,
  trial: { trialStartsAt?: Date; trialEndsAt: Date },
): Promise<{ account: Account; created: boolean }> {
  const lead = await getLeadInScope(db, user, leadId);
  if (!lead) throw new NotFoundError("lead not in scope");
  const existing = await findAccountForLead(db, leadId);
  if (existing) return { account: existing, created: false };
  const stage = await leadStage(db, lead);
  if (stage?.type === "WON" || stage?.type === "LOST") {
    throw new InvalidTrialError("a won or lost lead cannot be put on trial");
  }
  try {
    const account = await createAccount(
      db, user,
      // createAccount validates the window (end date required, end >= start) and normalizes both
      // to the calendar days the `@db.Date` columns hold, so a bad trial is a 400 and never the
      // raw Postgres error from Account_demo_trial_dates_check.
      { ...accountDataFromLead(lead), status: "DEMO", ...trial },
      { teamId: lead.teamId },
    );
    return { account, created: true };
  } catch (e) {
    // Same lost-race resolution as convertLeadToAccount: `sourceLeadId` is @unique, so a
    // concurrent caller's account is THE account. See that function for why the partner-key
    // conflict and BuildingClaimedError are excluded.
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002" && !isPartnerKeyConflict(e)) {
      const raced = await findAccountForLead(db, leadId);
      if (raced) return { account: raced, created: false };
    }
    throw e;
  }
}

// THE CONTRACT SIGNATURE on a building that was already on trial: DEMO -> ACTIVE, which seeds the
// onboarding checklist.
//
// It hangs off convertLeadToAccount because BOTH ways of saying "we won this" land there — the
// manual "Convert to Account" button (src/app/api/accounts/from-lead/route.ts) and the automatic
// convert-on-WON inside moveLeadStage (src/lib/tenant/leads.ts calls convertLeadToAccount after
// its stage transaction commits). Verified in both call sites: there is no second path that
// creates or activates an account from a lead.
//
// ONE TRANSACTION, CONDITIONAL CLAIM. `updateMany({ where: { id, status: "DEMO" } })` is what makes
// a double promotion a no-op: the second caller matches 0 rows, skips the seed, and returns the
// row the first one produced. Seeding shares that transaction, so "ACTIVE" and "has a checklist"
// commit together — and seedOnboardingChecklist's own claim is a second guard underneath this one.
//
// NOT GATED ON THE LEAD BEING IN WON, on purpose: the owner's rule is that activating a trial does
// NOT move its lead to Won — sales does that separately, and both orders must work. A LOST lead is
// the one exception: losing the deal during a trial leaves the account in DEMO for somebody to set
// CHURNED by hand, so a convert clicked on a lost lead changes nothing.
//
// Anything that is not DEMO is returned untouched, which keeps convertLeadToAccount's long-standing
// idempotency contract intact for ACTIVE, AT_RISK and CHURNED accounts.
async function promoteDemoAccount(
  db: PrismaClient, user: SessionUser, lead: Lead, existing: Account,
): Promise<Account> {
  if (existing.status !== "DEMO") return existing;
  const stage = await leadStage(db, lead);
  if (stage?.type === "LOST") return existing;
  // The status write is an account WRITE. The lead was scope-checked, but that authorizes reading
  // the lead, not activating the building — the same gate updateAccount applies, applied here
  // because this path does not go through it.
  assertCan(user, "edit_accounts");
  return db.$transaction(async (tx) => {
    const claim = await tx.account.updateMany({
      where: { id: existing.id, status: "DEMO" }, data: { status: "ACTIVE" },
    });
    if (claim.count > 0) await seedOnboardingChecklist(tx, existing);
    // Re-read inside the transaction: the caller gets the row as it now stands (status, and the
    // `onboardingSeededAt` stamp the seeder wrote), not the stale DEMO copy we started from.
    return tx.account.findUniqueOrThrow({ where: { id: existing.id } });
  });
}

// THE single conversion path — the manual "Convert to Account" button and the automatic
// convert-on-WON in moveLeadStage both land here, so a lead can never produce two accounts.
//
// Idempotent by design: a lead already converted returns its EXISTING account with
// created=false (no throw, no duplicate), whatever stage it sits in now. That covers
// double-clicks, retries, and moving out of Won and back in. `Account.sourceLeadId` is
// @unique, so a true race loses at the DB and is resolved by re-reading the winner's row.
//
// THE WON DIALOG'S ANSWER, APPLIED TO A BUILDING THAT ALREADY EXISTS (a trial being signed).
//
// The owner asked for this question at Won time and it stays. What it may NOT be is a second,
// weaker door onto `Account.collectionMode` — the column that decides whether Qonshu owes a
// building money at all. Three defects lived in the one unconditional `db.account.update` this
// replaces:
//
//  1. GATE TOO WEAK. It asserted `edit_accounts`, which INCLUDES MEMBER (guards.ts:110). The
//     dedicated route refuses exactly this write to anyone but SUPER_ADMIN and says why — see
//     src/app/api/accounts/[id]/collection-mode/route.ts and settlements.ts setCollectionMode.
//  2. NO ACCOUNT SCOPE CHECK. The only authorization was on the LEAD (getLeadInScope); the account
//     came from findAccountForLead, which is unscoped BY DESIGN (sourceLeadId is globally unique).
//     So a member who owned the lead but neither managed nor was assigned to the building wrote it
//     anyway — the only account write in the codebase that skipped the membership test.
//  3. SILENT OVERWRITE. Moving a lead out of Won and back in with "Not sure" reset an
//     onboarding-confirmed `true`/`false` to null and an established SELF back to QONSHU.
//
// THE RULE NOW, and the whole rule:
//
//   * The account is resolved through getWritableAccount, so `edit_accounts` AND accountScopeWhere
//     both apply. Out of scope is NotFoundError, the same answer a missing id gets, so the pair is
//     not an existence oracle.
//   * `takesOnlinePayments` is written ONLY while it is still NULL (the schema default, "not asked
//     yet"). A confirmed true/false is never reset.
//   * `collectionMode` is written freely while it is still QONSHU (the schema default — and what
//     every account was before the column existed). CHANGING a NON-DEFAULT value — moving a
//     building off SELF — requires `write_settlements`, i.e. SUPER_ADMIN, the same capability
//     setCollectionMode demands.
//
// So a member may still answer the question the FIRST time a building is Won, and cannot flip an
// established building or reach one outside their scope. An answer that changes nothing (the same
// value already stored) is a no-op and needs no capability.
//
// WHY AN UNAUTHORIZED collectionMode CHANGE IS SKIPPED AND NOT THROWN, while an out-of-scope
// account IS a throw. moveLeadStage calls this AFTER its stage transaction commits and swallows
// any error as `reason: "error"` (leads.ts:798-808) — so throwing here would abandon the
// DEMO -> ACTIVE promotion and the onboarding-checklist seed as collateral damage, every time a
// member closed a Won deal on a building that happens to collect its own money. Dropping one field
// the actor was never entitled to set keeps the lever intact AND the conversion working; a
// building outside the actor's scope is a different matter, because then NOTHING here is theirs to
// touch. HANDOFF: the Won dialog should tell a non-super-admin that "who collects" is fixed on an
// already-answered building, rather than accepting a value that is then dropped.
async function applyWonDetailsToExisting(
  db: PrismaClient, user: SessionUser, existing: Account, wonDetails: WonDetails,
): Promise<Account> {
  // assertCan("edit_accounts") happens inside getWritableAccount, BEFORE the lookup, exactly as
  // updateAccount and createPartnerLogin do it.
  const writable = await getWritableAccount(db, user, existing.id);
  if (!writable) throw new NotFoundError("account not in scope");

  const data: { takesOnlinePayments?: boolean | null; collectionMode?: WonDetails["collectionMode"] } = {};
  // FIRST ANSWER ONLY. `=== null` and not a falsy test: `false` ("no card payments") is a real,
  // confirmed answer and must survive a re-move through Won.
  if (writable.takesOnlinePayments === null && wonDetails.takesOnlinePayments !== null) {
    data.takesOnlinePayments = wonDetails.takesOnlinePayments;
  }
  if (
    wonDetails.collectionMode !== writable.collectionMode &&
    // Only reached when the value would actually CHANGE. At the QONSHU default this is the
    // onboarding answer the owner asked for; off it, it is the settlement lever, and changing the
    // lever costs write_settlements (SUPER_ADMIN). `can`, not `assertCan` — see the header.
    (writable.collectionMode === "QONSHU" || can(user, "write_settlements"))
  ) {
    data.collectionMode = wonDetails.collectionMode;
  }
  // Nothing left at its default and nothing to change: skip the round trip and the `updatedAt`
  // bump, and return the row we already read.
  if (Object.keys(data).length === 0) return writable;
  return db.account.update({ where: { id: writable.id }, data });
}

// `wonDetails` (from the Won move dialog): whether the building takes online payments (null = "not
// sure", distinct from false) and who collects. Written in full at CREATION; onto an EXISTING
// account (a building that was on trial) only under the first-answer rule in
// applyWonDetailsToExisting above, BEFORE promoteDemoAccount runs.
export async function convertLeadToAccount(
  db: PrismaClient, user: SessionUser, leadId: string, wonDetails?: WonDetails,
): Promise<{ account: Account; created: boolean }> {
  const lead = await getLeadInScope(db, user, leadId);
  if (!lead) throw new NotFoundError("lead not in scope");
  const existing = await findAccountForLead(db, leadId);
  // A lead whose building is already an account converts no second time. The account may however
  // be a TRIAL that this conversion is the signature on — see promoteDemoAccount.
  if (existing) {
    // THE TRIAL IS BEING SIGNED: whoever joined the lead since it started gets the building too.
    // FIRST, because applyWonDetailsToExisting resolves the account through the caller's own scope,
    // and the caller may be exactly such a person. DEMO only: on a building that is already a
    // customer, access is administered on the building, and re-running a conversion must not hand
    // back an assignment somebody has since removed.
    if (existing.status === "DEMO" && (await leadStage(db, lead))?.type !== "LOST") {
      await carryAssigneesToAccount(db, existing, lead.id, user.id);
    }
    const current = wonDetails ? await applyWonDetailsToExisting(db, user, existing, wonDetails) : existing;
    return { account: await promoteDemoAccount(db, user, lead, current), created: false };
  }
  // lead.companyId, not user.companyId: the stage belongs to the lead's company, and a SUPER_ADMIN
  // converting a lead has no company of its own to filter by.
  const stage = await leadStage(db, lead);
  if (!stage || stage.type !== "WON") throw new Error("lead is not in a Won stage");
  try {
    const account = await createAccount(db, user, { ...accountDataFromLead(lead), ...wonDetails }, {
      // THE TEAM COMES FROM THE LEAD, never from the actor. A SUPER_ADMIN has no team at all, so
      // deriving it from the session would be null; and a team admin may legitimately convert a
      // member's lead, which must not re-home the building under the admin. The building belongs
      // to the team that won it — including when its owner has since changed teams.
      teamId: lead.teamId,
    });
    return { account, created: true };
  } catch (e) {
    // Lost the race on the unique sourceLeadId — the concurrent caller's account is the one.
    // A P2002 on externalPartnerKey never reaches here: createAccount absorbs that one by
    // re-inserting unlinked, so this branch only ever sees the sourceLeadId clash it is written
    // for (guarded explicitly so a future third unique column can't be silently misread as one).
    //
    // BuildingClaimedError is deliberately NOT caught: another team already holds this building,
    // which is a refusal and not a race, and the caller must be able to report it as
    // `building_claimed` rather than silently produce no account.
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002" && !isPartnerKeyConflict(e)) {
      const raced = await findAccountForLead(db, leadId);
      if (raced) return { account: raced, created: false };
    }
    throw e;
  }
}
