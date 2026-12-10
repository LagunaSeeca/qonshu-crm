import type { Role } from "@prisma/client";

// ROUTE GATING FOR THE ROLES THAT ONLY GET A SLICE OF THE TENANT APP.
//
// WHY A SEPARATE MODULE. (app)/layout.tsx is a Next.js layout: its job is to await the session and
// the `x-pathname` header, so the DECISION it makes cannot be exercised without rendering a server
// component. The decision is pure — (role, pathname) -> allowed? — so it lives here and is unit
// tested directly (see route-gates.test.ts). The layout keeps only the plumbing.
//
// WHY PREFIXES AND NOT AN EXACT LIST. Both roles need sub-routes they do not enumerate:
// /accounts/<id> for an onboarding user, /settlements/<id> for a partner. A prefix match with an
// explicit `/` boundary is what allows those WITHOUT also allowing a route whose name merely starts
// with an allowed one — "/accounts-admin" must not pass because "/accounts" does.
//
// FAIL CLOSED: an EMPTY pathname matches nothing and is therefore refused. The header is set by
// src/middleware.ts, and a route missing from that matcher arrives here with no header at all —
// which is why EVERY prefix below must also appear in the middleware matcher, or the role is
// redirected to a landing page it is then redirected away from again, forever. That is a real
// infinite loop, not a theoretical one: /profile was once unreachable for partners for exactly this
// reason.

// Partner logins are read-only and tied to exactly one account — everywhere else in the
// tenant app (CRM, accounts, reports, users…) is off-limits and bounces to /analytics.
// /profile is the one exception: changing their own password is the only write a partner may perform.
// /work (My Work, which hosts the buildings register) is DELIBERATELY ABSENT from both lists below: it is the sales planning register and
// resolves its scope through leadScopeWhere, which throws for both roles. These are allow-lists, so
// omission IS the redirect (partner -> /analytics, onboarding -> /onboarding); route-gates.test.ts
// pins it, and /work must stay in the middleware matcher or the gate never runs for it.
export const PARTNER_ALLOWED_PREFIXES = ["/analytics", "/settlements", "/service-fees", "/profile"] as const;

// Activation staff. /onboarding is the queue of buildings mid-activation (their whole job),
// /accounts is the list of the buildings they are ASSIGNED to plus each one's detail page, and
// /profile is their own password.
//
// EVERYTHING ELSE WOULD BE A 500, NOT A 403: /dashboard, /work, /crm and /reports all resolve their
// scope through leadScopeWhere, which THROWS for this role (scope.ts), and /service-fees requires
// view_financials. An uncaught ForbiddenError in a server component is an error page, so the gate
// has to turn those into a redirect BEFORE the page runs rather than letting the service refuse.
export const ONBOARDING_ALLOWED_PREFIXES = ["/onboarding", "/accounts", "/profile"] as const;

// Support staff: every live building, its usage analytics and its checklist. No CRM, dashboard, My
// Work, reports or OKRs (their scopes throw for this role), and nothing about payments.
export const SUPPORT_ALLOWED_PREFIXES = ["/accounts", "/onboarding", "/analytics", "/profile"] as const;

/** Exact match, or a match up to a `/` boundary. "" matches nothing. */
export function isPathAllowed(pathname: string, prefixes: readonly string[]): boolean {
  if (!pathname) return false;
  return prefixes.some((p) => pathname === p || pathname.startsWith(`${p}/`));
}

export type RouteGate = { prefixes: readonly string[]; landing: string };

// The gate for a role, or null for a role that reaches the whole tenant app. Keyed off the role so
// adding a restricted role is one entry rather than another `if` in the layout.
const GATES: Partial<Record<Role, RouteGate>> = {
  PARTNER_VIEWER: { prefixes: PARTNER_ALLOWED_PREFIXES, landing: "/analytics" },
  ONBOARDING: { prefixes: ONBOARDING_ALLOWED_PREFIXES, landing: "/onboarding" },
  SUPPORT: { prefixes: SUPPORT_ALLOWED_PREFIXES, landing: "/accounts" },
};

export function routeGateFor(role: Role): RouteGate | null {
  return GATES[role] ?? null;
}

/**
 * Where this role must be redirected to for this pathname, or null to let the request through.
 * The landing page is ALWAYS inside its own allow-list, so the redirect it returns can never
 * produce a second redirect.
 */
export function redirectForRole(role: Role, pathname: string): string | null {
  const gate = routeGateFor(role);
  if (!gate) return null;
  if (isPathAllowed(pathname, gate.prefixes)) return null;
  return gate.landing;
}
