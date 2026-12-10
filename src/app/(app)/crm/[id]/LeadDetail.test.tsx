import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { LeadDetail, moveResultToast } from "./LeadDetail";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: () => {}, refresh: () => {} }),
}));

vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() },
}));

const base = {
  lead: { id: "l1", title: "Acme", contactName: "Jane", email: "j@a.com", phone: "", companyName: "Acme", priority: "HIGH", stageId: "s1", lostReason: null },
  stages: [
    { id: "s1", name: "New", type: "OPEN" },
    { id: "s2", name: "Proposal Sent", type: "OPEN" },
    { id: "s3", name: "Won", type: "WON" },
  ],
  activities: [{ id: "a1", kind: "NOTE", body: "called", outcome: null, occurredAt: new Date().toISOString(), authorId: "u" }],
  tasks: [{ id: "t1", title: "follow up", dueDate: null, done: false }],
  attachments: [{ id: "f1", filename: "doc.pdf", size: 12, mime: "application/pdf" }],
  members: [{ id: "u", name: "M1" }],
};

describe("LeadDetail", () => {
  it("renders lead, activity, task, attachment", () => {
    render(<LeadDetail {...base} />);
    expect(screen.getByText("Acme")).toBeInTheDocument();
    expect(screen.getByText("called")).toBeInTheDocument();
    expect(screen.getByText("follow up")).toBeInTheDocument();
    expect(screen.getByText("doc.pdf")).toBeInTheDocument();
  });
});

// The stage Select is the detail page's half of the required-next-activity rule. The server refuses
// a move into an OPEN stage without a follow-up, so the dialog has to open BEFORE the request —
// which is exactly what these tests pin.
describe("LeadDetail stage move", () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    fetchMock.mockReset();
    fetchMock.mockResolvedValue({ ok: true, status: 200, json: async () => ({ autoConverted: false }) });
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  // The stage picker is a base-ui Select, whose listbox lives in a portal and only exists once the
  // trigger has been opened.
  async function pickStage(name: string) {
    const triggers = screen.getAllByRole("combobox");
    // The Stage select is the one currently showing the lead's stage.
    const trigger = triggers.find((t) => /New/.test(t.textContent ?? ""))!;
    fireEvent.click(trigger);
    const option = await screen.findByRole("option", { name });
    // base-ui commits a Select item on pointerup / Enter, NOT on a synthetic click — a plain
    // fireEvent.click here silently does nothing and the test passes against a dialog that never
    // opened. Enter is the one that works in jsdom.
    fireEvent.keyDown(option, { key: "Enter" });
  }

  it("asks for the next activity and sends NOTHING before it is confirmed", async () => {
    render(<LeadDetail {...base} />);
    await pickStage("Proposal Sent");

    expect(await screen.findByText("Schedule the next step")).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("sends the move and the activity in ONE request on confirm", async () => {
    render(<LeadDetail {...base} />);
    await pickStage("Proposal Sent");
    await screen.findByText("Schedule the next step");

    fireEvent.click(screen.getByRole("button", { name: "Move lead" }));

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(fetchMock.mock.calls[0][0]).toBe("/api/leads/l1/move");
    const body = JSON.parse((fetchMock.mock.calls[0][1] as { body: string }).body);
    expect(body.toStageId).toBe("s2");
    expect(body.nextActivity).toMatchObject({ kind: "MEETING" });
  });

  it("issues NO fetch when the dialog is cancelled, and reverts the optimistic stage", async () => {
    render(<LeadDetail {...base} />);
    await pickStage("Proposal Sent");
    await screen.findByText("Schedule the next step");

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

    await waitFor(() => expect(screen.queryByText("Schedule the next step")).not.toBeInTheDocument());
    expect(fetchMock).not.toHaveBeenCalled();
    // Reverted to the lead's own stage — the same revert the failure path uses.
    expect(screen.getAllByRole("combobox").some((t) => /New/.test(t.textContent ?? ""))).toBe(true);
  });

  it("asks the Won questions, then the note step, before posting a Won move", async () => {
    render(<LeadDetail {...base} />);
    await pickStage("Won");
    // Won asks the two questions first; nothing is sent until the note step is also done.
    expect(await screen.findByText("Does this building accept online payments?")).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("radio", { name: "Not sure" }));
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    await screen.findByLabelText("Note (optional)");
    expect(fetchMock).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Skip" }));

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const body = JSON.parse((fetchMock.mock.calls[0][1] as { body: string }).body);
    expect(body.toStageId).toBe("s3");
    expect(body.nextActivity).toBeUndefined();
    // "Not sure" is null, NOT false.
    expect(body.wonDetails.takesOnlinePayments).toBeNull();
  });
});

// A LOST move that trips the (stale-client) contact gate must keep the reason the user typed.
describe("LeadDetail lost move through the contact gate", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("re-sends the typed Lost reason when the contact gate retries the move", async () => {
    vi.spyOn(window, "prompt").mockReturnValue("Chose a competitor");
    const fetchMock = vi.fn()
      // 1st: the move, refused because the server says contact is required (client was stale).
      .mockResolvedValueOnce({ ok: false, status: 400, json: async () => ({ error: "contact_required", fields: ["phone"] }) })
      // 2nd: the contact PATCH.
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({}) })
      // 3rd: the retried move.
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ autoConverted: false }) });
    vi.stubGlobal("fetch", fetchMock);

    render(
      <LeadDetail
        {...base}
        stages={[...base.stages, { id: "s4", name: "Lost", type: "LOST" }]}
      />,
    );
    fireEvent.click(screen.getAllByRole("combobox").find((t) => /New/.test(t.textContent ?? ""))!);
    fireEvent.keyDown(await screen.findByRole("option", { name: "Lost" }), { key: "Enter" });

    await screen.findByLabelText("Note (optional)");
    fireEvent.click(screen.getByRole("button", { name: "Skip" }));

    await screen.findByText("Add contact details");
    fireEvent.change(document.getElementById("gate-contact-phone")!, { target: { value: "+994501234567" } });
    fireEvent.click(screen.getByRole("button", { name: "Save and continue" }));

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3));
    const first = JSON.parse((fetchMock.mock.calls[0][1] as { body: string }).body);
    const retry = JSON.parse((fetchMock.mock.calls[2][1] as { body: string }).body);
    expect(first.lostReason).toBe("Chose a competitor");
    expect(retry.toStageId).toBe("s4");
    expect(retry.lostReason).toBe("Chose a competitor");
  });
});

// moveResultToast drives the post-move toast: a failed auto-conversion on a Won move must never
// read as an unqualified success (see moveLeadStage in src/lib/tenant/leads.ts, which swallows
// that failure server-side so the stage move still stands).
describe("moveResultToast", () => {
  it("returns null for a move into a non-Won stage, preserving the existing silent-success behavior", () => {
    expect(moveResultToast({ type: "OPEN" }, false)).toBeNull();
    expect(moveResultToast({ type: "LOST" }, false)).toBeNull();
    expect(moveResultToast(undefined, false)).toBeNull();
  });

  it("returns a success outcome for a Won move that auto-converted", () => {
    const outcome = moveResultToast({ type: "WON" }, true);
    expect(outcome).not.toBeNull();
    expect(outcome!.variant).toBe("success");
  });

  it("returns a warning outcome (not success) for a Won move whose auto-conversion failed, pointing at the recovery path", () => {
    const outcome = moveResultToast({ type: "WON" }, false);
    expect(outcome).not.toBeNull();
    expect(outcome!.variant).toBe("warning");
    expect(outcome!.message.toLowerCase()).toContain("convert to building");
  });
});
