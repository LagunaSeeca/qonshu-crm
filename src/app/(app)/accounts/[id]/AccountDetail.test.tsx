import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen } from "@testing-library/react";
// `redirect`/`notFound` are stubbed too because page.tsx (exercised at the bottom of this file)
// imports them; vitest throws on an ESM mock that is missing an imported name.
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: () => {}, refresh: () => {} }),
  redirect: () => { throw new Error("redirected"); },
  notFound: () => { throw new Error("notFound"); },
}));
import { AccountDetail } from "./AccountDetail";

const base = {
  account: { id: "a1", name: "Partner Co", status: "ACTIVE", website: "", industry: "SaaS", accountManagerId: "u", primaryContactName: "Jane", primaryContactEmail: "", primaryContactPhone: "", externalPartnerKey: null, partnerLinkPending: false },
  members: [{ id: "u", name: "M1" }],
  activities: [{ id: "ac1", kind: "MEETING", body: "kickoff call", outcome: null, occurredAt: new Date().toISOString(), authorId: "u" }],
  tasks: [{ id: "t1", title: "send deck", dueDate: null, done: false }],
  asks: [{ id: "k1", title: "need API key", detail: null, status: "OPEN", createdAt: new Date().toISOString(), resolvedAt: null }],
  attachments: [{ id: "f1", filename: "msa.pdf", size: 10, mime: "application/pdf" }],
};

