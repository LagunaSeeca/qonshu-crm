import type { PrismaClient } from "@prisma/client";
import { isAdmin, type SessionUser } from "@/lib/auth/guards";

// ONE BUILDING, ONE TEAM. A building (a residential complex) is worked as a Lead and then kept
// as an Account, and only one team in the company may hold it at a time — a LOST lead keeps its
// claim until someone reassigns it. This module is the single place that decides whether a
// claim is free and what the caller is allowed to be told when it is not.

// The normalized form of a building name: this IS the claim identity, and the value stored in
// Lead.buildingKey / Account.buildingKey behind `@@unique([companyId, buildingKey])`.
//
// IT MUST STAY BYTE-IDENTICAL to `buildingKey()` in src/test/fixtures.ts. Steps, in order: NFKC,
// strip zero-width characters, trim, collapse whitespace runs, lowercase, strip U+0307.
//
// IT IS NO LONGER IDENTICAL TO THE MIGRATION BACKFILL that produced the pre-existing keys
// (`lower(regexp_replace(btrim(normalize(name, NFKC)), '\s+', ' ', 'g'))`): that SQL does neither
// the zero-width strip (added here in 5067784) nor the U+0307 strip. So for a name containing a
// zero-width character or an "İ", a key written before those strips existed does not equal the key
// this function computes today, and the two spellings are claimable separately until the row is
// re-saved. New writes all go through this function, so the divergence is confined to legacy rows;
// closing it needs a fresh backfill migration, not an edit to an applied one.
//
// WHY THE U+0307 STRIP: `"İ".toLowerCase()` in JS yields "i" + U+0307 COMBINING DOT ABOVE,
// whereas Postgres `lower()` yields a bare "i". Without the strip, every Azerbaijani name
// ("İSMAYIL bey", "İŞIQ") would have the app computing a key the database's own backfill could
// never produce — two spellings of one building, each claimable separately.
//
// WHY THE STRIP COMES LAST (after trim/collapse, not before): that is the order fixtures.ts uses,
// and the keys written by the app so far were produced that way. The orders differ only for the
// pathological input of a bare combining dot surrounded by spaces, and for that input the stored
// key is the one this order produces. Matching the data wins.
//
// This supersedes normalizePartnerName() in src/lib/platform/partner-allowlist.ts, which only
// trimmed and lowercased — so it matched neither the backfill (no whitespace collapse) nor the
// Azerbaijani spellings (no dot strip).
export function normalizeBuildingName(name: string): string {
  return name
    .normalize("NFKC")
    .replace(/[​-‍⁠﻿]/g, "")
    .trim()
    .replace(/\s+/g, " ")
    .toLowerCase()
    .replace(/̇/g, "");
}

export type ClaimRecordKind = "lead" | "account";

// 409, not 500 and not a bare P2002: a taken building is an ordinary, expected outcome of two
// salespeople walking into the same complex, and the person who hits it needs to know who holds
// it. `message` is built per-caller (see claimMessage) and is the ONLY field errorResponse puts
// on the wire — holderName/recordId stay server-side for logging and for callers that want to
// render their own copy.
export class BuildingClaimedError extends Error {
  readonly holderName: string;
  readonly holderTeamName: string;
  readonly isSelf: boolean;
  readonly recordKind: ClaimRecordKind;
  readonly recordId: string;

  constructor(args: {
    message: string;
    holderName: string;
    holderTeamName: string;
    isSelf: boolean;
    recordKind: ClaimRecordKind;
    recordId: string;
  }) {
    super(args.message);
    this.name = "BuildingClaimedError";
    this.holderName = args.holderName;
    this.holderTeamName = args.holderTeamName;
    this.isSelf = args.isSelf;
    this.recordKind = args.recordKind;
    this.recordId = args.recordId;
  }
}

