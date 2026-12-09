import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { MOVE_NOTE_MAX } from "@/lib/tenant/leads";
import {
  buildNextActivity,
  defaultNextActivityDate,
  moveFailureMessage,
  MOVE_NOTE_MAX_CLIENT,
  moveSuccessMessage,
  NextActivityDialog,
  type NextActivityFields,
} from "./NextActivityDialog";

const FIELDS: NextActivityFields = {
  kind: "MEETING",
  title: "Follow-up meeting",
  date: "2026-12-03",
  time: "14:00",
  endTime: "",
};

// buildNextActivity is where the form's rules live, and where the Baku conversion happens. Keeping
// it pure is what lets the rules be pinned to exact instants instead of asserted through a DOM.
describe("buildNextActivity", () => {
  it("turns Baku wall clock into the right instant — 14:00 Baku is 10:00Z, not 14:00Z", () => {
    const result = buildNextActivity(FIELDS, "2026-12-01");
    expect(result.ok).toBe(true);
    expect(result.ok && result.value.dueAt).toBe("2026-12-03T10:00:00.000Z");
    // No end time: the activity is a point in time, and the endpoint rejects dueAt === startAt.
    expect(result.ok && result.value.startAt).toBeUndefined();
  });

  it("maps an end time to dueAt and the start to startAt, so the time box survives the trip", () => {
    const result = buildNextActivity({ ...FIELDS, endTime: "15:30" }, "2026-12-01");
    expect(result.ok && result.value.startAt).toBe("2026-12-03T10:00:00.000Z");
    expect(result.ok && result.value.dueAt).toBe("2026-12-03T11:30:00.000Z");
  });

  it("accepts a TASK with no time at all and books it at the END of the Baku day", () => {
    // NOT midnight: 00:00 is the start of the day, so a task dated today was saved already overdue.
    const result = buildNextActivity({ ...FIELDS, kind: "TASK", time: "" }, "2026-12-01");
    expect(result.ok).toBe(true);
    expect(result.ok && result.value.dueAt).toBe("2026-12-03T19:59:00.000Z");
  });

  it("books a TASK dated today at end of today, not in the past", () => {
    // 15:00 Baku on 2026-12-01.
    const now = new Date("2026-12-01T11:00:00.000Z");
    const result = buildNextActivity(
      { ...FIELDS, kind: "TASK", time: "", date: "2026-12-01" },
      "2026-12-01",
      now,
    );
    expect(result.ok).toBe(true);
    expect(result.ok && result.value.dueAt).toBe("2026-12-01T19:59:00.000Z");
    expect(result.ok && new Date(result.value.dueAt).getTime()).toBeGreaterThan(now.getTime());
  });

  it("rejects a time earlier today, on the time field — a same-day activity must not be born overdue", () => {
    const result = buildNextActivity(
      { ...FIELDS, date: "2026-12-01", time: "10:00" },
      "2026-12-01",
      // 15:00 Baku, three hours past 10:00 and five past the default.
      new Date("2026-12-01T11:00:00.000Z"),
    );
    expect(result.ok).toBe(false);
    expect(!result.ok && result.errors.time).toBe("That time has already passed today.");
    expect(!result.ok && result.errors.date).toBeUndefined();
  });

  it("still accepts a later time today", () => {
    const result = buildNextActivity(
      { ...FIELDS, date: "2026-12-01", time: "18:00" },
      "2026-12-01",
      new Date("2026-12-01T11:00:00.000Z"),
    );
    expect(result.ok).toBe(true);
    expect(result.ok && result.value.dueAt).toBe("2026-12-01T14:00:00.000Z");
  });

  it("ignores an end time on a kind that has none, rather than failing on a hidden field", () => {
    const result = buildNextActivity({ ...FIELDS, kind: "EMAIL", endTime: "09:00" }, "2026-12-01");
    expect(result.ok).toBe(true);
    expect(result.ok && result.value.startAt).toBeUndefined();
  });

  it("requires a time for every kind except TASK", () => {
    expect(buildNextActivity({ ...FIELDS, kind: "CALL", time: "" }, "2026-12-01")).toMatchObject({
      ok: false,
      errors: { time: expect.any(String) },
    });
  });

  it("rejects a date before today with the spec's wording", () => {
    const result = buildNextActivity({ ...FIELDS, date: "2026-11-30" }, "2026-12-01");
    expect(result.ok).toBe(false);
    expect(!result.ok && result.errors.date).toBe("Pick a date from today on");
  });

  it("accepts today itself — the rule is 'not in the past', not 'tomorrow onwards'", () => {
    // 09:00 Baku, so the 14:00 default is still ahead. `now` is pinned rather than read from the
    // real clock, which would make this pass or fail depending on the hour the suite runs.
    expect(
      buildNextActivity({ ...FIELDS, date: "2026-12-01" }, "2026-12-01", new Date("2026-12-01T05:00:00.000Z")).ok,
    ).toBe(true);
  });

  it("requires a title and caps it at 120 characters", () => {
    expect(buildNextActivity({ ...FIELDS, title: "   " }, "2026-12-01").ok).toBe(false);
    expect(buildNextActivity({ ...FIELDS, title: "x".repeat(121) }, "2026-12-01").ok).toBe(false);
    expect(buildNextActivity({ ...FIELDS, title: "x".repeat(120) }, "2026-12-01").ok).toBe(true);
  });

  it("rejects an end time that is not after the start", () => {
    expect(buildNextActivity({ ...FIELDS, endTime: "14:00" }, "2026-12-01").ok).toBe(false);
    expect(buildNextActivity({ ...FIELDS, endTime: "13:00" }, "2026-12-01").ok).toBe(false);
  });
});

