import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { ProspectsView } from "./ProspectsView";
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

function view(rows: ProspectRow[], area = "", promoted = false) {
  return render(<ProspectsView rows={rows} initialArea={area} initialShowPromoted={promoted} nowIso={NOW} />);
}

describe("ProspectsView", () => {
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
    expect(screen.queryByText("Promote to lead")).toBeNull();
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
});
