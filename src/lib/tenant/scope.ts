import type { Prisma, PrismaClient } from "@prisma/client";
import { can, ForbiddenError, type SessionUser } from "@/lib/auth/guards";

// WHAT THIS REPLACES: the old visibility.ts, whose member-isolation branch was
// `if (shareAllLeads || role === COMPANY_ADMIN) return { companyId }` with `shareAllLeads ??
// true` — i.e. share-everything by default, configurable per company, and company-wide rather
// than team-wide. Company.shareAllLeads is gone and so is that branch. The rules here are
// absolute and not configurable:
//
//   SUPER_ADMIN    every team in the company it is scoped to
//   COMPANY_ADMIN  its own team, all owners ("Team Admin"). It READS every building in the
//                  company (accountReadScopeWhere) and WRITES only its own team's.
//   MEMBER         LEADS: the ones it OWNS **or** is ASSIGNED to (see leadScopeWhere)
//                  ACCOUNTS: the ones it MANAGES **or** is ASSIGNED to (see accountScopeWhere)
//                  PERSONAL ROWS (planner, prospects): its own only (see planEntryScopeWhere)
//   ONBOARDING     no CRM at all; ONLY the accounts it is ASSIGNED to
//   SUPPORT        no CRM at all; EVERY account in the company. No payments: that half is a
//                  capability question and lives in guards.ts, not here.
//   PARTNER_VIEWER no CRM at all; exactly one Account
//
// ACCESS TO A BUILDING NOW COMES FROM ASSIGNMENT, not only from ownership. The product owner's
// words: "every sales manager and assigned onboarding member should only see their buildings data.
// Several team members can be assigned to one building." So the ACCOUNT scope is a MEMBERSHIP test
// (manager OR an AccountAssignment row). THE LEAD SCOPE IS NOW THE SAME SHAPE (owner OR a
// LeadAssignment row): "For one lead several people can be assigned." Lead.ownerId is still the one
// person in charge; an assignee works the lead with them.
//
// Every rule fails closed: a missing companyId, a missing teamId where one is required, or a
// role this module does not know, all raise ForbiddenError rather than degrading to a broader
// filter. A where-clause missing a key is not a smaller result set, it is the whole table — so
// an absent value can never be allowed to mean "no filter".
//
// SYNCHRONOUS and DB-FREE on purpose. The old leadScopeWhere ran a Company lookup on every
// single lead read just to fetch the toggle. The scope is now entirely a function of the
// session, so it is a pure function — which is also why it can be unit-tested exhaustively
// without a database (see scope.test.ts).

// `companyId` and `teamId` stay TOP-LEVEL because callers read `scope.companyId` off it to scope a
// sibling table. There is deliberately NO `ownerId` key any more: a lead's membership test is an OR
// and lives under `AND`, so a caller that still tried to read an owner off this would not compile.
// The composition rule on accountScopeWhere applies here word for word: never spread this beside
// another `AND` or `OR`.
export type LeadScope = { companyId: string; teamId?: string; AND?: Prisma.LeadWhereInput[] };

// The scope of a row that IS personal to its owner. Flat on purpose: see planEntryScopeWhere.
export type PlanEntryScope = { companyId: string; teamId?: string; ownerId?: string };

// The LEAD **READ** scope — company-wide, and deliberately a different type from LeadScope so the
// two can never be passed to each other's callers by accident. See leadReadScopeWhere.
export type LeadReadScope = { companyId: string };

// `companyId` IS ALWAYS A TOP-LEVEL KEY, in every branch, and must stay one: a long list of
// callers read `scope.companyId` straight off the returned object to scope a sibling table
// (service-fees.ts, settlements.ts, accounts.ts getAccount). Moving it inside the AND would
// silently hand those callers `undefined` — which in a Prisma WHERE is no filter at all.
//
// `AND` carries the MEMBERSHIP test, which cannot be expressed as a flat key because it is an OR
// (manager OR assigned). See the composition rule on accountScopeWhere before touching this.
export type AccountScope = {
  companyId: string;
  teamId?: string;
  id?: string;
  AND?: Prisma.AccountWhereInput[];
};

