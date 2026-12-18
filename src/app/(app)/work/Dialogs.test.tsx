import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";

const { refresh, toast } = vi.hoisted(() => ({ refresh: vi.fn(), toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {}, refresh }) }));
vi.mock("sonner", () => ({ toast }));

import { NewPlanDialog } from "./NewPlanDialog";
import { TaskDialog } from "./TaskDialog";
import { bakuToday } from "@/lib/baku-time";

const fetchMock = vi.fn();
const bodyOf = (i = 0) => JSON.parse(fetchMock.mock.calls[i][1].body);
const AREAS = [{ key: "bayil", label: "Bayil", count: 2, promotedOnly: false }];

beforeEach(() => {
  fetchMock.mockReset();
  refresh.mockReset();
  toast.success.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

async function chooseArea(label: string) {
  fireEvent.click(screen.getByRole("combobox", { name: "Area" }));
  fireEvent.click(await screen.findByRole("option", { name: new RegExp(label) }));
}

function addBuilding(name: string) {
  const box = screen.getByLabelText("Buildings you will meet");
  fireEvent.change(box, { target: { value: name } });
  fireEvent.keyDown(box, { key: "Enter" });
}

describe("New plan", () => {
  const setup = (props = {}) => render(<NewPlanDialog areaOptions={AREAS} role="MEMBER" openOnMount {...props} />);

  it("sends the area, the buildings added one by one, the dates and a derived name", async () => {
    fetchMock.mockResolvedValue({ ok: true, status: 201, json: async () => ({ id: "p1" }) });
    setup();
    await chooseArea("Bayil");
    addBuilding("Park Azure");
    addBuilding("Tower One");
    // Added but not confirmed with Enter: still counts.
    fireEvent.change(screen.getByLabelText("Buildings you will meet"), { target: { value: "Sea Breeze" } });
    fireEvent.change(screen.getByLabelText(/^From/), { target: { value: "2026-12-05" } });
    fireEvent.change(screen.getByLabelText("To (optional)"), { target: { value: "2026-12-12" } });
    fireEvent.click(screen.getByRole("button", { name: "Create plan" }));

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(fetchMock.mock.calls[0][0]).toBe("/api/prospect-plans");
    expect(bodyOf()).toEqual({
      name: "Bayil, 05 Dec 2026 – 12 Dec 2026",
      areaName: "Bayil",
      startDate: "2026-12-04T20:00:00.000Z",
      endDate: "2026-12-11T20:00:00.000Z",
      buildings: [{ buildingName: "Park Azure" }, { buildingName: "Tower One" }, { buildingName: "Sea Breeze" }],
    });
    await waitFor(() => expect(refresh).toHaveBeenCalled());
    expect(toast.success).toHaveBeenCalledWith("Plan created.");
  });

  it("keeps the area list shut until it is clicked or typed into", async () => {
    setup();
    const area = screen.getByRole("combobox", { name: "Area" });
    fireEvent.focus(area);
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
    fireEvent.change(area, { target: { value: "Ba" } });
    expect(await screen.findByRole("listbox")).toBeInTheDocument();
  });

  it("asks for the area before sending anything", async () => {
    setup();
    fireEvent.click(screen.getByRole("button", { name: "Create plan" }));
    expect(await screen.findByText("Enter the area.")).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("lets a building be removed from the list before saving", async () => {
    setup();
    addBuilding("Park Azure");
    fireEvent.click(screen.getByRole("button", { name: "Remove building Park Azure" }));
    expect(screen.queryByRole("list", { name: "Buildings" })).not.toBeInTheDocument();
  });

  it("names the buildings the register already has, and can drop them from the plan", async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 409, json: async () => ({ error: "conflict", names: ["Park Azure"] }) });
    setup();
    await chooseArea("Bayil");
    addBuilding("Park Azure");
    addBuilding("Tower One");
    fireEvent.change(screen.getByLabelText(/^From/), { target: { value: "2026-12-05" } });
    fireEvent.click(screen.getByRole("button", { name: "Create plan" }));

    const alert = await screen.findByRole("alert");
    expect(within(alert).getByText("These buildings are already in the register:")).toBeInTheDocument();
    expect(within(alert).getByText("Park Azure")).toBeInTheDocument();
    expect(refresh).not.toHaveBeenCalled();

    fireEvent.click(within(alert).getByRole("button", { name: "Remove them from this plan" }));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.getByRole("list", { name: "Buildings" })).not.toHaveTextContent("Park Azure");
    expect(screen.getByRole("list", { name: "Buildings" })).toHaveTextContent("Tower One");
  });

  it("only an admin is asked whose plan it is", () => {
    const { unmount } = setup();
    expect(screen.queryByLabelText(/Person in charge/)).not.toBeInTheDocument();
    unmount();
    setup({ role: "COMPANY_ADMIN", owners: [{ id: "u2", name: "Zakir" }] });
    expect(screen.getByLabelText(/Person in charge/)).toBeInTheDocument();
  });
});

