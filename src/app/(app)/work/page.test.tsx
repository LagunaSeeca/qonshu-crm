import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, within } from "@testing-library/react";
import { card } from "./fixtures";
import type { WorkBoard } from "@/lib/work-board-types";

// The page is an async server component: it is AWAITED for its element tree and that tree is
// rendered. The reads are mocked (they have their own tests in src/lib/tenant); what is asserted is
// the composition: which view shows which cards, the filters, and what a member sees.
const h = vi.hoisted(() => ({
  user: { id: "u1", name: "Aysel", role: "COMPANY_ADMIN", companyId: "c1", teamId: "t1" } as Record<string, unknown>,
  board: null as unknown,
  getWorkBoard: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  redirect: () => {
    throw new Error("unexpected redirect");
  },
  useRouter: () => ({ push: () => {}, refresh: () => {} }),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/db/client", () => ({ prisma: { prospectAttempt: { findMany: async () => [] } } }));
vi.mock("@/lib/auth/session", () => ({ getSessionUser: async () => h.user }));
vi.mock("@/lib/tenant/work-board", () => ({ getWorkBoard: h.getWorkBoard }));
vi.mock("@/lib/tenant/leads", () => ({ listLeads: async () => [] }));
vi.mock("@/lib/tenant/accounts", () => ({ listAccounts: async () => [] }));
vi.mock("@/lib/tenant/prospect-plans", () => ({ listPlans: async () => [] }));
vi.mock("@/lib/tenant/prospects", () => ({
  listProspects: async () => {
    const past = new Date(Date.now() - 3 * 86400000);
    const mk = (i: number, over: Record<string, unknown> = {}) => ({
      id: `p${i}`, area: "Bayil", areaKey: "bayil", buildingName: `Building ${i}`, address: null,
      contactName: null, phone: null, email: null, notes: null, status: "Planned", attemptCount: 0,
      promotedLeadId: null, promotedAt: null, warnings: [], buildingType: null, street: null,
      floors: null, units: null, sourceUrl: null, dueDate: past, planId: null, planName: null, ...over,
    });
    return [{ areaKey: "bayil", area: "Bayil", prospects: [1, 2, 3, 4, 5, 6].map((i) => mk(i)).concat([mk(7, { promotedLeadId: "L" })]) }];
  },
}));
vi.mock("./buildings/PlanBuildings", () => ({ PlanBuildings: () => null }));
vi.mock("../_lib/pickers", () => ({ loadTeams: async () => [], loadOwnerOptions: async () => [] }));

import WorkPage from "./page";

const PEOPLE = [
  { id: "u1", name: "Aysel Mammadova" },
  { id: "u2", name: "Zakir Aliyev" },
  { id: "u3", name: "Nigar Hasanova" },
];

function board(over: Partial<WorkBoard> = {}): WorkBoard {
  return {
    people: PEOPLE,
    outside: [],
    items: [
      card({ id: "1", title: "Visit Park Azure", personId: "u2", personName: "Zakir Aliyev", type: "MEETING", kind: "MEETING" }),
      card({ id: "2", title: "Send offer", personId: "u2", personName: "Zakir Aliyev", status: "DONE" }),
      card({ id: "3", title: "Draft contract", personId: "u1", personName: "Aysel Mammadova", status: "IN_PROGRESS" }),
      card({ id: "4", title: "Bayil trip", personId: "u1", personName: "Aysel Mammadova", type: "PLAN", kind: null, source: "BUILDING_PLAN", areaName: "Bayil" }),
    ],
    ...over,
  };
}

async function show(sp: Record<string, string> = {}) {
  render(await WorkPage({ searchParams: Promise.resolve(sp) }));
}

beforeEach(() => {
  h.user = { id: "u1", name: "Aysel", role: "COMPANY_ADMIN", companyId: "c1", teamId: "t1" };
  h.getWorkBoard.mockReset();
  h.getWorkBoard.mockResolvedValue(board());
});

describe("My Work board", () => {
  it("opens on the Board with a column per responsible person, this week by default", async () => {
    await show();
    expect(screen.getByRole("link", { name: "Board" })).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("region", { name: "Zakir Aliyev" })).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Aysel Mammadova" })).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Nigar Hasanova" })).not.toBeInTheDocument();
    expect(screen.getByText("1 person with nothing in these dates is not shown.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "This week" })).toHaveAttribute("aria-current", "true");
    // The window is Monday to Monday, seven days, half-open.
    const [, , window] = h.getWorkBoard.mock.calls[0];
    expect(window.to.getTime() - window.from.getTime()).toBe(7 * 86400000);
  });

  it("has both create buttons on the board header", async () => {
    await show();
    expect(screen.getByRole("button", { name: "New plan" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Add task" })).toBeInTheDocument();
  });

  it("filters by person and gives a picked person without work a column of their own", async () => {
    await show({ person: "u3,u2" });
    expect(screen.getByRole("region", { name: "Nigar Hasanova" })).toHaveTextContent("Nothing to do in these dates.");
    expect(screen.queryByRole("region", { name: "Aysel Mammadova" })).not.toBeInTheDocument();
    const chip = screen.getByRole("link", { name: "Zakir Aliyev" });
    expect(chip).toHaveAttribute("aria-current", "true");
    // Clicking a picked person takes them off the list; clicking another adds to it.
    expect(chip).toHaveAttribute("href", "/work?person=u3");
    expect(screen.getByRole("link", { name: "Aysel Mammadova" })).toHaveAttribute("href", "/work?person=u3%2Cu2%2Cu1");
  });

  it("filters by status, including the 'open' alias", async () => {
    await show({ status: "open" });
    expect(screen.queryByText("Send offer")).not.toBeInTheDocument();
    expect(screen.getByText("Draft contract")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "To do" })).toHaveAttribute("aria-current", "true");
    expect(screen.getByRole("link", { name: "In progress" })).toHaveAttribute("aria-current", "true");
    expect(screen.getByRole("link", { name: "Done" })).not.toHaveAttribute("aria-current");
  });

  it("passes the chosen dates to the read as a Baku window, and none for 'all'", async () => {
    await show({ range: "today" });
    const [, , today] = h.getWorkBoard.mock.calls[0];
    expect(today.to.getTime() - today.from.getTime()).toBe(86400000);
    h.getWorkBoard.mockClear();
    await show({ range: "all" });
    expect(h.getWorkBoard.mock.calls[0][2]).toBeNull();
  });

  it("a custom range shows its dates and reads exactly those Baku days", async () => {
    await show({ range: "custom", from: "2026-12-01", to: "2026-12-05" });
    const [, , custom] = h.getWorkBoard.mock.calls[0];
    expect(custom.from.toISOString()).toBe("2026-11-30T20:00:00.000Z");
    expect(custom.to.toISOString()).toBe("2026-12-05T20:00:00.000Z");
    expect(screen.getByLabelText("From")).toHaveValue("2026-12-01");
  });

  it("keeps every filter when switching tabs, and the register starts clean", async () => {
    await show({ person: "u2", status: "done", range: "month" });
    for (const [name, view] of [["Board", ""], ["Plans", "&view=plans"], ["Tasks", "&view=tasks"]] as const) {
      const href = screen.getByRole("link", { name }).getAttribute("href")!;
      expect(href).toContain("person=u2");
      expect(href).toContain("status=done");
      expect(href).toContain("range=month");
      if (view) expect(href).toContain(view.slice(1));
    }
    expect(screen.getByRole("link", { name: /^Buildings/ })).toHaveAttribute("href", "/work?view=buildings");
  });

  const OUTSIDE = [
    { personId: "u2", type: "TASK" as const, status: "TODO" as const, overdue: 3, undated: 0 },
    { personId: "u2", type: "PLAN" as const, status: "TODO" as const, overdue: 1, undated: 0 },
    { personId: "u1", type: "TASK" as const, status: "TODO" as const, overdue: 4, undated: 2 },
  ];

  it("adds up what the dates leave out for the tab shown, and links to exactly those", async () => {
    h.getWorkBoard.mockResolvedValue(board({ outside: OUTSIDE }));
    await show({ view: "tasks", status: "open" });
    expect(screen.getByText("7 overdue and 2 undated items are outside these dates.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Show them" })).toHaveAttribute("href", "/work?status=open&focus=outside&view=tasks");
  });

  it("beside a person filter it counts that person's late work from before the dates", async () => {
    h.getWorkBoard.mockResolvedValue(board({ outside: OUTSIDE }));
    await show({ person: "u2", view: "tasks" });
    expect(screen.getByText("3 overdue items are outside these dates.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Show them" })).toHaveAttribute("href", "/work?person=u2&focus=outside&view=tasks");
  });

  it("the plans tab counts only plans", async () => {
    h.getWorkBoard.mockResolvedValue(board({ outside: OUTSIDE }));
    await show({ view: "plans" });
    expect(screen.getByText("1 overdue item is outside these dates.")).toBeInTheDocument();
  });

  it("the late view reads every date, lists only late open work and offers the way back", async () => {
    h.getWorkBoard.mockResolvedValue(board({ items: [card({ id: "x", title: "Late one", overdue: true, personId: "u2", personName: "Zakir Aliyev" }), card({ id: "y", title: "Fine one" })] }));
    await show({ focus: "outside", view: "tasks" });
    expect(h.getWorkBoard.mock.calls[0][2]).toBeNull();
    expect(screen.getByText("Late one")).toBeInTheDocument();
    expect(screen.queryByText("Fine one")).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Back to the dates" })).toHaveAttribute("href", "/work?view=tasks");
  });

  it("ignores a person id nobody has, instead of inventing a column", async () => {
    await show({ person: "ghost" });
    expect(screen.queryByRole("region", { name: "Unassigned" })).not.toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Zakir Aliyev" })).toBeInTheDocument();
  });

  it("stays quiet when nothing is outside", async () => {
    await show();
    expect(screen.queryByText(/outside these dates/)).not.toBeInTheDocument();
  });

  it("treats the old ?who=team link as the board", async () => {
    await show({ who: "team" });
    expect(screen.getByRole("link", { name: "Board" })).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("region", { name: "Zakir Aliyev" })).toBeInTheDocument();
  });

  it("opens the meeting form for the old ?plan=1 link", async () => {
    await show({ plan: "1" });
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Meeting" })).toHaveAttribute("aria-pressed", "true");
  });
});