// A PARTNER_VIEWER whose accountId is unset is a data bug; the sentinel makes the resulting
// query match nothing instead of matching the whole company. An `id` filter is never omitted
// for a partner.
const NO_ACCESS = "__no_access__";

// NOTE ON SUPER_ADMIN: in this model a SUPER_ADMIN has companyId null (it sits above every
// company), so it cannot pass through here at all — it fails closed on the companyId check.
// That is deliberate and matches how super-admin reads already work: the sanctioned
// cross-company paths live in src/lib/platform/* behind assertRole(["SUPER_ADMIN"]) with an
// EXPLICIT companyId, never through tenant scope. The SUPER_ADMIN branch below is what applies
// once a caller gives the super admin a concrete company context to act inside: company-wide,
// every team, no owner filter.
function requireCompany(user: SessionUser): string {
  if (!user.companyId) {
    throw new ForbiddenError(
      `no company context for ${user.role}` +
        (user.role === "SUPER_ADMIN" ? " — super-admin reads must name a company explicitly" : ""),
    );
  }
  return user.companyId;
}

// A COMPANY_ADMIN or MEMBER with no team has no book to see. Returning `{ companyId }` here —
// dropping the teamId key — would show them every team in the company, so this throws.
function requireTeam(user: SessionUser): string {
  if (!user.teamId) throw new ForbiddenError(`${user.role} is not on a team`);
  return user.teamId;
}

// THE LEAD **WRITE** SCOPE. Owner/team-scoped, and it must stay that way.
//
// It lives here rather than in leads.ts so lead-conversion.ts can scope its own lead lookup
// without importing leads.ts: leads.ts imports lead-conversion.ts for auto-convert-on-Won, and
// that pair has to stay acyclic.
//
// ========================= DO NOT WIDEN THIS FUNCTION. ADD A READ SCOPE. =======================
//
// Since the "everyone sees every building in the CRM" decision there are TWO lead scopes, and
// `leadReadScopeWhere` below is the wide one. It is tempting to look at the pair and "simplify"
// them into one company-wide function. DO NOT. This function is not only the lead list's filter:
//
//   * (plan entries and prospects USED to borrow it verbatim. They now have planEntryScopeWhere,
//     split out precisely so that a change here can never again reach somebody's planner.)
//   * work.ts (getMyWork, upcoming meetings) and dashboard.ts build their parent filters from it,
//     so widening here rewrites every private "my work" list and every dashboard number.
//   * tasks.ts, attachments.ts and activities.ts read `.companyId` off it as their gate, and
//     `getLead` below is the gate on EVERY lead mutation (updateLead, deleteLead, moveLeadStage,
//     the conversion). Widening here turns a company-wide READ into a company-wide WRITE.
//
// So: a colleague's lead is READABLE through leadReadScopeWhere and getLeadForView, and it stays
// UNTOUCHABLE through this one. Reads widen; writes do not.
//
// THE MEMBER BRANCH IS "OWN **OR** ASSIGNED", and that is not a widening by role: each extra row is
// there because the owner, their team admin or a super admin put this person on that lead
// (lead-assignments.ts). `teamId` stays beside it, so an assignment can never reach across teams:
// a member who changes team loses the lead at once, even before the leftover row is pruned.
// =============================================================================================
export function leadScopeWhere(user: SessionUser): LeadScope {
  // Partner logins never see the sales pipeline — CRM, dashboard, reports and "my work" all
  // resolve their scope through this function, so this single check blocks all of them.
  if (user.role === "PARTNER_VIEWER") throw new ForbiddenError("partners cannot access the CRM");
  // AND NEITHER DOES ONBOARDING. This ONE throw is what keeps activation staff out of the CRM
  // board, the dashboard, the reports and /work — every one of those resolves its scope through
  // this function (getDashboardStats, getReport, getMyWork, leads.ts, stages.ts). Onboarding staff
  // work a post-contract checklist on buildings already won; the pipeline of who we are still
  // selling to is not theirs, and it is not scoped by anything they are assigned to either.
  //
  // Stated as its own branch rather than left to the fail-closed throw at the bottom so the reason
  // is visible and so the error message says what it means.
  if (user.role === "ONBOARDING") throw new ForbiddenError("onboarding staff cannot access the CRM");
  // SUPPORT looks after LIVE buildings. "All buildings" in that role's brief means accounts; the
  // sales pipeline, the dashboard, the reports and My Work stay closed to it through this throw.
  if (user.role === "SUPPORT") throw new ForbiddenError("support staff cannot access the CRM");
  const companyId = requireCompany(user);
  if (user.role === "SUPER_ADMIN") return { companyId };
  const teamId = requireTeam(user);
  if (user.role === "COMPANY_ADMIN") return { companyId, teamId };
  if (user.role === "MEMBER") return { companyId, teamId, AND: [leadMembership(user.id)] };
  // Unreachable today. Kept so that adding a Role without revisiting this file is a 403 rather
  // than an unscoped read.
  throw new ForbiddenError(`role ${user.role} has no lead scope`);
}