// Who holds the claim, flattened from whichever of the three sources matched.
//
// EXPORTED because a caller can now need the holder rather than just a throw: the planner's
// find-or-link path (work-plan.ts) has to decide whether the holder is a record IT may attach to,
// and only then fall back to the 409. `assertBuildingUnclaimed` is still the right call for every
// writer that just wants the building to be free.
export type Holder = {
  recordKind: ClaimRecordKind;
  recordId: string;
  holderName: string;
  holderTeamName: string;
  holderUserId: string;
  holderTeamId: string;
};

// A transaction client (or anything shaped like one). Deliberately NOT PrismaClient: see the
// runtime check in assertBuildingUnclaimed.
type ClaimTx = Pick<PrismaClient, "lead" | "account" | "$queryRaw">;

export type ClaimArgs = {
  companyId: string;
  // The already-normalized key, from normalizeBuildingName.
  key: string;
  // The caller. Required because the MESSAGE depends on who is asking: a MEMBER may be told
  // only the holder's name and team, never anything from inside the record.
  user: SessionUser;
  // Optional raw name, purely for the message, so it quotes what the person typed rather than
  // the lowercased key. Never read from the holder's record.
  name?: string;
  // "Taken by SOMEONE ELSE?" — an update re-saving a record's own current building must not
  // report itself as a clash.
  exceptLeadId?: string;
  exceptAccountId?: string;
};

// What `findBuildingHolder` needs: everything in ClaimArgs except the bits that only shape the
// MESSAGE (the caller and the raw name).
export type BuildingHolderArgs = Pick<ClaimArgs, "companyId" | "key" | "exceptLeadId" | "exceptAccountId">;

// TAKE THE LOCK, THEN SAY WHO HOLDS THE BUILDING — the whole of the claim read, with no opinion
// about what the caller should do next.
//
// This is the half `assertBuildingUnclaimed` used to keep private, and splitting it out is what
// makes find-or-link possible: the planner has to lock the key, learn the holder, and then either
// attach to that holder or create a new lead, ALL INSIDE ONE TRANSACTION. Calling
// `assertBuildingUnclaimed` first and then looking the holder up afterwards would be two reads
// with the answer thrown away in between, and (if the second read ran outside the lock) a race.
//
// MUST BE CALLED INSIDE THE CALLER'S $transaction, immediately before the insert/update:
// pg_advisory_xact_lock is held until that transaction ends, and that is the whole mechanism.
// A lead and an account live in DIFFERENT tables with SEPARATE unique indexes, so two
// concurrent writers — one creating a lead for "Sabah City", one converting a won lead for
// "Sabah City" into an account — both read "free" and both commit. No single-table unique
// index can catch that. The advisory lock serialises them on (companyId, key) so the second
// one reads the first one's committed row.
//
// The lock is RE-ENTRANT within a session (Postgres advisory locks are held per session and
// counted), so a caller that takes it here and then calls `assertBuildingUnclaimed` — or
// createLeadInTx, which does — inside the same transaction simply takes it again at no cost.
export async function findBuildingHolder(tx: ClaimTx, args: BuildingHolderArgs): Promise<Holder | null> {
  const { companyId, key, exceptLeadId, exceptAccountId } = args;

  // Passing a full PrismaClient would put the lock in its own implicit transaction, which
  // commits at the end of that one statement and releases the lock before the caller ever
  // writes — i.e. the guard would look like it worked while serialising nothing. Fail loudly.
  //
  // DISCRIMINATED ON $connect, NOT $transaction. This check was written as `"$transaction" in tx`
  // on the reasonable-sounding theory that only a full client has it. On Prisma 7 (7.8.0 here)
  // that is false: the interactive-transaction client supports NESTED transactions and so carries
  // `$transaction` too — making the condition true for both, and this guard a function that threw
  // for every caller without exception. `$connect`/`$extends` are the properties the itx client
  // genuinely lacks (ITXClientDenyList), so `$connect` is the discriminator that holds.
  if ("$connect" in tx) {
    throw new Error("the building claim must be read with a transaction client");
  }

  // Lock FIRST, then read. hashtext() maps the key to the int4 the advisory-lock API wants;
  // a hash collision between two different buildings costs one needless wait, never a wrong
  // answer, because the reads below still compare the real strings.
  //
  // THE SUBSELECT IS LOAD-BEARING. pg_advisory_xact_lock() returns `void`, and the pg driver
  // adapter has no mapping for that native type: selecting it directly made every call fail with
  // P2010 / UnsupportedNativeDataType { type: "void" }, so the lock was never taken. Keeping the
  // void column inside the subquery means the driver only ever decodes the int4 `locked` column,
  // while the function still executes (and the lock is still held to the end of this
  // transaction) because the subquery is evaluated.
  await tx.$queryRaw`SELECT 1 AS locked FROM (SELECT pg_advisory_xact_lock(hashtext(${`${companyId}:${key}`}))) AS lock_taken`;

  return (
    (await findLeadHolder(tx, companyId, key, exceptLeadId)) ??
    (await findAccountHolder(tx, companyId, key, exceptAccountId)) ??
    (await findPartnerKeyHolder(tx, companyId, key, exceptAccountId))
  );
}