describe("Plans and Tasks views", () => {
  it("Plans shows building plans only, in status columns, and a way to the register", async () => {
    await show({ view: "plans" });
    expect(screen.getByRole("link", { name: "Plans" })).toHaveAttribute("aria-current", "page");
    expect(within(screen.getByRole("region", { name: "To do" })).getByText("Bayil trip")).toBeInTheDocument();
    expect(screen.queryByText("Send offer")).not.toBeInTheDocument();
    expect(screen.queryByText("Visit Park Azure")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "New plan" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Add task" })).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: /buildings register/ })).toHaveAttribute("href", "/work?view=buildings");
  });

  it("Plans lists buildings to contact, five at most and never a promoted one; Tasks does not", async () => {
    await show({ view: "plans" });
    expect(screen.getByRole("region", { name: "Buildings to contact" })).toBeInTheDocument();
    expect(screen.getAllByText(/^Building \d$/)).toHaveLength(5);
    expect(screen.queryByText("Building 7")).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "View all" })).toHaveAttribute("href", "/work?view=buildings&due=overdue");
  });

  it("Tasks shows tasks and meetings only, split by status", async () => {
    await show({ view: "tasks" });
    expect(within(screen.getByRole("region", { name: "To do" })).getByText("Visit Park Azure")).toBeInTheDocument();
    expect(within(screen.getByRole("region", { name: "In progress" })).getByText("Draft contract")).toBeInTheDocument();
    expect(within(screen.getByRole("region", { name: "Done" })).getByText("Send offer")).toBeInTheDocument();
    expect(screen.queryByText("Bayil trip")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Add task" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "New plan" })).not.toBeInTheDocument();
  });

  it("says so when a view is empty", async () => {
    h.getWorkBoard.mockResolvedValue(board({ items: [] }));
    await show({ view: "plans" });
    expect(screen.getByText("No plans in these dates. Create one with New plan.")).toBeInTheDocument();
  });

  it("keeps the buildings register reachable and does not read the board for it", async () => {
    await show({ view: "buildings" });
    expect(screen.getByRole("link", { name: /^Buildings/ })).toHaveAttribute("aria-current", "page");
    expect(h.getWorkBoard).not.toHaveBeenCalled();
  });
});