/** "This person works the lead": they own it, or somebody assigned them to it. */
export function leadMembership(userId: string): Prisma.LeadWhereInput {
  return { OR: [{ ownerId: userId }, { assignments: { some: { userId } } }] };
}

// THE SCOPE OF A PERSONAL ROW: a planner entry, a prospect, a prospecting plan or attempt.
//
// These tables carry their own companyId/teamId/ownerId and have no lead to inherit access from, so
// these three columns ARE their authorization. They used to borrow leadScopeWhere, which was only
// correct while a lead also belonged to exactly one person. Now that a lead can have several people
// on it, the two questions have different answers: being assigned to a colleague's lead must not
// show you that colleague's planner.
//
// FLAT, ON PURPOSE: no `AND`, so every existing spread of it stays safe. The refusals are the same
// as the lead scope's, in the same words.
export function planEntryScopeWhere(user: SessionUser): PlanEntryScope {
  if (user.role === "PARTNER_VIEWER") throw new ForbiddenError("partners cannot access the CRM");
  if (user.role === "ONBOARDING") throw new ForbiddenError("onboarding staff cannot access the CRM");
  if (user.role === "SUPPORT") throw new ForbiddenError("support staff cannot access the CRM");
  const companyId = requireCompany(user);
  if (user.role === "SUPER_ADMIN") return { companyId };
  const teamId = requireTeam(user);
  if (user.role === "COMPANY_ADMIN") return { companyId, teamId };
  if (user.role === "MEMBER") return { companyId, teamId, ownerId: user.id };
  throw new ForbiddenError(`role ${user.role} has no planner scope`);
}

