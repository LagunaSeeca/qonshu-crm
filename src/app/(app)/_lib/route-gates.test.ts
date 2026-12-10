import { describe, it, expect } from "vitest";
import {
  isPathAllowed,
  redirectForRole,
  routeGateFor,
  ONBOARDING_ALLOWED_PREFIXES,
  PARTNER_ALLOWED_PREFIXES,
} from "./route-gates";

// The layout's gate, tested as the pure function it is. Rendering (app)/layout.tsx would need a
// session, a request-scoped header store and a database; the DECISION needs none of them.

describe("isPathAllowed", () => {
  it("matches a prefix exactly and at a / boundary", () => {
    expect(isPathAllowed("/accounts", ["/accounts"])).toBe(true);
    expect(isPathAllowed("/accounts/abc123", ["/accounts"])).toBe(true);
    expect(isPathAllowed("/accounts/abc123/edit", ["/accounts"])).toBe(true);
  });

  it("does NOT match a route that merely starts with the same letters", () => {
    // The bug a bare startsWith would introduce: a future /accounts-admin page would be reachable
    // by every role allowed /accounts.
    expect(isPathAllowed("/accounts-admin", ["/accounts"])).toBe(false);
    expect(isPathAllowed("/onboarding-settings", ["/onboarding"])).toBe(false);
  });

  it("refuses an empty pathname — a route missing from the middleware matcher must fail closed", () => {
    expect(isPathAllowed("", ONBOARDING_ALLOWED_PREFIXES)).toBe(false);
    expect(isPathAllowed("", PARTNER_ALLOWED_PREFIXES)).toBe(false);
  });
});

describe("redirectForRole", () => {
  it("SUPPORT reaches buildings, onboarding, analytics and its profile, and lands on /accounts", () => {
    for (const path of ["/accounts", "/accounts/acc_1", "/onboarding", "/analytics", "/profile"]) {
      expect(redirectForRole("SUPPORT", path)).toBeNull();
    }
    for (const path of ["/dashboard", "/work", "/crm", "/crm/lead_1", "/reports", "/okrs", "/settlements", "/service-fees", "/users", "/teams", "/partner-links", ""]) {
      expect(redirectForRole("SUPPORT", path)).toBe("/accounts");
    }
  });

  it("lets the unrestricted roles through everywhere", () => {
    for (const role of ["SUPER_ADMIN", "COMPANY_ADMIN", "MEMBER"] as const) {
      expect(routeGateFor(role)).toBeNull();
      for (const path of ["/dashboard", "/crm", "/accounts", "/onboarding", "/reports", ""]) {
        expect(redirectForRole(role, path)).toBeNull();
      }
    }
  });

  it("ONBOARDING reaches /onboarding, /accounts and /profile, and their sub-routes", () => {
    for (const path of [
      "/onboarding",
      "/onboarding?status=mine",
      "/accounts",
      "/accounts/acc_1",
      "/profile",
    ]) {
      // The query string never reaches here (middleware sets nextUrl.pathname), but a stray one
      // must not turn an allowed page into a bounce either.
      expect(redirectForRole("ONBOARDING", path.split("?")[0])).toBeNull();
    }
  });

  it("ONBOARDING is bounced to /onboarding from every page that would THROW for it", () => {
    // Each of these resolves its scope through leadScopeWhere or view_financials, both of which
    // raise ForbiddenError for this role — i.e. an uncaught 500, not a 403, without this gate.
    for (const path of ["/dashboard", "/work", "/crm", "/crm/lead_1", "/reports", "/service-fees", "/analytics", "/users", "/teams", "/settlements", "/partner-links"]) {
      expect(redirectForRole("ONBOARDING", path)).toBe("/onboarding");
    }
  });

  it("the landing page is itself allowed, so the redirect cannot loop", () => {
    expect(redirectForRole("ONBOARDING", "/onboarding")).toBeNull();
    expect(redirectForRole("PARTNER_VIEWER", "/analytics")).toBeNull();
  });

  it("an absent x-pathname header bounces instead of letting the request through", () => {
    // Fail-closed direction. It also means /onboarding MUST be in the middleware matcher: without
    // it the header is empty and this bounce becomes an infinite loop (see src/middleware.ts).
    expect(redirectForRole("ONBOARDING", "")).toBe("/onboarding");
    expect(redirectForRole("PARTNER_VIEWER", "")).toBe("/analytics");
  });

  it("PARTNER_VIEWER is unchanged: analytics, settlements, service fees, profile — nothing else", () => {
    for (const path of ["/analytics", "/settlements", "/service-fees", "/profile"]) {
      expect(redirectForRole("PARTNER_VIEWER", path)).toBeNull();
    }
    for (const path of ["/dashboard", "/accounts", "/accounts/acc_1", "/crm", "/onboarding", "/users"]) {
      expect(redirectForRole("PARTNER_VIEWER", path)).toBe("/analytics");
    }
  });

  it("the two allow-lists are disjoint where it matters: neither role can reach the other's home", () => {
    expect(redirectForRole("PARTNER_VIEWER", "/onboarding")).toBe("/analytics");
    expect(redirectForRole("ONBOARDING", "/analytics")).toBe("/onboarding");
  });
  it("/work bounces both restricted roles and lets the tenant roles through", () => {
    expect(redirectForRole("PARTNER_VIEWER", "/work")).toBe("/analytics");
    expect(redirectForRole("ONBOARDING", "/work")).toBe("/onboarding");
    expect(redirectForRole("ONBOARDING", "/work/anything")).toBe("/onboarding");
    for (const role of ["SUPER_ADMIN", "COMPANY_ADMIN", "MEMBER"] as const) {
      expect(redirectForRole(role, "/work")).toBeNull();
    }
  });
});
