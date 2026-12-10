import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { bakuToInstant, bakuToday } from "@/lib/baku-time";

// The page is an async server component, so it is AWAITED for its element tree and that tree is
// rendered. Everything it reaches for is mocked: the point of this test is the composition — which
// row lands on which card — not the reads, which have their own tests in src/lib/tenant.
//
// The fixtures live INSIDE the mock factory on purpose: vitest hoists `vi.mock` above the imports,
// and the page's import is what runs these factories, so a module-level `const` would still be in
// its TDZ by the time they are called. Imported bindings (bakuToday) are safe.
vi.mock("next/navigation", () => ({
  redirect: () => {
    throw new Error("unexpected redirect");
  },
  useRouter: () => ({ push: () => {}, refresh: () => {} }),
}));
vi.mock("@/db/client", () => ({ prisma: {} }));
vi.mock("@/lib/auth/session", () => ({
  getSessionUser: async () => ({ id: "u1", name: "Aysel", role: "MEMBER", companyId: "c1", teamId: "t1" }),
}));
vi.mock("@/lib/tenant/leads", () => ({ listLeads: async () => [] }));
vi.mock("@/lib/tenant/accounts", () => ({ listAccounts: async () => [] }));
vi.mock("@/lib/tenant/prospect-plans", () => ({ listPlans: async () => [] }));
// SIX overdue-looking rows would prove the cap; the fixture is built inside the factory (hoisting).
vi.mock("@/lib/tenant/prospects", () => {
  const past = new Date(Date.now() - 3 * 86400000);
  const mk = (i: number, over: Record<string, unknown> = {}) => ({
    id: `p${i}`, area: "Bayil", areaKey: "bayil", buildingName: `Building ${i}`, address: null,
    contactName: null, phone: null, email: null, notes: null, status: "Planned", attemptCount: 0,
    promotedLeadId: null, promotedAt: null, warnings: [], buildingType: null, street: null,
    floors: null, units: null, sourceUrl: null, dueDate: past, planId: null, planName: null, ...over,
  });
  const prospects = [1, 2, 3, 4, 5, 6].map((i) => mk(i)).concat([mk(7, { promotedLeadId: "L" }), mk(8, { attemptCount: 1 })]);
  return { listProspects: async () => [{ areaKey: "bayil", area: "Bayil", prospects }] };
});
vi.mock("./buildings/PlanBuildings", () => ({ PlanBuildings: () => null }));
vi.mock("../_lib/pickers", () => ({ loadTeams: async () => [], loadOwnerOptions: async () => [] }));
// The two dialogs are client components with their own tests; they contribute nothing to what is
// being asserted here and both would open portals.
vi.mock("./PlanEntry", () => ({ PlanEntry: () => null }));
vi.mock("./AddTask", () => ({ AddTask: () => null }));

vi.mock("@/lib/tenant/work", () => {
  // TOMORROW, so the row can never drift into the overdue group depending on the hour the suite
  // runs. The page reads the real clock, which is also why the day is derived rather than pinned.
  const tomorrow = bakuToday(new Date(Date.now() + 86400000));
  const timeboxed = {
    id: "task-1",
    title: "Meeting — Park Azure",
    startAt: new Date(bakuToInstant(tomorrow, "10:00")),
    dueDate: new Date(bakuToInstant(tomorrow, "11:00")),
    parentType: "LEAD" as const,
    parentId: "lead-1",
    parentTitle: "Park Azure",
  };
  // A plain to-do with no start time: Planned cannot render it (there is no box), so it belongs on
  // the Tasks card and must still be there.
  const untimed = {
    id: "task-2",
    title: "Send the draft contract",
    dueDate: new Date(bakuToInstant(tomorrow, "09:00")),
    parentType: "LEAD" as const,
    parentId: "lead-1",
    parentTitle: "Park Azure",
  };
  return {
    // getMyWork has no `startAt` filter, so it returns the planned row too — that is the bug.
    getMyWork: async () => ({ tasks: [timeboxed, untimed], meetings: [] }),
    getMyPlanned: async () => [timeboxed],
  };
});

import WorkPage from "./page";