// THE LEAD **READ** SCOPE: company-wide, for the CRM board/list and the lead detail page only.
//
// THE PRODUCT DECISION, in the owner's words: "In the CRM everyone should see all buildings, and in
// the building box the name of the person in charge." A salesperson who cannot see that a complex
// is already being worked walks into it anyway; the building claim then refuses them at the door,
// which is a worse way to learn the same fact. So every CRM user sees every lead in the company.
//
// WHAT IS **NOT** WIDENED, and why this is a separate function rather than an edit to
// leadScopeWhere:
//
//   ACCOUNTS           have their own pair (accountScopeWhere / accountReadScopeWhere), with a
//                      narrower read: only a COMPANY_ADMIN's is wider than its write.
//   WRITES             every mutation still resolves through leadScopeWhere (via getLead), so a
//                      colleague's lead is read-only to everyone but its owner, the people
//                      assigned to it, their team admin and a super admin.
//   CHILD RECORDS      notes, the activity log, tasks and attachments all read through
//                      leadScopeWhere, so they are not merely hidden in the UI — they are
//                      unreachable. getLeadForView does not fetch them at all.
//                      ONE EXCEPTION, by owner decision: listLeadCards sends the truncated text of
//                      each lead's LATEST NOTE for every row in this scope (the "Last note" column).
//   PLANNERS/DASHBOARD PlanEntry, My Work and the dashboard keep leadScopeWhere. See the warning
//                      block above.
//
// THE THROWS ARE THE SAME ONES. Widening must never reach a role that has no CRM at all, so
// PARTNER_VIEWER, ONBOARDING and SUPPORT are refused here in exactly the words leadScopeWhere uses — and a
// COMPANY_ADMIN or MEMBER still goes through `requireTeam`, so a teamless member fails CLOSED here
// exactly as it does today (company-wide-for-everyone is not an excuse to stop checking that the
// session is coherent). An unknown role throws.
export function leadReadScopeWhere(user: SessionUser): LeadReadScope {
  if (user.role === "PARTNER_VIEWER") throw new ForbiddenError("partners cannot access the CRM");
  if (user.role === "ONBOARDING") throw new ForbiddenError("onboarding staff cannot access the CRM");
  if (user.role === "SUPPORT") throw new ForbiddenError("support staff cannot access the CRM");
  const companyId = requireCompany(user);
  if (user.role === "SUPER_ADMIN") return { companyId };
  // Deliberately kept even though teamId is not in the returned filter: a COMPANY_ADMIN or MEMBER
  // with no team is a broken session, and the fail-closed answer must not change just because the
  // read got wider.
  requireTeam(user);
  if (user.role === "COMPANY_ADMIN" || user.role === "MEMBER") return { companyId };
  // Same rule as leadScopeWhere: a new Role added without revisiting this file is a 403, not a
  // company-wide read.
  throw new ForbiddenError(`role ${user.role} has no lead read scope`);
}

// `leadScopeWhere` AS A PREDICATE: would this lead come back from the WRITE scope?
//
// Needed because the read scope now returns rows the caller may not touch, and each row therefore
// has to carry a per-row `canEdit` so the UI can render the pencil on some cards and not others.
// It mirrors leadScopeWhere branch for branch: same role refusals, same company check, same team
// check, same owner-or-assigned check. `assigneeIds` is REQUIRED: a caller that forgot to load them
// would otherwise draw an assignee's own lead as read-only and nobody would learn why.
//
// THE SERVER NEVER TRUSTS THIS VALUE, and no mutation may ever be gated on it. `canEdit` travels
// to the browser, which means it is a hint about what to draw and nothing more. Every lead
// mutation — updateLead, deleteLead, moveLeadStage, the conversion, and every task/activity/
// attachment write — goes through `getLead`, whose WHERE is leadScopeWhere, and THAT query is the
// authorization. A client that flips this flag and posts anyway gets the same NotFoundError as a
// client that invented the id.
//
// RETURNS FALSE WHERE leadScopeWhere THROWS (a partner, onboarding staff, a companyless or
// teamless session). A predicate used to decide whether to draw a button must not be able to blow
// up a page that the read scope already allowed; the throw still happens, at the write.
export function leadInWriteScope(
  user: SessionUser,
  lead: { companyId: string; teamId: string; ownerId: string; assigneeIds: readonly string[] },
): boolean {
  if (user.role === "PARTNER_VIEWER" || user.role === "ONBOARDING" || user.role === "SUPPORT") return false;
  if (!user.companyId || lead.companyId !== user.companyId) return false;
  if (user.role === "SUPER_ADMIN") return true;
  if (!user.teamId || lead.teamId !== user.teamId) return false;
  if (user.role === "COMPANY_ADMIN") return true;
  if (user.role === "MEMBER") return lead.ownerId === user.id || lead.assigneeIds.includes(user.id);
  return false;
}

