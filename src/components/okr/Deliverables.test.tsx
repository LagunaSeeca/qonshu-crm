// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Deliverables, parseAmount } from "./Deliverables";
import { startMonth, type DeliverableBoard } from "./deliverable-rows";

const Q2 = { fy: 2026, q: 2 as const };
const kr = (id: string, name: string, over = {}) => ({
  id, name, metric: "MANUAL", isAuto: false, unit: "COUNT" as const, aggregation: "LEVEL" as const,
  target: 10, baseline: 0, actual: 5, attainment: 0.5, status: "on_track" as const, source: "manual" as const, ...over,
});
const board = (over: Partial<DeliverableBoard> = {}): DeliverableBoard => ({
  quarter: { ...Q2, daysTotal: 90, daysElapsed: 17, closed: false },
  canManage: true, autoStatus: { skippedAccounts: 0 },
  objectives: [{ id: "o", name: "Grow", keyResults: [
    kr("a", "Buildings", { target: 27, baseline: 14, actual: 27, attainment: 1 }),
    kr("b", "QR scans", { target: 2000, baseline: null, actual: null, attainment: null, status: "no_data" }),
    kr("c", "Services"),
  ] }],
  ...over,
});
const names = () => screen.getAllByRole("row").slice(1).map((r) => r.querySelectorAll("td")[2].textContent);

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("Deliverables", () => {
  it("shows the figures and the summary, and sorts by current with empty last", () => {
    render(<Deliverables current={Q2} initial={board()} metrics={[]} />);
    expect(screen.getByText("1 of 3")).toBeTruthy();
    expect(screen.getByText("75%")).toBeTruthy();
    expect(screen.getByText("Target reached")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Current" }));
    expect(names()).toEqual(["Services", "Buildings", "QR scans"]);
    fireEvent.click(screen.getByRole("button", { name: "Current" }));
    expect(names()).toEqual(["Buildings", "Services", "QR scans"]);
  });

  it("opens an earlier quarter and says which targets were missed", async () => {
    const past = board({ quarter: { fy: 2026, q: 1, daysTotal: 91, daysElapsed: 91, closed: true } });
    const fetchMock = vi.fn(async (_url: string) => new Response(JSON.stringify(past)));
    vi.stubGlobal("fetch", fetchMock);
    render(<Deliverables current={Q2} initial={board()} metrics={[]} />);
    fireEvent.click(screen.getByRole("button", { name: "Previous quarter" }));
    await waitFor(() => expect(screen.getByText("Target missed")).toBeTruthy());
    expect(fetchMock.mock.calls[0][0]).toBe("/api/okrs?fy=2026&q=1");
    expect(screen.getByText("Quarter ended")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Add deliverable" })).toBeNull();
  });

  it("gives a reader no edit controls", () => {
    render(<Deliverables current={Q2} initial={board({ canManage: false })} metrics={[]} />);
    expect(screen.queryByRole("button", { name: /Add|Edit|Delete/ })).toBeNull();
  });

  it("reads numbers the way people type them", () => {
    expect(["4,500", "4 500", "12,5", "12.5", "", "-3", "abc"].map(parseAmount)).toEqual([4500, 4500, 12.5, 12.5, null, undefined, undefined]);
  });

  it("names the month before the quarter", () => {
    expect(startMonth(Q2, "en")).toBe("Nov");
    expect(startMonth({ fy: 2026, q: 1 }, "en")).toBe("Aug");
  });
});
