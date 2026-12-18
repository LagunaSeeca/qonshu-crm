import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {} }) }));
import { UpcomingMeetings, type UpcomingMeetingRow, type UpcomingMeetingsData } from "./UpcomingMeetings";
import { DashboardView, type DashboardStats } from "./DashboardView";

// 2026-12-01 08:00 Baku (UTC+4) = 04:00Z
const now = new Date("2026-12-01T04:00:00Z");
const row = (o: Partial<UpcomingMeetingRow> & { id: string }): UpcomingMeetingRow => ({
  title: "Meeting",
  startAt: null,
  dueDate: null,
  parentType: "LEAD",
  parentId: "p1",
  parentTitle: "Tower 5",
  ...o,
});
const data = (o: Partial<UpcomingMeetingsData>): UpcomingMeetingsData => ({
  meetings: [],
  overdue: 0,
  hasLeads: true,
  showOwner: false,
  now,
  ...o,
});

describe("UpcomingMeetings", () => {
  it("groups by Baku day and stacks a shared window under one time label", () => {
    const meetings = [
      row({ id: "a", title: "Site visit", startAt: new Date("2026-12-01T06:00:00Z"), dueDate: new Date("2026-12-01T08:00:00Z"), parentType: "ACCOUNT", parentId: "acc1" }),
      row({ id: "b", title: "Demo", startAt: new Date("2026-12-01T06:00:00Z"), dueDate: new Date("2026-12-01T08:00:00Z"), parentId: "lead1" }),
      row({ id: "c", title: "Call", startAt: new Date("2026-12-02T10:00:00Z"), dueDate: new Date("2026-12-02T10:00:00Z") }),
    ];
    render(<UpcomingMeetings data={data({ meetings })} />);
    expect(screen.getByText(/^Today/)).toBeInTheDocument();
    expect(screen.getByText(/^Tomorrow/)).toBeInTheDocument();
    expect(screen.getAllByText("10:00-12:00")).toHaveLength(1);
    expect(screen.getByText("14:00")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Site visit/ })).toHaveAttribute("href", "/accounts/acc1");
    expect(screen.getByRole("link", { name: /Demo/ })).toHaveAttribute("href", "/crm/lead1");
    expect(screen.getByText("Next 7 days · Baku time")).toBeInTheDocument();
  });

  it("shows overflow, overdue line, and owner only when allowed", () => {
    const meetings = Array.from({ length: 8 }, (_, i) =>
      row({ id: `m${i}`, title: `M${i}`, startAt: new Date(`2026-12-01T0${i}:30:00Z`), dueDate: new Date(`2026-12-01T0${i}:45:00Z`), ownerName: "Aysel M." }),
    );
    const { rerender } = render(<UpcomingMeetings data={data({ meetings, overdue: 3, showOwner: true })} />);
    expect(screen.getByText("+ 2 more this week")).toBeInTheDocument();
    expect(screen.getByText(/3 overdue meetings/).closest("a")).toHaveAttribute("href", "/work?view=tasks&range=all&status=open");
    expect(screen.getAllByText("Aysel M.").length).toBeGreaterThan(0);
    rerender(<UpcomingMeetings data={data({ meetings, showOwner: false })} />);
    expect(screen.queryByText("Aysel M.")).not.toBeInTheDocument();
  });

  it("links 'more' and 'view all' to the exact seven days the panel covers, in Baku dates", () => {
    const meetings = Array.from({ length: 8 }, (_, i) => row({ id: `m${i}`, title: `M${i}`, startAt: new Date(`2026-12-01T0${i}:30:00Z`) }));
    render(<UpcomingMeetings data={data({ meetings, now: new Date("2026-12-09T21:00:00Z") })} />);
    // 21:00Z is already 10 Dec in Baku, so the window is 10 Dec to 17 Dec.
    const href = "/work?view=tasks&range=custom&from=2026-12-10&to=2026-12-17";
    expect(screen.getByText("+ 2 more this week")).toHaveAttribute("href", href);
    expect(screen.getByRole("link", { name: "View all in My Work" })).toHaveAttribute("href", href);
  });

  it("renders a NONE-parent row muted and unlinked", () => {
    const meetings = [row({ id: "n", title: "Coffee chat", parentType: "NONE", parentId: null, parentTitle: null, startAt: new Date("2026-12-01T06:00:00Z"), dueDate: new Date("2026-12-01T07:00:00Z") })];
    render(<UpcomingMeetings data={data({ meetings })} />);
    expect(screen.getByText("Coffee chat").closest("a")).toBeNull();
  });

  it("empty state explains itself and offers Plan a meeting", () => {
    render(<UpcomingMeetings data={data({})} />);
    expect(screen.getByText("No meetings in the next 7 days")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Plan a meeting" })).toHaveAttribute("href", "/work?plan=1");
    expect(screen.getByRole("link", { name: "Open CRM" })).toHaveAttribute("href", "/crm");
  });

  it("no-leads variant swaps the primary action", () => {
    render(<UpcomingMeetings data={data({ hasLeads: false })} />);
    expect(screen.getByRole("link", { name: "Add your first lead" })).toHaveAttribute("href", "/crm/list#new");
    expect(screen.queryByRole("link", { name: "Plan a meeting" })).not.toBeInTheDocument();
  });

  it("failure shows a Retry link", () => {
    render(<UpcomingMeetings data={data({ failed: true })} />);
    expect(screen.getByText(/Couldn.t load upcoming meetings/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Retry" })).toBeInTheDocument();
  });
});

describe("DashboardView panel gating", () => {
  const stats: DashboardStats = {
    sales: { openLeads: 0, wonInPeriod: 0 },
    activity: { meetingsDone: 0, openTasks: 0, overdueTasks: 0 },
    links: { openLeads: "/crm/list", won: "/crm/list", tasks: "/work" },
    partners: { accounts: 0, activeAccounts: 0, allAccounts: 0, appUsers: 0, activeAppUsers: 0, uniquePayingUsers: 0, engagedUsers: 0, paymentsAmount: 0, appInstalls: 0, installsIos: 0, installsAndroid: 0 },
    finance: { serviceFeesOutstanding: 0 },
  };

  it("is absent when no upcoming prop (PARTNER_VIEWER) and present otherwise", () => {
    const { unmount } = render(<DashboardView initialStats={stats} initialPeriod="MONTH" upcoming={null} />);
    expect(screen.queryByText("Upcoming meetings")).not.toBeInTheDocument();
    unmount();
    render(<DashboardView initialStats={stats} initialPeriod="MONTH" upcoming={data({})} />);
    expect(screen.getByText("Upcoming meetings")).toBeInTheDocument();
  });
});