// THE WHERE every tenant-scoped Account WRITE must start from, and every read that has not been
// deliberately moved to accountReadScopeWhere below. A MEMBERSHIP TEST, not an ownership one.
//
//   PARTNER_VIEWER  exactly one account, by id                                      (unchanged)
//   SUPER_ADMIN     the whole company it was given a context for                    (unchanged)
//   COMPANY_ADMIN   its own team                                                     (unchanged)
//   MEMBER          accounts it MANAGES **or** is ASSIGNED to, inside its own team   (RELAXED)
//   ONBOARDING      accounts it is ASSIGNED to, company-wide, NO team key
//   SUPPORT         the whole company, NO team key (teamId is null, like ONBOARDING)
//
// SUPPORT IS COMPANY-WIDE BY THE OWNER'S RULE: "support should see all buildings, and their
// analytics, except payments. And they should be able to edit all". So read and write scope are the
// same set here, and what SUPPORT may not touch (money, deletion, people, assignments) is refused by
// capability in guards.ts and the services, never by hiding the row.
//
// THE MEMBER RELAXATION IS DELIBERATE. It used to be `accountManagerId: user.id` — own rows only.
// Several sales managers now legitimately work one building, so the manager column alone no longer
// describes who may see it. The team key stays, so a member still cannot be assigned into another
// team's book and read it; the assignment only widens them WITHIN their own team.
//
// ONBOARDING CARRIES NO TEAM KEY, and that is not an omission. Activation staff have teamId null
// (like a SUPER_ADMIN) because they serve every team's buildings, so `requireTeam` would throw for
// all of them. Dropping a key is normally the exact shape of a leak — but here the assignment test
// in `AND` is the ONLY thing that selects rows at all, and it is an inclusion list of rows somebody
// with manage_account_assignments explicitly granted. An ONBOARDING user with no assignments sees
// nothing, which is the fail-closed direction.
//
// ===================== THE COMPOSITION RULE — READ THIS BEFORE ADDING A CALLER ================
//
// The membership test lives under `AND`. So:
//
//     { ...scope, AND: extraFilters }    // ***FAILS OPEN*** — the spread copies `AND`, then the
//                                        // literal's own `AND` REPLACES it, and the membership
//                                        // test is gone. The query does not return fewer rows,
//                                        // it returns the WHOLE TEAM (or, for ONBOARDING, the
//                                        // whole company).
//     { ...scope, OR: extraFilters }     // same class of bug for any future OR-shaped scope.
//
// Do one of these instead, both of which are safe:
//
//     { AND: [scope, ...extraFilters] }  // nest the scope; Prisma ANDs the nested AND fine
//     { account: scope }                 // use it as a RELATION filter (dashboard.ts, work.ts)
//
// A spread that adds only SCALAR keys the scope does not use (`{ id, ...scope }`,
// `{ ...scope, status: "ACTIVE" }`) is still safe, because nothing is being overwritten — but it is
// one careless edit away from not being, so prefer the AND form in new code.
// =============================================================================================
export function accountScopeWhere(user: SessionUser): AccountScope {
  const companyId = requireCompany(user);
  // Not a throw: a partner login's whole purpose is its one account. The id filter is what
  // confines it, and it is always present.
  if (user.role === "PARTNER_VIEWER") return { companyId, id: user.accountId ?? NO_ACCESS };
  if (user.role === "SUPER_ADMIN") return { companyId };
  // Before requireTeam: ONBOARDING has no team, so asking for one would throw for every one of
  // them. Company + assignment is the whole filter.
  if (user.role === "ONBOARDING") {
    return { companyId, AND: [{ assignments: { some: { userId: user.id } } }] };
  }
  // Also before requireTeam, for the same reason.
  if (user.role === "SUPPORT") return { companyId };
  const teamId = requireTeam(user);
  if (user.role === "COMPANY_ADMIN") return { companyId, teamId };
  if (user.role === "MEMBER") {
    return {
      companyId,
      teamId,
      // Wrapped in AND rather than written as a bare top-level `OR` key for exactly the reason the
      // composition rule above gives: a top-level `OR` is the key most likely to be clobbered by a
      // caller adding its own `OR` through a spread, and clobbering this one returns the member
      // their whole team's accounts.
      AND: [
        {
          OR: [
            { accountManagerId: user.id },
            { assignments: { some: { userId: user.id } } },
          ],
        },
      ],
    };
  }
  throw new ForbiddenError(`role ${user.role} has no account scope`);
}

