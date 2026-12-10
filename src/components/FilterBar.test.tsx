import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { resolvePeriodPreset } from "@/lib/period-presets";

const nav = vi.hoisted(() => ({ search: "", replace: vi.fn() }));
vi.mock("next/navigation", () => ({
  usePathname: () => "/settlements",
  useRouter: () => ({ replace: nav.replace }),
  useSearchParams: () => new URLSearchParams(nav.search),
}));

import { FilterBar } from "./FilterBar";

const pressed = () =>
  screen.getAllByRole("button").filter((b) => b.getAttribute("aria-pressed") === "true").map((b) => b.textContent);
const lastParams = () => new URLSearchParams(String(nav.replace.mock.lastCall![0]).split("?")[1]);

beforeEach(() => {
  // Wed 2026-12-09 12:00 Baku.
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-09T08:00:00.000Z") });
  nav.search = "";
  nav.replace.mockReset();
});
afterEach(() => vi.useRealTimers());

describe("FilterBar period", () => {
  it("offers the same buttons as the dashboard and lights the page's default", () => {
    render(<FilterBar showPeriod defaultPreset="this-year" />);
    expect(screen.getAllByRole("button").map((b) => b.textContent)).toEqual(["Today", "This week", "This month", "This year"]);
    expect(pressed()).toEqual(["This year"]);
  });

  // The money contract: the page's resolver must land on the LAST instant of the period, never on
  // the first instant after it (that day's payments would be counted in two periods).
  it.each([
    ["Today", "2026-12-09", "2026-12-09", "2026-12-09T19:59:59.999Z"],
    ["This week", "2026-12-07", "2026-12-13", "2026-12-13T19:59:59.999Z"],
  ])("%s writes inclusive Baku dates", (label, from, to, end) => {
    render(<FilterBar showPeriod />);
    fireEvent.click(screen.getByRole("button", { name: label }));
    const p = lastParams();
    expect([p.get("period"), p.get("from"), p.get("to")]).toEqual(["custom", from, to]);
    expect(resolvePeriodPreset({ preset: "custom", from, to }).to.toISOString()).toBe(end);

    nav.search = p.toString();
    render(<FilterBar showPeriod />);
    expect(pressed()).toContain(label);
  });

  it("a preset drops the explicit dates and keeps the other filters", () => {
    nav.search = "period=custom&from=2026-01-01&to=2026-01-05&building=b1";
    render(<FilterBar showPeriod />);
    fireEvent.click(screen.getByRole("button", { name: "This year" }));
    expect(lastParams().toString()).toBe("period=this-year&building=b1");
  });

  it("applies a custom range only once both dates are in", () => {
    render(<FilterBar showPeriod />);
    fireEvent.change(screen.getByLabelText("From"), { target: { value: "2026-11-01" } });
    expect(nav.replace).not.toHaveBeenCalled();
    expect(pressed()).toEqual([]);
    fireEvent.change(screen.getByLabelText("To"), { target: { value: "2026-11-15" } });
    expect(lastParams().toString()).toBe("period=custom&from=2026-11-01&to=2026-11-15");
  });

  it("an inverted range shows the inline error and leaves the results alone", () => {
    render(<FilterBar showPeriod />);
    fireEvent.change(screen.getByLabelText("From"), { target: { value: "2026-11-15" } });
    fireEvent.change(screen.getByLabelText("To"), { target: { value: "2026-11-01" } });
    expect(screen.getByRole("alert")).toHaveTextContent("That date range isn't valid");
    expect(nav.replace).not.toHaveBeenCalled();
  });

  it("drops typed dates once the URL moves on", () => {
    const { rerender } = render(<FilterBar showPeriod />);
    fireEvent.change(screen.getByLabelText("From"), { target: { value: "2026-11-01" } });
    nav.search = "period=this-year";
    rerender(<FilterBar showPeriod />);
    nav.search = "";
    rerender(<FilterBar showPeriod />);
    expect(screen.getByLabelText("From")).toHaveValue("");
    expect(pressed()).toEqual(["This month"]);
  });

  it("an old last-month link shows the dates it stands for", () => {
    nav.search = "period=last-month";
    render(<FilterBar showPeriod />);
    expect(pressed()).toEqual([]);
    expect(screen.getByLabelText("From")).toHaveValue("2026-11-01");
    expect(screen.getByLabelText("To")).toHaveValue("2026-11-30");
  });
});
