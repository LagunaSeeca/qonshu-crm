import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";

const refresh = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {}, refresh }) }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { PlannedCard } from "./PlannedCard";
import type { PlannedItem } from "@/lib/tenant/work";

// 2026-12-01 12:00 Baku (UTC+4).
const NOW_ISO = "2026-12-01T08:00:00.000Z";
const at = (hhmm: string) => new Date(`2026-12-01T${hhmm}:00.000Z`);

const item = (o: Partial<PlannedItem> & { id: string }): PlannedItem => ({
  title: "Meeting",
  startAt: at("10:00"),
  dueDate: at("11:00"),
  parentType: "LEAD",
  parentId: "lead-1",
  parentTitle: "Park Azure",
  ...o,
});

function setup(items: PlannedItem[]) {
  return render(<PlannedCard items={items} nowIso={NOW_ISO} planButton={<button>Plan</button>} />);
}

describe("PlannedCard done control", () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    fetchMock.mockReset();
    refresh.mockReset();
    fetchMock.mockResolvedValue({ ok: true, status: 200, json: async () => ({}) });
    vi.stubGlobal("fetch", fetchMock);
  });
  afterEach(() => vi.unstubAllGlobals());

  // THE THREE MODES OF THE PLAN DIALOG WRITE TO THREE TABLES, so "done" is three endpoints. Sending
  // every row to one of them is how a free-standing entry stayed un-completable.
  it("closes a FREE-STANDING entry through its own plan route", async () => {
    setup([item({ id: "p1", title: "Office day", parentType: "NONE", parentId: null, parentTitle: null })]);
    fireEvent.click(screen.getByRole("checkbox", { name: "Mark done: Office day" }));

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("/api/work/plan/p1");
    expect(init.method).toBe("PATCH");
    expect(JSON.parse(init.body)).toEqual({ done: true });
    await waitFor(() => expect(refresh).toHaveBeenCalled());
  });

  it("closes a LEAD-parented row through that lead's task route", async () => {
    setup([item({ id: "t1", title: "Site visit" })]);
    fireEvent.click(screen.getByRole("checkbox", { name: "Mark done: Site visit" }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(fetchMock.mock.calls[0][0]).toBe("/api/leads/lead-1/tasks/t1");
  });

  it("closes an ACCOUNT-parented row through that account's task route", async () => {
    setup([item({ id: "a1", title: "Handover", parentType: "ACCOUNT", parentId: "acc-1", parentTitle: "Tower 5" })]);
    fireEvent.click(screen.getByRole("checkbox", { name: "Mark done: Handover" }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(fetchMock.mock.calls[0][0]).toBe("/api/accounts/acc-1/tasks/a1");
  });

  it("offers the control on an OVERDUE row too — the one the card leads with", async () => {
    // Ended at 09:00 Baku, two hours before `nowIso`.
    setup([item({ id: "o1", title: "Missed call", startAt: at("04:00"), dueDate: at("05:00") })]);
    expect(screen.getByText(/^Earlier \(1\)$/)).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: "Mark done: Missed call" })).toBeEnabled();
  });

  it("takes the tick back when the request fails, so the card never claims more than the server stored", async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 500, json: async () => ({}) });
    setup([item({ id: "t9", title: "Site visit" })]);
    const box = screen.getByRole("checkbox", { name: "Mark done: Site visit" });
    fireEvent.click(box);

    await waitFor(() => expect(box).not.toBeChecked());
    expect(refresh).not.toHaveBeenCalled();
  });
});

describe("PlannedCard range awareness", () => {
  it("distinguishes 'nothing this week' from 'nothing at all' and offers All", () => {
    render(<PlannedCard items={[]} range="week" total={4} nowIso={NOW_ISO} planButton={<button>Plan</button>} />);
    expect(screen.getByText(/No planned items this week\./)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Show all 4" })).toHaveAttribute("href", "/work");
    expect(screen.queryByRole("button", { name: "Plan" })).not.toBeInTheDocument();
  });

  it("keeps the original empty state and Plan button when there is truly nothing", () => {
    render(<PlannedCard items={[]} range="week" total={0} nowIso={NOW_ISO} planButton={<button>Plan</button>} />);
    expect(screen.getByText(/Nothing planned\. Use Plan/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Plan" })).toBeInTheDocument();
  });

  it("shows 'n of total' under a range and keeps the Earlier group", () => {
    const past = item({ id: "old", title: "Missed call", startAt: new Date("2026-11-20T06:00:00Z"), dueDate: new Date("2026-11-20T07:00:00Z") });
    render(<PlannedCard items={[past]} range="today" total={3} nowIso={NOW_ISO} planButton={null} />);
    expect(screen.getByText("1 of 3")).toBeInTheDocument();
    expect(screen.getByText("Earlier (1)")).toBeInTheDocument();
  });
});