describe("Add task", () => {
  const setup = (props = {}) =>
    render(
      <TaskDialog leads={[{ id: "l1", title: "Park Azure" }]} accounts={[]} people={[{ id: "u1", name: "Me" }]} meId="u1" openOnMount {...props} />,
    );
  const dialog = () => screen.getByRole("dialog");
  const submit = () => fireEvent.click(within(dialog()).getByRole("button", { name: "Add task" }));

  it("asks for the date, then books a plain task by the end of that day", async () => {
    fetchMock.mockResolvedValue({ ok: true, status: 201, json: async () => ({}) });
    setup();
    fireEvent.change(screen.getByLabelText(/^Title/), { target: { value: "Send offer" } });
    submit();
    expect(await screen.findByText("Date is required.")).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText(/^Date/), { target: { value: bakuToday() } });
    submit();
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(fetchMock.mock.calls[0][0]).toBe("/api/work/plan");
    const { dueAt, ...rest } = bodyOf();
    expect(rest).toMatchObject({ mode: "NONE", kind: "TASK", title: "Send offer" });
    expect(dueAt).toBe(new Date(`${bakuToday()}T23:59:00+04:00`).toISOString());
    await waitFor(() => expect(refresh).toHaveBeenCalled());
  });

  it("a meeting is chosen first and needs a time", async () => {
    fetchMock.mockResolvedValue({ ok: true, status: 201, json: async () => ({}) });
    setup();
    fireEvent.click(screen.getByRole("button", { name: "Meeting" }));
    expect(screen.getByRole("button", { name: "Meeting" })).toHaveAttribute("aria-pressed", "true");
    fireEvent.change(screen.getByLabelText(/^Title/), { target: { value: "Visit Park Azure" } });
    submit();
    expect(await screen.findByText("A meeting needs a start time.")).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText(/^Date/), { target: { value: "2026-12-10" } });
    fireEvent.change(screen.getByLabelText(/^Time/), { target: { value: "10:00" } });
    submit();
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(bodyOf()).toMatchObject({ kind: "MEETING", startAt: "2026-12-10T06:00:00.000Z", dueAt: "2026-12-10T07:00:00.000Z" });
    expect(toast.success).toHaveBeenCalledWith("Meeting added.");
  });

  it("opens as a meeting for the old ?plan=1 link", () => {
    setup({ initialKind: "MEETING" });
    expect(screen.getByRole("button", { name: "Meeting" })).toHaveAttribute("aria-pressed", "true");
  });

  it("shows the person picker only when there is someone else to give it to", () => {
    const { unmount } = setup();
    expect(screen.queryByLabelText("Person in charge")).not.toBeInTheDocument();
    unmount();
    setup({ people: [{ id: "u1", name: "Me" }, { id: "u2", name: "Zakir" }] });
    expect(screen.getByLabelText("Person in charge")).toBeInTheDocument();
  });

  it("reports a refusal in the form and keeps it open", async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 500, json: async () => ({ error: "server_error" }) });
    setup();
    fireEvent.change(screen.getByLabelText(/^Title/), { target: { value: "Send offer" } });
    fireEvent.change(screen.getByLabelText(/^Date/), { target: { value: bakuToday() } });
    submit();
    expect(await screen.findByRole("alert")).toHaveTextContent("Failed to add task. Please try again.");
    expect(refresh).not.toHaveBeenCalled();
  });
});