// AccountDetail renders sibling components (AccountFields, Analytics, …) that fetch their own
// data on mount — every panel stays in the DOM. Unmocked, those calls just reject (relative URLs
// can't be parsed outside a browser) and each component already handles that gracefully, which
// is why these tests need no fetch mock at all. This spy exists only to prove that AccountDetail
// itself no longer reaches for /api/partners: that endpoint is SUPER_ADMIN-only now, so a
// COMPANY_ADMIN loading this page would just get a 403.
function fetchSpy() {
  return vi.fn((input: string | URL | Request) => Promise.reject(new Error(`not mocked: ${String(input)}`)));
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("AccountDetail", () => {
  it("renders account, activity, task, ask, attachment", () => {
    render(<AccountDetail {...base} />);
    expect(screen.getByText("Partner Co")).toBeInTheDocument();
    expect(screen.getByText("kickoff call")).toBeInTheDocument();
    expect(screen.getByText("send deck")).toBeInTheDocument();
    expect(screen.getByText("need API key")).toBeInTheDocument();
    expect(screen.getByText("msa.pdf")).toBeInTheDocument();
  });

  it("shows the linked partner READ-ONLY — no editable control, no picker", () => {
    render(<AccountDetail {...base} account={{ ...base.account, externalPartnerKey: "Komplex B" }} />);
    expect(screen.getByText("Analytics partner link")).toBeInTheDocument();
    expect(screen.getByText("Komplex B")).toBeInTheDocument();
    expect(screen.getByText(/confirmed by the owner/i)).toBeInTheDocument();
    // The name must not be inside any form control a company user could change.
    const editable = screen
      .queryAllByRole("textbox")
      .concat(screen.queryAllByRole("combobox"))
      .filter((el) => (el as HTMLInputElement).value === "Komplex B");
    expect(editable).toEqual([]);
  });

  it("shows a clear 'not linked yet' state when the account has no partner", () => {
    render(<AccountDetail {...base} />);
    expect(screen.getByText("Not linked yet")).toBeInTheDocument();
  });

  // A PENDING link must not read as a link. The key is in the row from the moment the building is
  // named, but it authorizes nothing until an admin confirms it on /partner-links — showing the
  // complex name here would make an empty Analytics tab look like a bug instead of a gate.
  it("reports a PENDING link as awaiting confirmation, and never prints the proposed complex", () => {
    render(
      <AccountDetail
        {...base}
        account={{ ...base.account, externalPartnerKey: null, partnerLinkPending: true }}
      />,
    );
    expect(screen.getByText(/awaiting owner confirmation/i)).toBeInTheDocument();
    expect(screen.queryByText("Not linked yet")).not.toBeInTheDocument();
  });

  it("never calls the SUPER_ADMIN-only /api/partners endpoint", () => {
    const spy = fetchSpy();
    vi.stubGlobal("fetch", spy);
    render(<AccountDetail {...base} account={{ ...base.account, externalPartnerKey: "Komplex B" }} />);
    const partnerCalls = spy.mock.calls.filter(([input]) => String(input).includes("/api/partners"));
    expect(partnerCalls).toEqual([]);
  });
});

// ================================ THE PRIVACY RULES, AS TESTS ===================================
//
// Two layers, tested separately because only one of them is enforcement:
//
//   1. page.tsx (below, "AccountDetailPage data fetching") — what the server READS. Anything read
//      in a server component is serialized into the RSC payload and reaches the browser even if no
//      component renders it, so the fetch guards are the real control. These tests assert on the
//      service functions NOT BEING CALLED, and on the props the page produces.
//   2. AccountDetail (below, "AccountDetail capability gating") — what is RENDERED. This is
//      usability, not security: it keeps a viewer from being shown a tab whose data is absent.
//
// The role that motivates all of it is ONBOARDING: teamless activation staff who hold
// `manage_onboarding` but NOT `edit_accounts` and NOT `view_financials`.

const onboardingProps = {
  canEdit: false,
  canViewFinancials: false,
  canManageOnboarding: true,
  canManageAssignments: false,
  canViewSettlements: false,
  canSeeUsageAnalytics: false,
  canManagePartnerAccess: false,
  activities: [],
  tasks: [],
  asks: [],
  attachments: [],
  onboarding: {
    steps: [
      {
        id: "s1",
        templateKey: "SMS",
        title: "Send the residents an SMS",
        position: 1,
        done: false,
        applicable: true,
        completedAt: null,
        completedByName: null,
        assigneeId: null,
        assigneeName: null,
        dueDate: null,
        note: null,
        isCustom: false,
      },
    ],
    assignees: [{ id: "u", name: "M1" }],
    takesOnlinePayments: null,
  },
  assignedStaff: [{ userId: "ob1", name: "Activation Anna", role: "ONBOARDING" }],
};

function tabNames() {
  return screen.getAllByRole("tab").map((el) => el.textContent?.trim());
}

describe("AccountDetail capability gating", () => {
  it("gives an ONBOARDING-shaped viewer only Onboarding and Objects — no sales or money tabs", () => {
    render(<AccountDetail {...base} {...onboardingProps} />);
    expect(tabNames()).toEqual(["Onboarding", "Objects"]);
    for (const gone of ["Activity", "Tasks", "Asks", "Files", "Settlement", "Service fees", "Analytics"]) {
      expect(screen.queryByRole("tab", { name: gone })).not.toBeInTheDocument();
    }
    // Not merely hidden — the panels are not in the DOM at all.
    expect(screen.queryByText("Activity Timeline")).not.toBeInTheDocument();
    expect(screen.queryByText("No tasks yet")).not.toBeInTheDocument();
    expect(screen.queryByText("No asks yet")).not.toBeInTheDocument();
    expect(screen.queryByText("No files yet")).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/upload attachment/i)).not.toBeInTheDocument();
  });

  it("lands an ONBOARDING-shaped viewer on the Onboarding tab, not on a missing first tab", () => {
    render(<AccountDetail {...base} {...onboardingProps} />);
    expect(screen.getByRole("tab", { name: "Onboarding" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByText("Send the residents an SMS")).toBeInTheDocument();
  });

  it("keeps Activity selected by default for a sales viewer", () => {
    render(<AccountDetail {...base} canManageOnboarding />);
    expect(screen.getByRole("tab", { name: "Activity" })).toHaveAttribute("aria-selected", "true");
  });

  it("drops the Files and Service fees tabs for a viewer without view_financials", () => {
    render(<AccountDetail {...base} canViewFinancials={false} />);
    expect(screen.queryByRole("tab", { name: "Files" })).not.toBeInTheDocument();
    expect(screen.queryByRole("tab", { name: "Service fees" })).not.toBeInTheDocument();
    expect(screen.queryByRole("tab", { name: "Activity" })).toBeInTheDocument();
  });

  it("renders the header and contacts READ-ONLY without edit_accounts", () => {
    render(<AccountDetail {...base} {...onboardingProps} />);
    expect(screen.getByLabelText(/building name/i)).toHaveAttribute("readonly");
    expect(screen.getByLabelText("Name")).toHaveAttribute("readonly");
    expect(screen.getByLabelText("Email")).toHaveAttribute("readonly");
    expect(screen.getByLabelText("Phone")).toHaveAttribute("readonly");
    expect(screen.queryByRole("button", { name: /save changes/i })).not.toBeInTheDocument();
  });

  // `candidates` is the Assignments card's authorization signal: undefined => read-only.
  // `candidates={x ?? []}` would have handed a read-only viewer the grant/revoke controls.
  it("shows the Assigned staff card READ-ONLY when no candidate list was passed", () => {
    render(<AccountDetail {...base} {...onboardingProps} />);
    expect(screen.getByText("Assigned staff")).toBeInTheDocument();
    expect(screen.getByText("Activation Anna")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /remove activation anna/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /grant access/i })).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Person to assign")).not.toBeInTheDocument();
  });

  it("shows the grant control when a candidate list IS passed", () => {
    render(
      <AccountDetail
        {...base}
        {...onboardingProps}
        canManageAssignments
        assignmentCandidates={[{ id: "u2", name: "Bea", role: "MEMBER" }]}
      />,
    );
    expect(screen.getByRole("button", { name: /grant access/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /remove activation anna/i })).toBeInTheDocument();
  });

  it("hides the Assigned staff card entirely without manage_onboarding", () => {
    render(<AccountDetail {...base} />);
    expect(screen.queryByText("Assigned staff")).not.toBeInTheDocument();
  });
});