describe("a member", () => {
  beforeEach(() => {
    h.user = { id: "u1", name: "Aysel", role: "MEMBER", companyId: "c1", teamId: "t1" };
    h.getWorkBoard.mockResolvedValue(board({ people: [PEOPLE[0]], items: board().items.filter((i) => i.personId === "u1") }));
  });

  it("gets their cards laid out by status, not one lonely person column", async () => {
    await show();
    expect(screen.queryByRole("region", { name: "Aysel Mammadova" })).not.toBeInTheDocument();
    expect(within(screen.getByRole("region", { name: "In progress" })).getByText("Draft contract")).toBeInTheDocument();
    expect(within(screen.getByRole("region", { name: "To do" })).getByText("Bayil trip")).toBeInTheDocument();
  });

  it("has no person filter, and cannot ask for one in the URL", async () => {
    await show({ person: "u2" });
    expect(screen.queryByRole("group", { name: "Filter by person" })).not.toBeInTheDocument();
    // Still sees their own cards: the person param is ignored.
    expect(screen.getByText("Draft contract")).toBeInTheDocument();
  });

  it("the dashboard tile link for 'me' lands on a working page for a member", async () => {
    await show({ view: "tasks", range: "all", status: "open", person: "u1" });
    expect(screen.getByRole("link", { name: "Tasks" })).toHaveAttribute("aria-current", "page");
    expect(screen.queryByText("Send offer")).not.toBeInTheDocument();
    expect(screen.getByText("Draft contract")).toBeInTheDocument();
    expect(screen.queryByRole("group", { name: "Filter by person" })).not.toBeInTheDocument();
  });

  it("an admin following the same link sees the filter on themselves", async () => {
    h.user = { ...h.user, role: "COMPANY_ADMIN" };
    h.getWorkBoard.mockResolvedValue(board());
    await show({ view: "tasks", range: "all", status: "open", person: "u1" });
    expect(screen.getByRole("link", { name: "Aysel Mammadova" })).toHaveAttribute("aria-current", "true");
  });
});
