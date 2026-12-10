import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { Board, moveResultToast } from "./Board";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: () => {}, refresh: () => {} }),
  useSearchParams: () => ({ get: () => null }),
}));

vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() },
}));

// dnd-kit does not produce drags in jsdom (no layout, no pointer capture), so the real DndContext
// could only ever be tested by firing pointer events at nothing. Capturing `onDragEnd` instead lets
// the tests exercise the actual handler — which is where the "no fetch until confirmed" rule
// lives — rather than a reimplementation of it.
let dragEnd: ((event: { active: { id: string }; over: { id: string } | null }) => unknown) | null = null;

vi.mock("@dnd-kit/core", () => ({
  DndContext: ({ children, onDragEnd }: { children: React.ReactNode; onDragEnd: (e: never) => unknown }) => {
    dragEnd = onDragEnd as never;
    return children;
  },
  useDroppable: () => ({ setNodeRef: () => {}, isOver: false }),
  useDraggable: () => ({ attributes: {}, listeners: {}, setNodeRef: () => {}, transform: null }),
  useSensor: () => ({}),
  useSensors: () => [],
  PointerSensor: class {},
}));

const STAGES = [
  { id: "s1", name: "New", probability: 10, type: "OPEN" },
  { id: "s2", name: "Proposal Sent", probability: 50, type: "OPEN" },
  { id: "s3", name: "Won", probability: 100, type: "WON" },
];

const LEAD = { id: "l1", title: "Deal A", stageId: "s1", contactName: "J" };

function drag(leadId: string, toStageId: string) {
  return dragEnd!({ active: { id: leadId }, over: { id: toStageId } });
}

describe("Board", () => {
  it("renders a column per stage and cards in them", () => {
    render(<Board stages={STAGES} leads={[LEAD]} />);
    expect(screen.getByText("New")).toBeInTheDocument();
    expect(screen.getByText("Won")).toBeInTheDocument();
    expect(screen.getByText("Deal A")).toBeInTheDocument();
  });

  it("exposes a link to the lead detail page on each card, so a click opens the lead", () => {
    render(<Board stages={[STAGES[0]]} leads={[LEAD]} />);
    const link = screen.getByRole("link", { name: /deal a/i });
    expect(link).toHaveAttribute("href", "/crm/l1");
  });
});

// The card's next-step line. `overdueTasks` and `nextActivityAt` are computed SERVER-side by
// listLeadCards, so these render paths must not consult the clock themselves.
describe("Board card next-step affordance", () => {
  it("shows a muted 'No next step' — and no alert wording — for a lead with nothing scheduled", () => {
    render(<Board stages={[STAGES[0]]} leads={[{ ...LEAD, nextActivityAt: null, overdueTasks: 0 }]} />);
    expect(screen.getByText("No next step")).toBeInTheDocument();
    expect(screen.queryByText(/overdue/i)).not.toBeInTheDocument();
  });

  it("labels an overdue next activity with the WORD 'Overdue', so colour is never the only signal", () => {
    render(
      <Board
        stages={[STAGES[0]]}
        leads={[{ ...LEAD, nextActivityAt: "2020-01-01T10:00:00.000Z", overdueTasks: 2 }]}
      />,
    );
    expect(screen.getByText(/overdue ·/i)).toBeInTheDocument();
  });

  it("names the KIND of the next activity, so the card says what is coming up", () => {
    render(
      <Board
        stages={[STAGES[0]]}
        leads={[
          {
            ...LEAD,
            nextActivityAt: "2026-12-03T10:00:00.000Z",
            nextActivityKind: "CALL",
            overdueTasks: 0,
          },
        ]}
      />,
    );
    expect(screen.getByText(/^Call · 03 Dec 2026, 14:00$/)).toBeInTheDocument();
  });

  it("falls back to 'Next' for a missing or unrecognised kind rather than mislabelling the row", () => {
    render(
      <Board
        stages={[STAGES[0]]}
        leads={[{ ...LEAD, nextActivityAt: "2026-12-03T10:00:00.000Z", nextActivityKind: "WHATEVER" }]}
      />,
    );
    expect(screen.getByText(/^Next · 03 Dec 2026, 14:00$/)).toBeInTheDocument();
  });

  it("puts an overdue count on the column header, summed from the server's per-lead figure", () => {
    render(
      <Board
        stages={[STAGES[0]]}
        leads={[
          { ...LEAD, nextActivityAt: "2020-01-01T10:00:00.000Z", overdueTasks: 2 },
          { id: "l2", title: "Deal B", stageId: "s1", contactName: "K", overdueTasks: 1 },
        ]}
      />,
    );
    expect(screen.getByTitle("3 overdue")).toBeInTheDocument();
  });

  it("renders dates in Baku, not UTC — 00:30 Baku on 2 Dec is still 2 Dec", () => {
    // 2026-12-01T20:30Z is 2026-12-02 00:30 in Baku. The old `timeZone: "UTC"` formatter showed
    // "Dec 1" here, which is the bug this replaces.
    render(<Board stages={[STAGES[0]]} leads={[{ ...LEAD, lastActivityAt: "2026-12-01T20:30:00.000Z" }]} />);
    expect(screen.getByText("02 Dec 2026")).toBeInTheDocument();
  });
});

