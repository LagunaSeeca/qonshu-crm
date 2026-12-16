import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }));
import { LeadTable } from "./LeadTable";

describe("LeadTable", () => {
  it("renders lead rows with stage", () => {
    render(<LeadTable rows={[{ id: "1", title: "Acme deal", contactName: "Jane", phone: null, stageName: "New", priority: "HIGH", ownerName: "M1", lastActivityAt: null, nextDate: null }]} />);
    expect(screen.getByText("Acme deal")).toBeInTheDocument();
    expect(screen.getByText("New")).toBeInTheDocument();
  });

  it("shows phone, last-activity and next dates when present", () => {
    render(<LeadTable rows={[{ id: "2", title: "Beta deal", contactName: "Bob", phone: "+994 50 111 22 33", stageName: "Contacted", priority: "MEDIUM", ownerName: "M2", lastActivityAt: "2026-06-08T00:00:00Z", nextDate: "2026-07-15T00:00:00Z" }]} />);
    expect(screen.getByText("+994 50 111 22 33")).toBeInTheDocument();
    expect(screen.getByText("Jun 8")).toBeInTheDocument();
    expect(screen.getByText("Jul 15")).toBeInTheDocument();
  });

  it("shows the last note, a dash when the note key is absent, and no Team column", () => {
    const base = { contactName: "J", phone: null, stageName: "New", priority: "LOW", ownerName: "M1", teamName: "Sales A", lastActivityAt: null, nextDate: null };
    render(<LeadTable rows={[
      { ...base, id: "a", title: "Mine", lastNote: "called, call back Monday" },
      { ...base, id: "b", title: "Theirs" },
    ]} />);
    expect(screen.queryByText("Sales A")).not.toBeInTheDocument();
    expect(screen.queryByRole("columnheader", { name: "Team" })).not.toBeInTheDocument();
    expect(screen.queryByRole("columnheader", { name: "Title" })).not.toBeInTheDocument();
    expect(screen.getByText("called, call back Monday")).toBeInTheDocument();
    expect(screen.getAllByText("—").length).toBeGreaterThanOrEqual(3);
  });

  it("offers Delete only on rows the viewer may delete, and confirms first", async () => {
    const base = { contactName: "J", phone: null, stageName: "New", priority: "LOW", ownerName: "M1", lastActivityAt: null, nextDate: null };
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({}) });
    vi.stubGlobal("fetch", fetchMock);
    const confirmMock = vi.fn().mockReturnValueOnce(false).mockReturnValueOnce(true);
    vi.stubGlobal("confirm", confirmMock);
    render(<LeadTable rows={[{ ...base, id: "a", title: "Mine", canDelete: true }, { ...base, id: "b", title: "Theirs" }]} />);
    const buttons = screen.getAllByRole("button", { name: "Delete lead" });
    expect(buttons).toHaveLength(1);
    fireEvent.click(buttons[0]);
    expect(fetchMock).not.toHaveBeenCalled();
    fireEvent.click(buttons[0]);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith("/api/leads/a", { method: "DELETE" }));
    vi.unstubAllGlobals();
  });
});