describe("My Work page", () => {
  it("renders a time-boxed item EXACTLY ONCE, under Planned and not again under Tasks", async () => {
    render(await WorkPage({ searchParams: Promise.resolve({}) }));

    // Not "it is somewhere": exactly one. The same row used to appear under Planned → Tomorrow AND
    // as a Tasks table row below it, reading as two separate commitments.
    expect(screen.getAllByText("Meeting — Park Azure")).toHaveLength(1);
    expect(screen.getByText("Tomorrow")).toBeInTheDocument();
    // The time box is proof of which card rendered it: the Tasks table shows a date, never a range.
    expect(screen.getByText("10:00–11:00")).toBeInTheDocument();
  });

  it("keeps an untimed task on the Tasks card, which is the only card that can show it", async () => {
    render(await WorkPage({ searchParams: Promise.resolve({}) }));
    expect(screen.getAllByText("Send the draft contract")).toHaveLength(1);
    expect(screen.queryByText("No open tasks")).not.toBeInTheDocument();
  });

  it("offers a done checkbox on a planned row, so a booking can be closed off", async () => {
    render(await WorkPage({ searchParams: Promise.resolve({}) }));
    expect(
      screen.getByRole("checkbox", { name: "Mark done: Meeting — Park Azure" }),
    ).toBeInTheDocument();
  });

  it("Buildings to contact lists at most 5 rows and the tab badge counts only unpromoted, unattempted past-due rows", async () => {
    render(await WorkPage({ searchParams: Promise.resolve({}) }));
    expect(screen.getByText("Buildings to contact")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "View all" })).toHaveAttribute("href", "/work?view=buildings&due=overdue");
    expect(screen.getAllByText(/^Building \d$/)).toHaveLength(5);
    // Rows 1-6 are overdue; 7 is promoted and 8 has an attempt, so neither counts.
    expect(screen.getByRole("link", { name: /Buildings.*6 overdue/ })).toBeInTheDocument();
  });

  it("names the first tab Upcoming and shows everything by default", async () => {
    render(await WorkPage({ searchParams: Promise.resolve({}) }));
    expect(screen.getByRole("link", { name: "Upcoming" })).toHaveAttribute("aria-current", "page");
    expect(screen.queryByRole("link", { name: "Today", current: "page" })).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "All" })).toHaveAttribute("aria-current", "true");
  });

  it("?range=today hides tomorrow's rows and says so, with a way back to All", async () => {
    render(await WorkPage({ searchParams: Promise.resolve({ range: "today" }) }));
    expect(screen.queryByText("Meeting — Park Azure")).not.toBeInTheDocument();
    expect(screen.queryByText("Send the draft contract")).not.toBeInTheDocument();
    expect(screen.getByText(/No planned items today./)).toBeInTheDocument();
    expect(screen.getByText(/No tasks today./)).toBeInTheDocument();
    expect(screen.getAllByRole("link", { name: /Show all/ })[0]).toHaveAttribute("href", "/work");
    expect(screen.getByRole("link", { name: "Today" })).toHaveAttribute("aria-current", "true");
  });

  it("?range=custom shows its dates, keeps them on the audience-free links, and lights no preset", async () => {
    render(await WorkPage({ searchParams: Promise.resolve({ range: "custom", from: "2001-01-01", to: "2001-01-31" }) }));
    expect(screen.queryByText("Send the draft contract")).not.toBeInTheDocument();
    expect(screen.getByLabelText("From")).toHaveValue("2001-01-01");
    expect(screen.getByLabelText("To")).toHaveValue("2001-01-31");
    const presets = screen.getByRole("group", { name: "Time range" });
    expect([...presets.querySelectorAll("a")].map((a) => a.textContent)).toEqual([
      "All", "Today", "This week", "This month", "This year",
    ]);
    expect(presets.querySelector("[aria-current]")).toBeNull();
  });

  it("an unknown ?range= falls back to all", async () => {
    render(await WorkPage({ searchParams: Promise.resolve({ range: "bogus" }) }));
    expect(screen.getAllByText("Meeting — Park Azure")).toHaveLength(1);
  });
});