describe("Board drag into an OPEN stage", () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    dragEnd = null;
    fetchMock.mockReset();
    fetchMock.mockResolvedValue({ ok: true, status: 200, json: async () => ({ autoConverted: false }) });
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("asks for the next activity and sends NOTHING until it is confirmed", async () => {
    render(<Board stages={STAGES} leads={[LEAD]} />);
    await drag("l1", "s2");

    expect(await screen.findByText("Schedule the next step")).toBeInTheDocument();
    // The server refuses an OPEN move without a follow-up, so firing the request first would have
    // guaranteed a 400 and a bounced card.
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("does NOTHING when the card is dropped back on the column it came from", async () => {
    render(<Board stages={STAGES} leads={[LEAD]} />);
    // `active.id === over.id` never catches this: it compares the LEAD id to the COLUMN id. Before
    // the stage check, changing your mind mid-drag opened the un-skippable dialog and confirming
    // wrote a "Moved from New to New" activity plus a task nobody asked for.
    await drag("l1", "s1");

    expect(screen.queryByText("Schedule the next step")).not.toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("previews the card in the TARGET column, faded and dashed, while the dialog is open", async () => {
    // Only the two OPEN stages, so the single "No leads yet" below unambiguously belongs to the
    // column the card LEFT.
    const { container } = render(<Board stages={[STAGES[0], STAGES[1]]} leads={[LEAD]} />);
    await drag("l1", "s2");
    await screen.findByText("Schedule the next step");

    const ghost = container.querySelector("[data-ghost]");
    expect(ghost).not.toBeNull();
    expect(ghost!.className).toContain("border-dashed");
    expect(ghost!.textContent).toContain("Deal A");
    // It left the source column too, which is what makes the preview readable as a move rather
    // than a copy. Local state only — nothing has been written.
    expect(screen.getByText("No leads yet")).toBeInTheDocument();
  });

  it("issues NO fetch when the drag is cancelled, so there is nothing to undo", async () => {
    render(<Board stages={STAGES} leads={[LEAD]} />);
    await drag("l1", "s2");
    await screen.findByText("Schedule the next step");

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

    await waitFor(() => expect(screen.queryByText("Schedule the next step")).not.toBeInTheDocument());
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("sends the move and the activity in ONE request on confirm", async () => {
    render(<Board stages={STAGES} leads={[LEAD]} />);
    await drag("l1", "s2");
    await screen.findByText("Schedule the next step");

    fireEvent.click(screen.getByRole("button", { name: "Move lead" }));

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("/api/leads/l1/move");
    const body = JSON.parse((init as { body: string }).body);
    expect(body.toStageId).toBe("s2");
    // Defaults alone are enough to submit.
    expect(body.nextActivity).toMatchObject({ kind: "MEETING", title: "Follow-up meeting" });
    expect(typeof body.nextActivity.dueAt).toBe("string");
  });

  it("keeps the dialog open with an inline error when the move fails", async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 500, json: async () => ({}) });
    render(<Board stages={STAGES} leads={[LEAD]} />);
    await drag("l1", "s2");
    await screen.findByText("Schedule the next step");

    fireEvent.click(screen.getByRole("button", { name: "Move lead" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't move the lead. Please try again.");
    expect(screen.getByText("Schedule the next step")).toBeInTheDocument();
  });

  it("renders a 409 building-claim message verbatim", async () => {
    fetchMock.mockResolvedValue({
      ok: false,
      status: 409,
      json: async () => ({ error: "building_claimed", message: "Nazrin already registered this building." }),
    });
    render(<Board stages={STAGES} leads={[LEAD]} />);
    await drag("l1", "s2");
    await screen.findByText("Schedule the next step");

    fireEvent.click(screen.getByRole("button", { name: "Move lead" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Nazrin already registered this building.");
  });

  it("asks the Won questions, then the note step, before posting a Won move", async () => {
    render(<Board stages={STAGES} leads={[LEAD]} />);
    await drag("l1", "s3");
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

// moveResultToast drives the post-drag toast: a failed auto-conversion on a Won move must never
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

  it("returns a warning outcome (not success) for a Won move whose auto-conversion failed", () => {
    const outcome = moveResultToast({ type: "WON" }, false);
    expect(outcome).not.toBeNull();
    expect(outcome!.variant).toBe("warning");
    expect(outcome!.message.toLowerCase()).toContain("convert to building");
  });
});
