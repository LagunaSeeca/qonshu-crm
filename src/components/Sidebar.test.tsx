import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import { Sidebar } from "./Sidebar";

describe("Sidebar", () => {
  it("shows Users link for admins only", () => {
    const { rerender } = render(<Sidebar role="MEMBER" />);
    expect(screen.queryByText("Users")).toBeNull();
    rerender(<Sidebar role="COMPANY_ADMIN" />);
    expect(screen.getByText("Users")).toBeInTheDocument();
  });

  it("shows Teams and Partner links for SUPER_ADMIN, and Users too", () => {
    render(<Sidebar role="SUPER_ADMIN" />);
    expect(screen.getByText("Teams")).toBeInTheDocument();
    expect(screen.getByText("Partner links")).toBeInTheDocument();
    expect(screen.getByText("Users")).toBeInTheDocument();
    expect(screen.queryByText("Companies")).toBeNull();
  });

  // CHANGED (security review finding F1): a team admin confirms the pending partner links their
  // own team staked, so the page — and this nav entry — is theirs too. Teams stays owner-only, and
  // so does the direct-assign card on that page, which the page itself decides.
  it("COMPANY_ADMIN sees Users and Partner links, but not Teams", () => {
    render(<Sidebar role="COMPANY_ADMIN" />);
    expect(screen.getByText("Users")).toBeInTheDocument();
    expect(screen.getByText("Partner links")).toBeInTheDocument();
    expect(screen.queryByText("Teams")).toBeNull();
  });

  it("MEMBER sees neither Users nor Partner links — approving is an admin act", () => {
    render(<Sidebar role="MEMBER" />);
    expect(screen.queryByText("Users")).toBeNull();
    expect(screen.queryByText("Partner links")).toBeNull();
  });

  it("labels COMPANY_ADMIN as Team Admin and shows the team name in the footer", () => {
    render(<Sidebar role="COMPANY_ADMIN" companyName="Acme Co" teamName="Baku Sales" />);
    expect(screen.getByText("Team Admin")).toBeInTheDocument();
    expect(screen.getByText("Baku Sales")).toBeInTheDocument();
    expect(screen.queryByText("Acme Co")).toBeNull();
  });

  it("PARTNER_VIEWER sees only Analytics, Settlements, Service fees", () => {
    render(<Sidebar role="PARTNER_VIEWER" />);
    expect(screen.getByText("Analytics")).toBeInTheDocument();
    expect(screen.getByText("Settlements")).toBeInTheDocument();
    expect(screen.getByText("Service fees")).toBeInTheDocument();
    expect(screen.queryByText("Dashboard")).toBeNull();
    expect(screen.queryByText("My Work")).toBeNull();
    expect(screen.queryByText("Sales CRM")).toBeNull();
    expect(screen.queryByText("Accounts")).toBeNull();
    expect(screen.queryByText("Reports")).toBeNull();
    expect(screen.queryByText("Users")).toBeNull();
  });

  it("PARTNER_VIEWER footer shows Partner badge", () => {
    render(<Sidebar role="PARTNER_VIEWER" companyName="Demo Co" />);
    expect(screen.getByText("Partner")).toBeInTheDocument();
  });

  // ---------------------------------------------------------------------------------------------
  // THE ONBOARDING ROLE. The nav is the only place the role's reach is visible to the person using
  // it, and an entry the (app)/layout.tsx gate bounces is worse than a missing one: clicking it
  // silently teleports them back to /onboarding. So these assert the nav against that allow-list.
  // ---------------------------------------------------------------------------------------------

  it("ONBOARDING sees ONLY Onboarding and Accounts", () => {
    render(<Sidebar role="ONBOARDING" />);
    // By role, not by text: "Onboarding" is also the footer badge, so a bare getByText matches two
    // nodes and says nothing about whether the NAV offers the page.
    expect(screen.getByRole("link", { name: "Onboarding" })).toHaveAttribute("href", "/onboarding");
    expect(screen.getByRole("link", { name: "Accounts" })).toHaveAttribute("href", "/accounts");
    expect(screen.getAllByRole("link")).toHaveLength(2);
    // Every one of these would be an uncaught ForbiddenError — a 500, not a 403 — for this role:
    // the first four resolve their scope through leadScopeWhere, /service-fees needs
    // view_financials, /analytics and /settlements are partner/admin money pages.
    for (const label of [
      "Dashboard", "My Work", "Sales CRM", "Reports", "Service fees", "Analytics", "Settlements",
      "Users", "Partner links", "Teams",
    ]) {
      expect(screen.queryByText(label)).toBeNull();
    }
  });

  it("ONBOARDING footer shows an Onboarding badge, not Member", () => {
    render(<Sidebar role="ONBOARDING" companyName="Acme Co" />);
    expect(screen.getByText("Onboarding", { selector: "span" })).toBeInTheDocument();
    expect(screen.queryByText("Member")).toBeNull();
  });

  it("MEMBER, COMPANY_ADMIN and SUPER_ADMIN all gain the Onboarding queue entry", () => {
    // manage_onboarding = ONBOARDING | MEMBER | COMPANY_ADMIN | SUPER_ADMIN: the manager who closed
    // the building chases its activation, and an admin has to see where it is stuck.
    const { rerender } = render(<Sidebar role="MEMBER" />);
    expect(screen.getByText("Onboarding")).toBeInTheDocument();
    rerender(<Sidebar role="COMPANY_ADMIN" />);
    expect(screen.getByText("Onboarding")).toBeInTheDocument();
    rerender(<Sidebar role="SUPER_ADMIN" />);
    expect(screen.getByText("Onboarding")).toBeInTheDocument();
  });

  it("PARTNER_VIEWER never sees the Onboarding queue — the checklist is internal", () => {
    render(<Sidebar role="PARTNER_VIEWER" />);
    expect(screen.queryByText("Onboarding")).toBeNull();
  });

  it("a MEMBER still gets no Settlements entry — adding Onboarding did not widen that filter", () => {
    render(<Sidebar role="MEMBER" />);
    expect(screen.queryByText("Settlements")).toBeNull();
    expect(screen.getByText("Service fees")).toBeInTheDocument();
  });
  it("Prospects is offered to the tenant roles, and never to PARTNER_VIEWER or ONBOARDING", () => {
    for (const role of ["MEMBER", "COMPANY_ADMIN", "SUPER_ADMIN"] as const) {
      const { unmount } = render(<Sidebar role={role} />);
      expect(screen.getByRole("link", { name: "Prospects" })).toHaveAttribute("href", "/prospects");
      unmount();
    }
    for (const role of ["PARTNER_VIEWER", "ONBOARDING"] as const) {
      const { unmount } = render(<Sidebar role={role} />);
      expect(screen.queryByText("Prospects")).toBeNull();
      unmount();
    }
  });
});