// ====================== page.tsx: WHAT IS NOT FETCHED IS THE ENFORCEMENT ========================
//
// Hiding a tab hides nothing. page.tsx is a server component, so every row it awaits is serialized
// into the RSC payload that ships to the browser, whether or not a component renders it. These
// tests therefore assert on the service functions NOT BEING CALLED — that is the control — and on
// the props the page hands down.
import AccountDetailPage from "./page";
import type { Role } from "@prisma/client";

const svc = vi.hoisted(() => ({
  getAccount: vi.fn(),
  listPartnerLogins: vi.fn(),
  listAccountActivities: vi.fn(),
  listAccountTasks: vi.fn(),
  listAsks: vi.fn(),
  listAccountAttachments: vi.fn(),
  listOnboardingSteps: vi.fn(),
  listOnboardingAssignees: vi.fn(),
  listAccountAssignees: vi.fn(),
  listAssignmentCandidates: vi.fn(),
}));
const session = vi.hoisted(() => ({ user: null as unknown }));

vi.mock("@/lib/auth/session", () => ({ getSessionUser: () => Promise.resolve(session.user) }));
vi.mock("@/db/client", () => ({ prisma: { user: { findMany: () => Promise.resolve([]) } } }));
vi.mock("@/lib/tenant/accounts", () => ({
  getAccount: svc.getAccount,
  getAccountForView: svc.getAccount,
  listPartnerLogins: svc.listPartnerLogins,
}));
vi.mock("@/lib/tenant/account-activities", () => ({ listAccountActivities: svc.listAccountActivities }));
vi.mock("@/lib/tenant/account-tasks", () => ({ listAccountTasks: svc.listAccountTasks }));
vi.mock("@/lib/tenant/account-asks", () => ({ listAsks: svc.listAsks }));
vi.mock("@/lib/tenant/account-attachments", () => ({ listAccountAttachments: svc.listAccountAttachments }));
vi.mock("@/lib/tenant/onboarding", () => ({
  listOnboardingSteps: svc.listOnboardingSteps,
  listOnboardingAssignees: svc.listOnboardingAssignees,
}));
vi.mock("@/lib/tenant/account-assignments", () => ({
  listAccountAssignees: svc.listAccountAssignees,
  listAssignmentCandidates: svc.listAssignmentCandidates,
}));
vi.mock("../../_lib/pickers", () => ({
  loadTeams: () => Promise.resolve([]),
  loadOwnerOptions: () => Promise.resolve([]),
}));

const ACCOUNT_ROW = {
  id: "a1",
  companyId: "c1",
  teamId: "t1",
  name: "Partner Co",
  status: "ACTIVE",
  website: null,
  industry: null,
  accountManagerId: null,
  primaryContactName: "Jane",
  primaryContactEmail: null,
  primaryContactPhone: null,
  // Prisma hands back a Decimal; only `.toFixed(2)` is used.
  monthlyServiceFee: { toFixed: () => "1234.50" },
  externalPartnerKey: null,
  partnerLinkConfirmedAt: null,
  takesOnlinePayments: null,
};