// THE ACCOUNT **READ** SCOPE. Exactly accountScopeWhere, except that a COMPANY_ADMIN reads every
// team's buildings.
//
// THE PRODUCT DECISION, in the owner's words: "sales managers should be able to see their own
// buildings data... But team lead and admin can see all of them." The same read-open, write-closed
// split the leads have, for one role only.
//
// USE IT ONLY WHERE NOTHING CAN BE WRITTEN THROUGH THE RESULT: the buildings list, the building page
// and its read-only tabs, and usage analytics. A mutation that resolved its row through this would
// let a team lead edit, or delete, another team's building. The default for anything new is
// accountScopeWhere; reaching for this one is a decision.
//
// `requireTeam` is kept although the team is not in the filter: a COMPANY_ADMIN with no team is a
// broken session, and it must fail closed here just as it does on the write side.
export function accountReadScopeWhere(user: SessionUser): AccountScope {
  if (user.role === "COMPANY_ADMIN") {
    const companyId = requireCompany(user);
    requireTeam(user);
    return { companyId };
  }
  return accountScopeWhere(user);
}

// For a row that ALREADY came back from accountReadScopeWhere: may this viewer edit it?
//
// A COMPANY_ADMIN is the only role whose read set is wider than its write set, so the team is the
// only thing left to compare; for everybody else "it was readable" already answers the scope half
// and the edit_accounts capability answers the rest.
//
// LIKE leadInWriteScope, A DRAWING HINT. It decides which controls a page shows. The server's
// authority is the accountScopeWhere lookup inside every mutation.
export function canEditReadableAccount(user: SessionUser, account: { teamId: string }): boolean {
  if (!can(user, "edit_accounts")) return false;
  return user.role !== "COMPANY_ADMIN" || account.teamId === user.teamId;
}

export type AssignableOwner = { ownerId: string; teamId: string };

// Accepts a PrismaClient or an interactive-transaction client, so a caller already inside
// $transaction can resolve the owner under the same transaction as the write.
type UserReader = Pick<PrismaClient, "user">;

// resolveLeadOwner also has to validate a NAMED team (the super admin has none of its own), so it
// needs the Team delegate on top of what resolveAssignableOwner reads.
type LeadOwnerReader = UserReader & Pick<PrismaClient, "team">;

const OWNABLE_ROLES: readonly string[] = ["COMPANY_ADMIN", "MEMBER"];

// Who a new Lead/Account may be assigned to, and the team the row therefore belongs to. The
// returned teamId is NOT the actor's team in the super-admin case — it is the OWNER's — so
// callers must write the pair this returns together and never mix one with a teamId of their
// own. (companyId likewise follows the owner's team; this helper returns only the two fields
// the contract fixes, so derive companyId from teamId at the write site.)
//
// The owner is always validated against the database, never taken on trust from the request:
// an ownerId is client input, and it decides which team's book a row lands in.
export async function resolveAssignableOwner(
  db: UserReader,
  user: SessionUser,
  ownerId?: string,
): Promise<AssignableOwner> {
  if (user.role === "PARTNER_VIEWER") throw new ForbiddenError("partners cannot own records");
  // NEITHER CAN ONBOARDING. Activation staff are not in anybody's sales book: they have no team for
  // a row to belong to (teamId null), they cannot reach the CRM at all (leadScopeWhere above), and
  // their account access comes from assignment rather than from owning anything. An explicit throw
  // here, plus OWNABLE_ROLES below refusing to LOAD one as a candidate, means the role can neither
  // assign nor be assigned.
  if (user.role === "ONBOARDING") throw new ForbiddenError("onboarding staff cannot own records");
  // SUPPORT is the same on the owning side. It may open a building FOR a manager; that single path is
  // resolveAccountManager below, so this shared resolver (leads, prospects, plans, tasks) stays shut.
  if (user.role === "SUPPORT") throw new ForbiddenError("support staff cannot own records");

  // A MEMBER is ALWAYS the owner of what it creates. A supplied ownerId is ignored outright
  // rather than rejected: every create form posts the field, and a member who tampers with it
  // is trying to put a row in someone else's book — which must not be an error the client can
  // probe for, just a value with no effect. This path needs no DB call at all.
  if (user.role === "MEMBER") {
    requireCompany(user);
    return { ownerId: user.id, teamId: requireTeam(user) };
  }

  if (user.role === "COMPANY_ADMIN") {
    const companyId = requireCompany(user);
    const teamId = requireTeam(user);
    // Default to self, and short-circuit self: the session was re-read from the row on this
    // request (see session.ts), so the actor is already known-ACTIVE.
    if (!ownerId || ownerId === user.id) return { ownerId: user.id, teamId };
    const candidate = await loadOwnable(db, ownerId);
    // Own team only — a team admin cannot park work in a sibling team's book.
    if (candidate.companyId !== companyId || candidate.teamId !== teamId) {
      throw new ForbiddenError("owner is not on your team");
    }
    return { ownerId: candidate.id, teamId };
  }

  if (user.role === "SUPER_ADMIN") {
    // REQUIRED, not defaulted: a super admin has no team, so there is no sane fallback, and a
    // silent one would plant the row in whichever team a later line happened to pick.
    if (!ownerId) throw new ForbiddenError("a super admin must name the owner explicitly");
    const candidate = await loadOwnable(db, ownerId);
    // A super admin works inside the company its session carries; an owner from another company is
    // refused (the same answer as a team admin naming someone outside their team).
    if (user.companyId && candidate.companyId !== user.companyId) {
      throw new ForbiddenError("owner is not in your company");
    }
    if (!candidate.teamId) throw new ForbiddenError("owner is not on a team");
    return { ownerId: candidate.id, teamId: candidate.teamId };
  }

  throw new ForbiddenError(`role ${user.role} cannot assign owners`);
}

