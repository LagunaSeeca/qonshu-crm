import { describe, it, expect } from "vitest";
import { render, screen, within } from "@testing-library/react";
import type { OnboardingQueueRow } from "@/lib/tenant/onboarding";
import { OnboardingQueueView, filterAndSortQueue, parseQueueStatus } from "./OnboardingQueueView";

const row = (o: Partial<OnboardingQueueRow>): OnboardingQueueRow => ({
  accountId: "a", accountName: "A", teamName: "T1", managerName: "Mgr",
  done: 0, total: 10, nextStepTitle: "Collect data", myOpenCount: 0, overdueCount: 0,
  hasOnboardingAssignee: true, ...o,
});

const rows = [
  row({ accountId: "a1", accountName: "Alpha", done: 5 }),
  row({ accountId: "a2", accountName: "Bravo", done: 1, hasOnboardingAssignee: false }),
  row({ accountId: "a3", accountName: "Charlie", done: 9, overdueCount: 2, teamName: "T2" }),
  row({ accountId: "a4", accountName: "Delta", done: 0 }),
];
const names = (rs: OnboardingQueueRow[]) => rs.map((r) => r.accountName);

describe("filterAndSortQueue", () => {
  it("sorts overdue first, then least progress, then name", () => {
    expect(names(filterAndSortQueue(rows, {}))).toEqual(["Charlie", "Delta", "Bravo", "Alpha"]);
  });
  it("filters by search, unstaffed, overdue and team", () => {
    expect(names(filterAndSortQueue(rows, { q: "brav" }))).toEqual(["Bravo"]);
    expect(names(filterAndSortQueue(rows, { status: "unstaffed" }))).toEqual(["Bravo"]);
    expect(names(filterAndSortQueue(rows, { status: "overdue" }))).toEqual(["Charlie"]);
    expect(names(filterAndSortQueue(rows, { team: "T2" }))).toEqual(["Charlie"]);
  });
  it("parses unknown status to all", () => {
    expect(parseQueueStatus("bogus")).toBe("all");
    expect(parseQueueStatus("mine")).toBe("mine");
  });
});

describe("OnboardingQueueView", () => {
  it("renders row, account link, progress and next step", () => {
    render(<OnboardingQueueView rows={[rows[0]]} filtered={false} />);
    expect(screen.getByRole("link", { name: "Alpha" })).toHaveAttribute("href", "/accounts/a1");
    expect(screen.getByText("5/10")).toBeInTheDocument();
    expect(screen.getByText("Collect data")).toBeInTheDocument();
    expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "5");
  });
  it("badges only buildings with no onboarding staff", () => {
    render(<OnboardingQueueView rows={rows} filtered={false} />);
    const bravo = screen.getByRole("link", { name: "Bravo" }).closest("tr")!;
    expect(within(bravo).getByText(/no onboarding staff/i)).toBeInTheDocument();
    const alpha = screen.getByRole("link", { name: "Alpha" }).closest("tr")!;
    expect(within(alpha).queryByText(/no onboarding staff/i)).toBeNull();
  });
  it("shows overdue badge only when overdue", () => {
    render(<OnboardingQueueView rows={rows} filtered={false} />);
    expect(screen.getAllByText("2 overdue")).toHaveLength(1);
  });
  it("shows a summary line", () => {
    render(<OnboardingQueueView rows={rows} filtered={false} />);
    expect(screen.getByText(/buildings onboarding/i).textContent).toMatch(/1 with no onboarding staff/);
  });
  it("shows empty states for none vs filtered", () => {
    const { rerender } = render(<OnboardingQueueView rows={[]} filtered={false} />);
    expect(screen.getByText(/no buildings are mid-onboarding/i)).toBeInTheDocument();
    rerender(<OnboardingQueueView rows={[]} filtered />);
    expect(screen.getByText(/no buildings match these filters/i)).toBeInTheDocument();
  });
  it("renders team links when provided", () => {
    render(
      <OnboardingQueueView
        rows={rows}
        filtered={false}
        teams={["T1", "T2"]}
        activeTeam="T2"
        teamHref={(t) => `/onboarding${t ? `?team=${t}` : ""}`}
      />,
    );
    expect(screen.getByRole("link", { name: "T2" })).toHaveAttribute("aria-current", "true");
    expect(screen.getByRole("link", { name: "All teams" })).toHaveAttribute("href", "/onboarding");
  });
});