// THE ONE PLACE A BuildingClaimedError IS BUILT. Exported so a caller that found the holder
// itself (work-plan.ts, which has to inspect it before giving up) throws the SAME error, with the
// same per-caller message rules, rather than hand-rolling a second wording that might leak a
// record id or a link the caller is not allowed to have.
export function buildingClaimedError(
  holder: Holder, user: SessionUser, display?: string,
): BuildingClaimedError {
  const isSelf = holder.holderUserId === user.id;
  return new BuildingClaimedError({
    message: claimMessage(holder, user, display?.trim() || "This building", isSelf),
    holderName: holder.holderName,
    holderTeamName: holder.holderTeamName,
    isSelf,
    recordKind: holder.recordKind,
    recordId: holder.recordId,
  });
}

// Throws BuildingClaimedError if this building is already claimed in this company, otherwise
// returns and lets the caller write. See findBuildingHolder above for the locking contract — it
// applies unchanged to every caller of this function.
export async function assertBuildingUnclaimed(tx: ClaimTx, args: ClaimArgs): Promise<void> {
  const holder = await findBuildingHolder(tx, args);
  if (!holder) return;
  throw buildingClaimedError(holder, args.user, args.name?.trim() || args.key);
}

// What the caller is allowed to be told. THE TWO RECORD KINDS NOW DIFFER, because exactly one of
// the two read scopes was opened.
//
// LEAD HOLDERS — EVERY CRM USER GETS THE LINK. The CRM lead read scope is company-wide now
// (leadReadScopeWhere in scope.ts): a colleague can already open /crm/<id> and see the header, the
// person in charge, the team, the stage and the next activity. Withholding the link while the page
// itself is readable protected nothing and made the 409 strictly less useful than the board it
// sends you back to. So for a lead the link goes to everyone the message goes to.
//
// ACCOUNT HOLDERS — TODAY'S RULE, UNCHANGED. `accountScopeWhere` was NOT opened: accounts carry
// residents' data, payments and settlements. A non-holder gets the holder's NAME and TEAM and
// nothing else — no link, no id, nothing from inside a record they cannot open — which tells them
// whom to talk to without leaking another team's book. Only the holder themselves, a team admin
// whose own team holds it, and a super admin get the link, because for them the account IS in
// scope and the next step is to open it.
//
// THE `inScope` MACHINERY STAYS. Only the LEAD half of the "do not reveal" concern went away; the
// account half is the live rule and this is the only place that expresses it.
function claimMessage(holder: Holder, user: SessionUser, display: string, isSelf: boolean): string {
  // "A lead is readable by every CRM user" — so the link follows CRM READ ACCESS, not merely the
  // record kind. The roles leadReadScopeWhere refuses cannot open /crm at all. SUPPORT does reach
  // this function, by naming or renaming a building somebody holds: it gets the holder's name, and a
  // link only when the holder is a building, which it may open.
  const isLead =
    holder.recordKind === "lead" && user.role !== "PARTNER_VIEWER" && user.role !== "ONBOARDING"
    && user.role !== "SUPPORT";
  const link = holder.recordKind === "lead" ? `/crm/${holder.recordId}` : `/accounts/${holder.recordId}`;
  if (isSelf) return `You already have this building — ${link}`;
  const base = `"${display}" is already registered to ${holder.holderName} (${holder.holderTeamName}). Ask your team admin to reassign it.`;
  const inScope =
    user.role === "SUPER_ADMIN" || (user.role === "SUPPORT" && holder.recordKind === "account") || (isAdmin(user) && !!user.teamId && user.teamId === holder.holderTeamId);
  return isLead || inScope ? `${base} ${link}` : base;
}