// ACCOUNT-ONLY: SUPPORT may create a building, and must name the manager it belongs to.
//
// Support edits every building but owns none, so like a super admin it has no default to fall back
// on. A wrapper rather than a branch in resolveAssignableOwner because that one also answers for
// leads, prospects and plan entries, none of which SUPPORT may create for anybody.
export async function resolveAccountManager(
  db: UserReader,
  user: SessionUser,
  ownerId?: string,
): Promise<AssignableOwner> {
  if (user.role !== "SUPPORT") return resolveAssignableOwner(db, user, ownerId);
  const companyId = requireCompany(user);
  if (!ownerId) throw new ForbiddenError("support staff must name the manager explicitly");
  const candidate = await loadOwnable(db, ownerId);
  if (candidate.companyId !== companyId) throw new ForbiddenError("owner is not assignable");
  if (!candidate.teamId) throw new ForbiddenError("owner is not on a team");
  return { ownerId: candidate.id, teamId: candidate.teamId };
}

// CONVERSION ONLY: the manager of a building made from a lead is the LEAD'S OWNER, also when the
// person converting it is a MEMBER who is only assigned to that lead.
//
// Null for everybody else (including a MEMBER converting their own lead), so the ordinary resolver
// decides. `ownerId` is read off the lead row, never off a request, and is still re-checked here:
// an owner who has since been deactivated cannot be given a building.
export async function resolveConvertedLeadOwner(
  db: UserReader, user: SessionUser, ownerId: string, teamId: string,
): Promise<AssignableOwner | null> {
  if (user.role !== "MEMBER" || ownerId === user.id) return null;
  const companyId = requireCompany(user);
  // The converter reached the lead through leadScopeWhere, so the lead is on their team.
  if (teamId !== requireTeam(user)) throw new ForbiddenError("owner is not assignable");
  const owner = await loadOwnable(db, ownerId);
  if (owner.companyId !== companyId) throw new ForbiddenError("owner is not assignable");
  return { ownerId: owner.id, teamId };
}

