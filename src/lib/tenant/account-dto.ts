import type { Account } from "@prisma/client";
import { can, type SessionUser } from "@/lib/auth/guards";

// THE single account serializer for every route that puts an Account on the wire
// (GET/POST /api/accounts, GET/PATCH /api/accounts/[id], POST /api/accounts/from-lead).
//
// Strips the partner-API secret columns from an account row before it ever reaches JSON. There is
// no per-account key entry anymore (the Partner API uses one shared X-API-Key from env — see
// src/lib/partner-api/credentials.ts), but the `externalApiKeyEnc`/`externalApiKeyLast4` columns
// still exist as a dormant override and must never leak to a client even if a row somehow has one
// set (e.g. seeded directly in the DB, or written before the shared-key switch).
//
// Lives here rather than inline in each route precisely because it was previously duplicated
// per-route and the newest route (from-lead) simply forgot it.
//
// `externalPartnerKey` GOES TOO, FOR EVERYONE BUT THE OWNER. The partner name is not a secret in
// itself — the account detail page still shows it to a team admin, read server-side straight from
// the row. What it must not be is an ANSWER: auto-link resolves a new account's name against the
// live upstream list, so echoing the resolved key back in the 201 body turned POST /api/accounts
// into a yes/no oracle for "does complex X exist upstream", over a namespace shared by every
// company on the platform — and a COMPANY_ADMIN can DELETE the probe account afterwards and ask
// again with no residue. Stripping it from the wire costs the UI nothing (no client reads the
// field off a response) and leaves the enumeration with nothing to read.
//
// A SUPER_ADMIN keeps it: the owner assigns links directly (/partner-links) and the upstream list
// is theirs to see anyway. A TEAM ADMIN, who confirms their own team's pending links, does not need
// it here either — the confirmation queue hands them the one proposed name they are deciding on,
// which is the minimum that decision requires.
//
// `undefined` (not `delete`) is deliberate: JSON.stringify / NextResponse.json omit undefined
// properties, so the keys disappear from the body entirely rather than serializing as null.
// `partnerLinkConfirmedAt` is masked ALONGSIDE the key, as one fact rather than two. On its own it
// is only a timestamp, but the pair is the link's state, and the half that says "this link is live"
// belongs to whoever may see the link at all. Omitting it also means a future client that reads it
// off a response and finds `undefined` fails CLOSED — treating the link as unconfirmed.
//
// `unitCount` / `unitCountSyncedAt` are usage figures, so they follow `view_usage_analytics`, the
// same rule the Buildings list shows them under.
//
// `monthlyServiceFee` and `collectionMode` are what Qonshu bills the building and who holds its money,
// so they follow `view_financials`: ONBOARDING and SUPPORT get the building without them.
export function maskAccount(account: Account, user: SessionUser) {
  const owner = user.role === "SUPER_ADMIN";
  const usage = can(user, "view_usage_analytics");
  const money = can(user, "view_financials");
  return {
    ...account,
    externalApiKeyEnc: undefined,
    externalApiKeyLast4: undefined,
    externalPartnerKey: owner ? account.externalPartnerKey : undefined,
    partnerLinkConfirmedAt: owner ? account.partnerLinkConfirmedAt : undefined,
    unitCount: usage ? account.unitCount : undefined,
    unitCountSyncedAt: usage ? account.unitCountSyncedAt : undefined,
    manualApartmentCount: usage ? account.manualApartmentCount : undefined,
    monthlyServiceFee: money ? account.monthlyServiceFee : undefined,
    collectionMode: money ? account.collectionMode : undefined,
  };
}