async function findLeadHolder(
  tx: ClaimTx, companyId: string, key: string, exceptLeadId?: string,
): Promise<Holder | null> {
  const lead = await tx.lead.findFirst({
    where: { companyId, buildingKey: key, ...(exceptLeadId ? { id: { not: exceptLeadId } } : {}) },
    select: { id: true, teamId: true, owner: { select: { id: true, name: true } }, team: { select: { name: true } } },
  });
  if (!lead) return null;
  return {
    recordKind: "lead",
    recordId: lead.id,
    holderName: lead.owner.name,
    holderTeamName: lead.team.name,
    holderUserId: lead.owner.id,
    holderTeamId: lead.teamId,
  };
}

async function findAccountHolder(
  tx: ClaimTx, companyId: string, key: string, exceptAccountId?: string,
): Promise<Holder | null> {
  const account = await tx.account.findFirst({
    where: { companyId, buildingKey: key, ...(exceptAccountId ? { id: { not: exceptAccountId } } : {}) },
    select: {
      id: true, teamId: true,
      accountManager: { select: { id: true, name: true } },
      team: { select: { name: true } },
    },
  });
  return account && toAccountHolder(account);
}

// The third source: an account LINKED to the external partner API under this building, whose
// externalPartnerKey normalizes to the same key. That link is how a complex is addressed
// upstream, so holding it is holding the building even if buildingKey says otherwise (a rename,
// or a link assigned before the key existed).
//
// Compared in JS rather than in SQL: the comparison is normalizeBuildingName, which Postgres
// cannot express identically (its lower() does not produce the combining dot the strip removes),
// and the set is small — only linked accounts, scoped to the company.
//
// SCOPED BY companyId even though the partner namespace itself is global. A cross-company holder
// is not a claim conflict here (claims are per company, per the unique indexes) and naming its
// manager and team in the message would leak another tenant's staff. Global double-links stay
// the job of the `@@unique([externalPartnerKey])` index and the platform re-assign path.
async function findPartnerKeyHolder(
  tx: ClaimTx, companyId: string, key: string, exceptAccountId?: string,
): Promise<Holder | null> {
  const linked = await tx.account.findMany({
    where: {
      companyId,
      externalPartnerKey: { not: null },
      ...(exceptAccountId ? { id: { not: exceptAccountId } } : {}),
    },
    select: {
      id: true, teamId: true, externalPartnerKey: true,
      accountManager: { select: { id: true, name: true } },
      team: { select: { name: true } },
    },
  });
  const hit = linked.find((a) => normalizeBuildingName(a.externalPartnerKey ?? "") === key);
  return hit ? toAccountHolder(hit) : null;
}

function toAccountHolder(account: {
  id: string;
  teamId: string;
  accountManager: { id: string; name: string };
  team: { name: string };
}): Holder {
  return {
    recordKind: "account",
    recordId: account.id,
    holderName: account.accountManager.name,
    holderTeamName: account.team.name,
    holderUserId: account.accountManager.id,
    holderTeamId: account.teamId,
  };
}