// LEAD-ONLY: the super admin may own a LEAD, and nothing else.
//
// WHY A SEPARATE FUNCTION INSTEAD OF A WIDER OWNABLE_ROLES. OWNABLE_ROLES is shared by Accounts
// (accountManagerId) and Tasks. Adding SUPER_ADMIN to it would make the owner assignable as an
// account manager and a task assignee too — roles the rest of the system does not model for a
// teamless user, and which accounts.test.ts correctly forbids. So this wraps
// resolveAssignableOwner with exactly ONE extra branch and leaves the shared allowlist alone.
//
// THE BRANCH IS AS NARROW AS THE PRODUCT DECISION:
//   * the acting user must BE the candidate (`ownerId === user.id`) and be a SUPER_ADMIN. A
//     COMPANY_ADMIN or MEMBER posting the super admin's id never reaches here — it falls through
//     to resolveAssignableOwner and gets the existing treatment for a non-assignable id (ignored
//     for a MEMBER, who always owns its own rows; `a SUPER_ADMIN cannot own records` for an admin).
//   * the ROW is re-read and must be an ACTIVE SUPER_ADMIN in the SAME company as the session, so
//     a stale or forged session cannot carry the branch.
//   * Lead.teamId is NOT NULL and a super admin has no team, so the team must be NAMED and must
//     belong to that same company. Never defaulted: a silent fallback would park the lead in
//     whichever team a later line happened to pick, and `teamId` is the key the whole lead scope
//     turns on.
//
// `teamId` is read ON THIS BRANCH ONLY. For every other actor the argument is dropped before
// resolveAssignableOwner is called, so a forged teamId from a COMPANY_ADMIN or MEMBER still cannot
// move a lead between teams — the team keeps following the validated owner.
export async function resolveLeadOwner(
  db: LeadOwnerReader,
  user: SessionUser,
  ownerId?: string,
  teamId?: string,
): Promise<AssignableOwner> {
  if (user.role === "SUPER_ADMIN" && ownerId && ownerId === user.id) {
    const companyId = requireCompany(user);
    const self = await db.user.findUnique({
      where: { id: ownerId },
      select: { id: true, role: true, status: true, companyId: true },
    });
    // Same one-message rule as loadOwnable: "not assignable" covers missing, wrong role and
    // wrong company alike.
    if (!self) throw new ForbiddenError("owner is not assignable");
    if (self.status !== "ACTIVE") throw new ForbiddenError("owner is not active");
    if (self.role !== "SUPER_ADMIN" || self.companyId !== companyId) {
      throw new ForbiddenError("owner is not assignable");
    }
    if (!teamId) throw new ForbiddenError("a super admin owning a lead must name the team");
    const team = await db.team.findUnique({ where: { id: teamId }, select: { id: true, companyId: true } });
    if (!team || team.companyId !== companyId) throw new ForbiddenError("team is not in your company");
    return { ownerId: self.id, teamId: team.id };
  }
  return resolveAssignableOwner(db, user, ownerId);
}

// One primary-key lookup, three fail-closed checks. Notably this is what stops a SUPER_ADMIN, an
// ONBOARDING user or a PARTNER_VIEWER from ever becoming an owner: none of those roles is in
// OWNABLE_ROLES, so none can be named — a super admin and an onboarding user have no team for the
// row to belong to, and a partner login must never appear in a team's book. (OWNABLE_ROLES is
// unchanged by the ONBOARDING work: it was already an allowlist of two, so the new role is excluded
// by construction. The pickers are consistent — users.ts TEAM_ROLES is the same pair.)
//
// ONE SANCTIONED EXCEPTION, and it does NOT live here: resolveLeadOwner above lets a SUPER_ADMIN
// name ITSELF as the owner of a LEAD, with an explicit team. That branch never calls this
// function, precisely so OWNABLE_ROLES keeps meaning "who may manage an account or hold a task".
async function loadOwnable(db: UserReader, ownerId: string) {
  const row = await db.user.findUnique({
    where: { id: ownerId },
    select: { id: true, role: true, status: true, companyId: true, teamId: true },
  });
  // ForbiddenError, not NotFoundError: "that id is not assignable" is the same answer whether
  // the user does not exist, is deactivated or is the wrong role, and the caller has no
  // business learning which.
  if (!row) throw new ForbiddenError("owner is not assignable");
  if (row.status !== "ACTIVE") throw new ForbiddenError("owner is not active");
  if (!OWNABLE_ROLES.includes(row.role)) throw new ForbiddenError(`a ${row.role} cannot own records`);
  return row;
}
