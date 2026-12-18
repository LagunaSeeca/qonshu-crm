import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";

const { refresh, toast } = vi.hoisted(() => ({ refresh: vi.fn(), toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {}, refresh }) }));
vi.mock("sonner", () => ({ toast }));

import { StatusColumns } from "./StatusColumns";
import { card } from "./fixtures";

const fetchMock = vi.fn();
const column = (name: string) => screen.getByRole("region", { name });
const select = (title: string) => screen.getByRole("combobox", { name: `Change status: ${title}` });

describe("status columns", () => {
  beforeEach(() => {
    fetchMock.mockReset();
    refresh.mockReset();
    toast.error.mockReset();
    vi.stubGlobal("fetch", fetchMock);
  });
  afterEach(() => vi.unstubAllGlobals());

  it("lays cards out in To do, In progress and Done", () => {
    render(
      <StatusColumns
        items={[
          card({ id: "a", title: "Call back" }),
          card({ id: "b", title: "Draft offer", status: "IN_PROGRESS" }),
          card({ id: "c", title: "Sent deck", status: "DONE" }),
        ]}
      />,
    );
    expect(within(column("To do")).getByText("Call back")).toBeInTheDocument();
    expect(within(column("In progress")).getByText("Draft offer")).toBeInTheDocument();
    expect(within(column("Done")).getByText("Sent deck")).toBeInTheDocument();
  });

  it("moves the card at once, sends the status to its own route, and refreshes", async () => {
    fetchMock.mockResolvedValue({ ok: true, status: 200, json: async () => ({}) });
    render(<StatusColumns items={[card({ id: "a", title: "Call back", source: "PLAN_ENTRY" })]} />);
    fireEvent.change(select("Call back"), { target: { value: "IN_PROGRESS" } });

    expect(within(column("In progress")).getByText("Call back")).toBeInTheDocument();
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("/api/work/items/PLAN_ENTRY/a/status");
    expect(init.method).toBe("PATCH");
    // `from` is the status the person saw, so the server can tell if someone else moved it first.
    expect(JSON.parse(init.body)).toEqual({ status: "IN_PROGRESS", from: "TODO" });
    await waitFor(() => expect(refresh).toHaveBeenCalled());
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("asks why before cancelling, sends the reason and shows it on the card", async () => {
    fetchMock.mockResolvedValue({ ok: true, status: 200, json: async () => ({}) });
    render(<StatusColumns items={[card({ id: "a", title: "Call back", overdue: true })]} />);
    fireEvent.change(select("Call back"), { target: { value: "CANCELLED" } });
    expect(fetchMock).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Mark as cancelled" }));
    expect(screen.getByRole("alert")).toHaveTextContent("Write the reason.");
    fireEvent.change(screen.getByLabelText("Reason"), { target: { value: " Client is away " } });
    fireEvent.click(screen.getByRole("button", { name: "Mark as cancelled" }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ status: "CANCELLED", from: "TODO", reason: "Client is away" });
    await waitFor(() => expect(within(column("Cancelled")).getByText("Client is away", { exact: false })).toBeInTheDocument());
    expect(screen.queryByText("Overdue")).not.toBeInTheDocument();
  });

  it("puts the card back and says so when the server refuses", async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 403, json: async () => ({ error: "forbidden" }) });
    render(<StatusColumns items={[card({ id: "a", title: "Call back" })]} />);
    fireEvent.change(select("Call back"), { target: { value: "DONE" } });
    expect(within(column("Done")).getByText("Call back")).toBeInTheDocument();

    await waitFor(() => expect(within(column("To do")).getByText("Call back")).toBeInTheDocument());
    expect(within(column("Done")).queryByText("Call back")).not.toBeInTheDocument();
    expect(toast.error).toHaveBeenCalledWith("Couldn't change the status. Please try again.");
    expect(refresh).not.toHaveBeenCalled();
  });

  it("says someone else changed it on a 409, puts the card back and refreshes", async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 409, json: async () => ({ error: "status_changed", status: "DONE" }) });
    render(<StatusColumns items={[card({ id: "a", title: "Call back" })]} />);
    fireEvent.change(select("Call back"), { target: { value: "IN_PROGRESS" } });
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Someone else changed this card. It now shows the latest status."));
    expect(within(column("To do")).getByText("Call back")).toBeInTheDocument();
    expect(refresh).toHaveBeenCalled();
  });

  it("refuses a second move while the first is saving", async () => {
    let finish!: (v: unknown) => void;
    fetchMock.mockReturnValue(new Promise((r) => (finish = r)));
    render(<StatusColumns items={[card({ id: "a", title: "Call back" })]} />);
    fireEvent.change(select("Call back"), { target: { value: "IN_PROGRESS" } });
    expect(select("Call back")).toBeDisabled();
    fireEvent.change(select("Call back"), { target: { value: "DONE" } });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    finish({ ok: true, status: 200, json: async () => ({}) });
    await waitFor(() => expect(select("Call back")).not.toBeDisabled());
    // The next move sends the status it now shows as `from`.
    fetchMock.mockResolvedValue({ ok: true, status: 200, json: async () => ({}) });
    fireEvent.change(select("Call back"), { target: { value: "DONE" } });
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual({ status: "DONE", from: "IN_PROGRESS" });
  });

  it("a refresh that arrives for another card does not flash a saving card back", async () => {
    let finish!: (v: unknown) => void;
    fetchMock.mockReturnValue(new Promise((r) => (finish = r)));
    const a = card({ id: "a", title: "Alpha" });
    const b = card({ id: "b", title: "Beta" });
    const { rerender } = render(<StatusColumns items={[a, b]} />);
    fireEvent.change(select("Alpha"), { target: { value: "DONE" } });
    // Card B's refresh lands with a fresh list in which A still shows its old status.
    rerender(<StatusColumns items={[{ ...a }, { ...b, status: "IN_PROGRESS" }]} />);
    expect(within(column("Done")).getByText("Alpha")).toBeInTheDocument();
    expect(within(column("In progress")).getByText("Beta")).toBeInTheDocument();
    finish({ ok: true, status: 200, json: async () => ({}) });
    await waitFor(() => expect(refresh).toHaveBeenCalled());
    expect(within(column("Done")).getByText("Alpha")).toBeInTheDocument();
  });

  it("rolls back only the card whose request failed", async () => {
    let failA!: (v: unknown) => void;
    fetchMock.mockReturnValueOnce(new Promise((r) => (failA = r)));
    fetchMock.mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({}) });
    render(<StatusColumns items={[card({ id: "a", title: "Alpha" }), card({ id: "b", title: "Beta" })]} />);
    fireEvent.change(select("Alpha"), { target: { value: "DONE" } });
    fireEvent.change(select("Beta"), { target: { value: "IN_PROGRESS" } });
    failA({ ok: false, status: 500, json: async () => ({}) });
    await waitFor(() => expect(within(column("To do")).getByText("Alpha")).toBeInTheDocument());
    expect(within(column("In progress")).getByText("Beta")).toBeInTheDocument();
  });

  it("puts the card back when the network fails", async () => {
    fetchMock.mockRejectedValue(new Error("offline"));
    render(<StatusColumns items={[card({ id: "a", title: "Call back" })]} />);
    fireEvent.change(select("Call back"), { target: { value: "DONE" } });
    await waitFor(() => expect(within(column("To do")).getByText("Call back")).toBeInTheDocument());
    expect(toast.error).toHaveBeenCalled();
  });

  it("clears the overdue marker the moment a card is done", async () => {
    fetchMock.mockResolvedValue({ ok: true, status: 200, json: async () => ({}) });
    render(<StatusColumns items={[card({ id: "a", title: "Call back", overdue: true })]} />);
    expect(screen.getByText("Overdue")).toBeInTheDocument();
    fireEvent.change(select("Call back"), { target: { value: "DONE" } });
    expect(screen.queryByText("Overdue")).not.toBeInTheDocument();
  });

  it("has no status control on a card the viewer may not change, or on a logged meeting", () => {
    render(
      <StatusColumns
        items={[
          card({ id: "a", title: "Theirs", canEdit: false }),
          card({ id: "b", title: "Logged call", source: "LOGGED_MEETING", type: "MEETING", status: "DONE" }),
        ]}
      />,
    );
    expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
    expect(screen.getByText("Logged")).toBeInTheDocument();
  });

  it("opens a card's details, with edit and delete only where a route exists", () => {
    render(
      <StatusColumns
        items={[
          card({ id: "p", title: "Bayil trip", source: "BUILDING_PLAN", type: "PLAN", kind: null, areaName: "Bayil", buildings: [{ id: "b1", name: "Park Azure", leadId: null }] }),
          card({ id: "t", title: "Send offer" }),
        ]}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Bayil trip" }));
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByRole("link", { name: "Park Azure" })).toHaveAttribute("href", "/work?view=buildings&status=all&q=Park%20Azure");
    expect(within(dialog).getByRole("button", { name: "Edit" })).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "Delete" })).toBeInTheDocument();
    fireEvent.keyDown(dialog, { key: "Escape" });
  });

  it("edits a task through the item route, sending both dates when one changes", async () => {
    fetchMock.mockResolvedValue({ ok: true, status: 200, json: async () => ({}) });
    render(<StatusColumns items={[card({ id: "t", title: "Send offer", dueAt: "2026-12-10T19:59:00.000Z" })]} />);
    fireEvent.click(screen.getByRole("button", { name: "Send offer" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Edit" }));
    fireEvent.change(within(dialog).getByLabelText("Title"), { target: { value: "Send the offer" } });
    fireEvent.change(within(dialog).getByLabelText("Time"), { target: { value: "10:00" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("/api/work/items/LEAD_TASK/t");
    expect(init.method).toBe("PATCH");
    expect(JSON.parse(init.body)).toEqual({
      title: "Send the offer", startAt: "2026-12-10T06:00:00.000Z", dueDate: "2026-12-10T07:00:00.000Z",
    });
    await waitFor(() => expect(refresh).toHaveBeenCalled());
  });

  it("asks before deleting a task, then deletes it", async () => {
    fetchMock.mockResolvedValue({ ok: true, status: 204, json: async () => { throw new Error("no body"); } });
    render(<StatusColumns items={[card({ id: "t", title: "Send offer", source: "ACCOUNT_TASK" })]} />);
    fireEvent.click(screen.getByRole("button", { name: "Send offer" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete" }));
    expect(fetchMock).not.toHaveBeenCalled();
    expect(within(dialog).getByText("Delete this for good?")).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(fetchMock.mock.calls[0][0]).toBe("/api/work/items/ACCOUNT_TASK/t");
    expect(fetchMock.mock.calls[0][1].method).toBe("DELETE");
  });

  it("shows the server's refusal and keeps the dialog open", async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 403, json: async () => ({ error: "forbidden" }) });
    render(<StatusColumns items={[card({ id: "t", title: "Send offer" })]} />);
    fireEvent.click(screen.getByRole("button", { name: "Send offer" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete" }));
    expect(await within(dialog).findByRole("alert")).toBeInTheDocument();
  });

  it("a card the server says cannot be edited opens read-only", async () => {
    render(<StatusColumns items={[card({ id: "t", title: "Theirs", canEdit: false })]} />);
    fireEvent.click(screen.getByRole("button", { name: "Theirs" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).queryByRole("button", { name: "Edit" })).not.toBeInTheDocument();
    expect(within(dialog).queryByRole("button", { name: "Delete" })).not.toBeInTheDocument();
  });

  it("shows a logged meeting's outcome", () => {
    render(
      <StatusColumns
        items={[card({ id: "l", title: "Follow-up call", source: "LOGGED_MEETING", type: "MEETING", status: "DONE", notes: "Agreed to sign" })]}
      />,
    );
    expect(screen.getByText("Agreed to sign")).toBeInTheDocument();
    expect(screen.getByText("Outcome:")).toBeInTheDocument();
  });

  it("deleting a done meeting says the record of it stays", async () => {
    render(<StatusColumns items={[card({ id: "m", title: "Visit", type: "MEETING", kind: "MEETING", status: "DONE" })]} />);
    fireEvent.click(screen.getByRole("button", { name: "Visit" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete" }));
    expect(within(dialog).getByText("Delete this task? The record of the meeting stays in the history.")).toBeInTheDocument();
  });

  it("tells the user a person is not assigned to that lead when reassigning is refused", async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 403, json: async () => ({ error: "assignee_no_access" }) });
    render(<StatusColumns items={[card({ id: "t", title: "Send offer" })]} people={[{ id: "u1", name: "Aysel" }, { id: "u2", name: "Zakir" }]} />);
    fireEvent.click(screen.getByRole("button", { name: "Send offer" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Edit" }));
    fireEvent.change(within(dialog).getByLabelText("Title"), { target: { value: "Send offer now" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    // (A 403 with this code is explained whatever field triggered it.)
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("This person is not assigned to that lead or building.");
  });

  it("editing a plan keeps its typed name and sends no name when only the notes change", async () => {
    fetchMock.mockResolvedValue({ ok: true, status: 200, json: async () => ({}) });
    render(
      <StatusColumns
        items={[card({ id: "p", title: "Bayil VIP trip", source: "BUILDING_PLAN", type: "PLAN", kind: null, areaName: "Bayil", startAt: "2026-12-04T20:00:00.000Z", dueAt: "2026-12-04T20:00:00.000Z" })]}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Bayil VIP trip" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Edit" }));
    expect(within(dialog).getByLabelText("Name")).toHaveValue("Bayil VIP trip");
    fireEvent.change(within(dialog).getByLabelText("Area"), { target: { value: "Yasamal" } });
    fireEvent.change(within(dialog).getByLabelText("Notes"), { target: { value: "n" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(fetchMock.mock.calls[0][0]).toBe("/api/prospect-plans/p");
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ areaName: "Yasamal", notes: "n" });
  });
});