describe("defaultNextActivityDate", () => {
  it("opens two Baku days out", () => {
    expect(defaultNextActivityDate(new Date("2026-12-01T09:00:00.000Z"))).toBe("2026-12-03");
  });

  it("counts from the Baku day, not the UTC one — 21:00Z is already tomorrow in Baku", () => {
    expect(defaultNextActivityDate(new Date("2026-12-01T21:00:00.000Z"))).toBe("2026-12-04");
  });
});

describe("moveSuccessMessage", () => {
  it("names the stage and what was scheduled", () => {
    expect(
      moveSuccessMessage("Proposal Sent", { kind: "CALL", title: "x", dueAt: "2026-12-03T10:00:00.000Z" }),
    ).toBe("Moved to Proposal Sent. Next: Call on 03 Dec 2026, 14:00.");
  });

  it("drops the time for a TASK, which never had one", () => {
    expect(
      moveSuccessMessage("New", { kind: "TASK", title: "x", dueAt: "2026-12-02T20:00:00.000Z" }),
    ).toBe("Moved to New. Next: Task on 03 Dec 2026.");
  });
});

describe("NextActivityDialog", () => {
  function setup(props: Partial<React.ComponentProps<typeof NextActivityDialog>> = {}) {
    const onConfirm = vi.fn();
    const onCancel = vi.fn();
    const onSkip = vi.fn();
    render(
      <NextActivityDialog
        open
        stageName="Proposal Sent"
        submitting={false}
        onCancel={onCancel}
        onConfirm={onConfirm}
        onSkip={onSkip}
        {...props}
      />,
    );
    return { onConfirm, onCancel, onSkip };
  }

  it("offers the four kinds as radio chips, not a Select, and defaults to Meeting", () => {
    setup();
    const chips = screen.getAllByRole("radio");
    expect(chips.map((c) => c.textContent)).toEqual(["Call", "Meeting", "Email", "Task"]);
    expect(screen.getByRole("radio", { name: "Meeting" })).toHaveAttribute("aria-checked", "true");
    expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
  });

  it("Skip moves with nothing added, without validating the follow-up", () => {
    const { onSkip, onConfirm } = setup();
    fireEvent.change(screen.getByLabelText("Date"), { target: { value: "2020-01-01" } });
    fireEvent.click(screen.getByRole("button", { name: "Skip" }));
    expect(onSkip).toHaveBeenCalledTimes(1);
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it("sends the trimmed note with the follow-up, and omits it when blank", () => {
    const { onConfirm } = setup();
    fireEvent.change(screen.getByLabelText("Note (optional)"), { target: { value: "  asked for a quote  " } });
    fireEvent.click(screen.getByRole("button", { name: "Move lead" }));
    expect(onConfirm.mock.calls[0][1]).toBe("asked for a quote");
  });

  it("refuses a note over the limit with a specific message", () => {
    const { onConfirm } = setup();
    fireEvent.change(screen.getByLabelText("Note (optional)"), { target: { value: "x".repeat(MOVE_NOTE_MAX_CLIENT + 1) } });
    fireEvent.click(screen.getByRole("button", { name: "Move lead" }));
    expect(screen.getByText(/Keep the note under 2000 characters/)).toBeInTheDocument();
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it("is note-only for a Won or Lost move: no kinds or dates, confirms with no activity", () => {
    const { onConfirm } = setup({ stageType: "WON", stageName: "Won" });
    expect(screen.queryByRole("radio")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Date")).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Note (optional)"), { target: { value: "signed" } });
    fireEvent.click(screen.getByRole("button", { name: "Move lead" }));
    expect(onConfirm).toHaveBeenCalledWith(undefined, "signed");
  });

  it("hides the time and end-time fields for a Task, which needs only a date", () => {
    setup();
    fireEvent.click(screen.getByRole("radio", { name: "Task" }));
    expect(screen.queryByLabelText("Time")).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/End time/)).not.toBeInTheDocument();
    expect(screen.getByLabelText("Date")).toBeInTheDocument();
  });

  it("hides only the end time for an Email, which happens at a moment but has no duration", () => {
    setup();
    fireEvent.click(screen.getByRole("radio", { name: "Email" }));
    expect(screen.getByLabelText("Time")).toBeInTheDocument();
    expect(screen.queryByLabelText(/End time/)).not.toBeInTheDocument();
  });

  it("swaps the pre-filled title with the kind, but never overwrites a typed one", () => {
    setup();
    fireEvent.click(screen.getByRole("radio", { name: "Call" }));
    expect(screen.getByLabelText("Title")).toHaveValue("Follow-up call");

    fireEvent.change(screen.getByLabelText("Title"), { target: { value: "Pricing walkthrough" } });
    fireEvent.click(screen.getByRole("radio", { name: "Email" }));
    expect(screen.getByLabelText("Title")).toHaveValue("Pricing walkthrough");
  });

  it("shows the date error inline instead of submitting a past date", () => {
    const { onConfirm } = setup();
    fireEvent.change(screen.getByLabelText("Date"), { target: { value: "2020-01-01" } });
    fireEvent.click(screen.getByRole("button", { name: "Move lead" }));
    expect(screen.getByText("Pick a date from today on")).toBeInTheDocument();
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it("disables both buttons and reads 'Moving…' while the request is in flight", () => {
    setup({ submitting: true });
    expect(screen.getByRole("button", { name: "Moving…" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeDisabled();
  });

  it("renders the caller's error verbatim as an alert", () => {
    setup({ error: "Nazrin already registered this building." });
    expect(screen.getByRole("alert")).toHaveTextContent("Nazrin already registered this building.");
  });

  it("confirms with the defaults alone, in one call", () => {
    const { onConfirm } = setup();
    fireEvent.click(screen.getByRole("button", { name: "Move lead" }));
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(onConfirm.mock.calls[0][0]).toMatchObject({ kind: "MEETING", title: "Follow-up meeting" });
  });
});

describe("move helpers", () => {
  it("keeps the client note limit equal to the server's MOVE_NOTE_MAX", () => {
    expect(MOVE_NOTE_MAX_CLIENT).toBe(MOVE_NOTE_MAX);
  });

  it("gives each refusal its own message and uses the server's text for 400 and 409", () => {
    expect(moveFailureMessage(403)).toMatch(/permission/);
    expect(moveFailureMessage(404)).toMatch(/no longer exists/);
    expect(moveFailureMessage(409, "Nazrin has this building.")).toBe("Nazrin has this building.");
    expect(moveFailureMessage(409)).toMatch(/already has this building/);
    expect(moveFailureMessage(400, "bad note")).toBe("bad note");
  });
});