async function loadPage(role: Role) {
  for (const fn of Object.values(svc)) fn.mockReset();
  session.user = { id: "me", companyId: "c1", teamId: "t1", role };
  svc.getAccount.mockResolvedValue(ACCOUNT_ROW);
  svc.listPartnerLogins.mockResolvedValue([]);
  svc.listAccountActivities.mockResolvedValue([]);
  svc.listAccountTasks.mockResolvedValue([]);
  svc.listAsks.mockResolvedValue([]);
  svc.listAccountAttachments.mockResolvedValue([]);
  svc.listOnboardingSteps.mockResolvedValue([]);
  svc.listOnboardingAssignees.mockResolvedValue([]);
  svc.listAccountAssignees.mockResolvedValue([]);
  svc.listAssignmentCandidates.mockResolvedValue([{ id: "u2", name: "Bea", role: "MEMBER" }]);
  const el = await AccountDetailPage({ params: Promise.resolve({ id: "a1" }) });
  return (el as { props: Record<string, unknown> }).props;
}

describe("AccountDetailPage data fetching", () => {
  it("an ONBOARDING viewer: the sales record, attachments and partner logins are NEVER READ", async () => {
    const props = await loadPage("ONBOARDING");

    expect(svc.listAccountActivities).not.toHaveBeenCalled();
    expect(svc.listAccountTasks).not.toHaveBeenCalled();
    expect(svc.listAsks).not.toHaveBeenCalled();
    expect(svc.listAccountAttachments).not.toHaveBeenCalled();
    expect(svc.listPartnerLogins).not.toHaveBeenCalled();
    expect(svc.listAssignmentCandidates).not.toHaveBeenCalled();

    // The checklist and the staff list — the two things this role is here for — ARE read.
    expect(svc.listOnboardingSteps).toHaveBeenCalledOnce();
    expect(svc.listOnboardingAssignees).toHaveBeenCalledOnce();
    expect(svc.listAccountAssignees).toHaveBeenCalledOnce();

    expect(props.canEdit).toBe(false);
    expect(props.canViewFinancials).toBe(false);
    expect(props.canManageOnboarding).toBe(true);
    expect(props.canManageAssignments).toBe(false);
    expect(props.onboarding).toBeDefined();
  });

  it("an ONBOARDING viewer: monthlyServiceFee is null in the payload, not merely unrendered", async () => {
    const props = await loadPage("ONBOARDING");
    expect((props.account as { monthlyServiceFee: string | null }).monthlyServiceFee).toBeNull();
  });

  it("a MEMBER keeps the service fee and the sales record", async () => {
    const props = await loadPage("MEMBER");
    expect((props.account as { monthlyServiceFee: string | null }).monthlyServiceFee).toBe("1234.50");
    expect(svc.listAccountActivities).toHaveBeenCalledOnce();
    expect(svc.listAccountAttachments).toHaveBeenCalledOnce();
    expect(props.canEdit).toBe(true);
    expect(props.canViewFinancials).toBe(true);
    // Not an admin, so the building representatives' email addresses are not read…
    expect(svc.listPartnerLogins).not.toHaveBeenCalled();
    // …and a member may not grant building access, so `candidates` must be ABSENT, not `[]`.
    expect(svc.listAssignmentCandidates).not.toHaveBeenCalled();
    expect(props.assignmentCandidates).toBeUndefined();
  });

  it("a COMPANY_ADMIN gets the candidate list and the partner logins", async () => {
    const props = await loadPage("COMPANY_ADMIN");
    expect(svc.listPartnerLogins).toHaveBeenCalledOnce();
    expect(props.canManageAssignments).toBe(true);
    expect(props.assignmentCandidates).toEqual([{ id: "u2", name: "Bea", role: "MEMBER" }]);
  });

  // PARTNER_VIEWER holds view_financials but NOT manage_onboarding: the checklist is Qonshu's
  // internal record of how an activation is going, and a building's own representative must never
  // see it — nor who Qonshu has staffed on them.
  it("a PARTNER_VIEWER never reads the checklist or the staff list", async () => {
    const props = await loadPage("PARTNER_VIEWER");
    expect(svc.listOnboardingSteps).not.toHaveBeenCalled();
    expect(svc.listAccountAssignees).not.toHaveBeenCalled();
    expect(props.onboarding).toBeUndefined();
    expect(props.assignedStaff).toBeUndefined();
    expect(props.canManageOnboarding).toBe(false);
  });
});
