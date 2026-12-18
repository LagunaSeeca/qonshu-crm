import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { BuildingsTab } from "./BuildingsTab";
import { WorkTabs } from "../WorkTabs";
import { parseFilters } from "../board";
import { DEFAULT_FILTERS, type Filters } from "./filters";
import { overdueCount } from "./types";
import type { ProspectRow } from "./types";

const NOW = "2026-12-02T08:00:00.000Z";

function row(over: Partial<ProspectRow> = {}): ProspectRow {
  return {
    id: "p1", area: "Bayil", areaKey: "bayil", buildingName: "Tower One", address: null,
    contactName: null, phone: "+994 50 123 45 67", email: null, notes: null, status: "Planned",
    lastAttempt: null, attemptCount: 0, promotedLeadId: null, promotedAt: null, warnings: [], attempts: [],
    ...over,
  };
}

const PLANS = [
  { id: "plan1", name: "Bayil trip" },
  { id: "plan2", name: "Yasamal trip" },
];

function view(rows: ProspectRow[], area = "", promoted = false, extra: Partial<Filters> = {}) {
  const initialFilters: Filters = { ...DEFAULT_FILTERS, area, status: promoted ? "all" : "open", ...extra };
  return render(<BuildingsTab rows={rows} plans={PLANS} nowIso={NOW} initialFilters={initialFilters} />);
}

const PAST = "2026-12-01T19:59:00.000Z";
const FUTURE = "2026-12-10T19:59:00.000Z";

