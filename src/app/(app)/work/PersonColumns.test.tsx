import { describe, it, expect, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {}, refresh: () => {} }) }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { PersonColumns } from "./PersonColumns";
import { card } from "./fixtures";

const PEOPLE = [
  { id: "u1", name: "Aysel Mammadova" },
  { id: "u2", name: "Zakir Aliyev" },
  { id: "u3", name: "Nigar Hasanova" },
];
const items = [
  card({ id: "1", title: "Visit Park Azure", personId: "u2", personName: "Zakir Aliyev", type: "MEETING", kind: "MEETING" }),
  card({ id: "2", title: "Send offer", personId: "u2", personName: "Zakir Aliyev", status: "DONE", dueAt: "2026-12-09T10:00:00.000Z" }),
  card({ id: "3", title: "Bayil trip", personId: "u1", personName: "Aysel Mammadova", type: "PLAN", kind: null, overdue: true }),
];

describe("person columns", () => {
  it("shows a column per person with name, initials, counts and the cards beneath", () => {
    render(<PersonColumns items={items} people={PEOPLE} picked={[]} />);
    const zakir = screen.getByRole("region", { name: "Zakir Aliyev" });
    expect(within(zakir).getByText("ZA")).toBeInTheDocument();
    expect(within(zakir).getByRole("heading", { name: "Zakir Aliyev" })).toBeInTheDocument();
    expect(within(zakir).getAllByTestId("work-card")).toHaveLength(2);
    // Soonest first.
    expect(within(zakir).getAllByTestId("work-card")[0]).toHaveTextContent("Send offer");
    expect(within(zakir).getAllByText("To do")[0].closest("li")).toHaveTextContent("1");
    expect(within(screen.getByRole("region", { name: "Aysel Mammadova" })).getByLabelText("1 overdue")).toBeInTheDocument();
  });

  it("tells types apart by label as well as colour", () => {
    render(<PersonColumns items={items} people={PEOPLE} picked={[]} />);
    expect(screen.getByText("Meeting")).toBeInTheDocument();
    expect(screen.getByText("Task")).toBeInTheDocument();
    expect(screen.getByText("Plan")).toBeInTheDocument();
  });

  it("leaves out people with nothing and says how many", () => {
    render(<PersonColumns items={items} people={PEOPLE} picked={[]} />);
    expect(screen.queryByRole("region", { name: "Nigar Hasanova" })).not.toBeInTheDocument();
    expect(screen.getByText("1 person with nothing in these dates is not shown.")).toBeInTheDocument();
  });

  it("keeps a picked person's column even when it is empty", () => {
    render(<PersonColumns items={items.slice(0, 2)} people={PEOPLE} picked={["u3"]} />);
    const nigar = screen.getByRole("region", { name: "Nigar Hasanova" });
    expect(within(nigar).getByText("Nothing to do in these dates.")).toBeInTheDocument();
    expect(screen.queryByText(/not shown/)).not.toBeInTheDocument();
  });

  it("says so when there is nothing at all", () => {
    render(<PersonColumns items={[]} people={PEOPLE} picked={[]} />);
    expect(screen.getByText("Nothing to do in these dates.")).toBeInTheDocument();
  });

  it("shows only plan buildings: the first three, then +N", () => {
    const buildings = ["A", "B", "C", "D", "E"].map((n) => ({ id: n, name: `Tower ${n}`, leadId: null }));
    render(<PersonColumns items={[card({ id: "p", type: "PLAN", kind: null, source: "BUILDING_PLAN", buildings })]} people={PEOPLE} picked={[]} />);
    expect(screen.getAllByRole("link", { name: /Tower/ })).toHaveLength(3);
    expect(screen.getByText("+2")).toBeInTheDocument();
  });
});