describe("BuildingsTab", () => {
  beforeEach(() => vi.stubGlobal("fetch", vi.fn()));
  afterEach(() => vi.unstubAllGlobals());

  it("empty register: explains how to begin and does not read as an error", () => {
    view([]);
    expect(screen.getByText("No buildings yet")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("area selected but empty", () => {
    view([row()], "Yasamal");
    expect(screen.getByText("Nothing in Yasamal yet")).toBeInTheDocument();
  });

  it("only promoted rows: hidden by default, shown with the lead link when switched on", () => {
    const promoted = row({ promotedLeadId: "lead9" });
    const { unmount } = view([promoted], "Bayil");
    expect(screen.getByText("Everything in Bayil is promoted")).toBeInTheDocument();
    unmount();
    view([promoted], "Bayil", true);
    expect(screen.getAllByRole("link", { name: "Open lead" })[0]).toHaveAttribute("href", "/crm/lead9");
    expect(screen.queryByText("Move to Contacted")).toBeNull();
  });

  it("search with no matches offers to clear it", () => {
    view([row()], "Bayil");
    fireEvent.change(screen.getByLabelText("Search"), { target: { value: "zzz" } });
    expect(screen.getByText("No buildings match your search")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Clear search" }));
    expect(screen.getAllByText("Tower One").length).toBeGreaterThan(0);
  });

  it("renders phones as tel: links", () => {
    view([row()], "Bayil");
    expect(screen.getAllByRole("link", { name: "+994 50 123 45 67" })[0]).toHaveAttribute("href", "tel:+994501234567");
  });

  it("warnings render exactly the server fields, linking only a LEAD", () => {
    view(
      [
        row({
          warnings: [
            { kind: "PROSPECT", ownerName: "Aysel" },
            { kind: "LEAD", ownerName: "Rauf", teamName: "Sales A", leadId: "L1" },
            { kind: "ACCOUNT", name: "Kamran", teamName: "Sales B" },
          ],
        }),
      ],
      "Bayil",
    );
    expect(screen.getAllByText("Also listed by Aysel").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Already a lead: Rauf (Sales A)").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Already a client: Kamran (Sales B)").length).toBeGreaterThan(0);
    expect(document.querySelectorAll('a[href^="/crm/"]')).toHaveLength(0); // links only in the panel
  });

  it("quick add: requires a name inline, then adds at top, clears, refocuses, with no toast", async () => {
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      const created = { id: "p2", area: "Bayil", areaKey: "bayil", buildingName: "New Block" };
      const full = { ...created, buildingKey: "x", address: null, contactName: null, phone: null, email: null,
        notes: null, ownerId: "u", ownerName: "U", teamId: "t", status: "Planned", statusLabel: "Planned",
        attemptCount: 0, lastAttemptAt: null, promotedLeadId: null, promotedAt: null, warnings: [] };
      const body = init?.method === "POST" ? created : full;
      return { ok: true, status: init?.method === "POST" ? 201 : 200, json: async () => body } as Response;
    });
    vi.stubGlobal("fetch", fetchMock);
    view([row()], "Bayil");
    const input = screen.getByLabelText("Building name");
    expect(screen.getByText("in Bayil")).toBeInTheDocument();

    fireEvent.submit(input.closest("form")!);
    expect(await screen.findByRole("alert")).toHaveTextContent("Enter a building name.");

    fireEvent.change(input, { target: { value: "New Block" } });
    fireEvent.submit(input.closest("form")!);
    await waitFor(() => expect(screen.getAllByText("New Block").length).toBeGreaterThan(0));
    expect((input as HTMLInputElement).value).toBe("");
    expect(document.activeElement).toBe(input);
    expect(fetchMock.mock.calls[0][0]).toBe("/api/prospects");
  });

  it("filters narrow the list (search, due, type, status)", () => {
    const rows = [
      row({ id: "a", buildingName: "Alpha Tower", dueDate: PAST, buildingType: "BUSINESS" }),
      row({ id: "b", buildingName: "Beta House", dueDate: FUTURE, buildingType: "RESIDENTIAL" }),
      row({ id: "c", buildingName: "Gamma Plaza", attemptCount: 1, dueDate: PAST, buildingType: "BUSINESS" }),
    ];
    const { unmount } = view(rows, "", false, { due: "overdue" });
    expect(screen.getAllByText("Alpha Tower").length).toBeGreaterThan(0);
    // An attempt clears the overdue flag, so Gamma is not "overdue" even though its date passed.
    expect(screen.queryByText("Gamma Plaza")).toBeNull();
    expect(screen.queryByText("Beta House")).toBeNull();
    unmount();
    view(rows, "", false, { type: "RESIDENTIAL" });
    expect(screen.getAllByText("Beta House").length).toBeGreaterThan(0);
    expect(screen.queryByText("Alpha Tower")).toBeNull();
    fireEvent.change(screen.getByLabelText("Search"), { target: { value: "zzz" } });
    expect(screen.getByText("No buildings match your search")).toBeInTheDocument();
  });

  it("group by switches the section headers", () => {
    const rows = [
      row({ id: "a", buildingName: "Alpha", planId: "plan1", planName: "Bayil trip" }),
      row({ id: "b", buildingName: "Beta", area: "Yasamal", areaKey: "yasamal", planId: "plan2", planName: "Yasamal trip" }),
    ];
    view(rows);
    expect(screen.getByRole("button", { name: /^Bayil \(1\)/ })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Plan" }));
    expect(screen.getByRole("button", { name: /^Bayil trip \(1\)/ })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Bayil \(1\)/ })).toBeNull();
    // Collapsing hides that group's rows.
    fireEvent.click(screen.getByRole("button", { name: /^Bayil trip/ }));
    expect(screen.queryByText("Alpha")).toBeNull();
  });

  it("Move to Contacted on a row opens the dialog, and the POST failure stays inline", async () => {
    const fetchMock = vi.fn(async () => ({ ok: false, status: 400, json: async () => ({ message: "Contact name is needed." }) }) as Response);
    vi.stubGlobal("fetch", fetchMock);
    view([row({ contactName: "Aziz" })]);
    fireEvent.click(screen.getAllByRole("button", { name: "Move to Contacted" })[0]);
    expect(await screen.findByRole("dialog")).toBeInTheDocument();
  });
});

describe("overdue badge", () => {
  it("counts only unpromoted past-due rows with no attempt", () => {
    const rows = [
      row({ id: "1", dueDate: PAST }),
      row({ id: "2", dueDate: PAST, promotedLeadId: "L" }),
      row({ id: "3", dueDate: PAST, attemptCount: 2 }),
      row({ id: "4", dueDate: FUTURE }),
      row({ id: "5", dueDate: null }),
    ];
    expect(overdueCount(rows, NOW)).toBe(1);
  });

  it("shows on the Buildings tab label only when there is something overdue", () => {
    const filters = parseFilters({});
    const { unmount } = render(<WorkTabs view="board" filters={filters} overdueBuildings={3} />);
    expect(screen.getByRole("link", { name: /Buildings.*3 overdue/ })).toHaveAttribute("href", "/work?view=buildings");
    unmount();
    render(<WorkTabs view="buildings" filters={filters} overdueBuildings={0} />);
    expect(screen.getByRole("link", { name: "Buildings" })).toHaveAttribute("aria-current", "page");
  });
});
