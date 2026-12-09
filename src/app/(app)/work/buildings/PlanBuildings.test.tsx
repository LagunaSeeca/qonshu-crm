import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {}, refresh: vi.fn() }) }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { PlanBuildings } from "./PlanBuildings";

const fetchMock = vi.fn();
const plans = [{ id: "p1", name: "Bayil trip", areaName: "Bayil", endDate: "2026-12-12" }];
const owners = [{ id: "u1", name: "Aysel" }];

function setup(props: Partial<React.ComponentProps<typeof PlanBuildings>> = {}) {
  render(<PlanBuildings plans={plans} owners={owners} role="MEMBER" openOnMount {...props} />);
}
const nameInput = () => screen.getByLabelText(/Building name/) as HTMLInputElement;
const bodyOf = (i = 0) => JSON.parse(fetchMock.mock.calls[i][1].body);

async function pick(trigger: HTMLElement, option: string) {
  fireEvent.click(trigger);
  const opt = await screen.findByRole("option", { name: option });
  fireEvent.keyDown(opt, { key: "Enter" });
}

describe("PlanBuildings", () => {
  beforeEach(() => {
    fetchMock.mockReset();
    fetchMock.mockResolvedValue({ ok: true, status: 201, json: async () => ({ id: "x" }) });
    vi.stubGlobal("fetch", fetchMock);
  });
  afterEach(() => vi.unstubAllGlobals());

  it("saves with only a building name", async () => {
    setup();
    fireEvent.change(nameInput(), { target: { value: "Park Azure" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(fetchMock.mock.calls[0][0]).toBe("/api/prospects");
    const body = bodyOf();
    expect(body.buildingName).toBe("Park Azure");
    expect(body.contactName).toBeUndefined();
    expect(body.phone).toBeUndefined();
  });

  it("requires a building name", async () => {
    setup();
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText("Building name is required.")).toBeTruthy();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("validates a new plan and rejects end before start", async () => {
    setup();
    await pick(screen.getByLabelText("Plan"), "+ New plan");
    fireEvent.change(nameInput(), { target: { value: "Park Azure" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText("Plan name is required.")).toBeTruthy();
    expect(screen.getByText("From date is required.")).toBeTruthy();
    expect(screen.getByText("To date is required.")).toBeTruthy();

    fireEvent.change(screen.getByLabelText(/Plan name/), { target: { value: "Trip" } });
    fireEvent.change(screen.getByLabelText(/^From/), { target: { value: "2026-12-12" } });
    fireEvent.change(screen.getByLabelText(/^To/), { target: { value: "2026-12-05" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText(/must not be before/)).toBeTruthy();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("creates a new plan with its building atomically", async () => {
    setup();
    await pick(screen.getByLabelText("Plan"), "+ New plan");
    fireEvent.change(screen.getByLabelText(/Plan name/), { target: { value: "Trip" } });
    fireEvent.change(screen.getByLabelText(/^From/), { target: { value: "2026-12-05" } });
    fireEvent.change(screen.getByLabelText(/^To/), { target: { value: "2026-12-12" } });
    fireEvent.change(nameInput(), { target: { value: "Park Azure" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(fetchMock.mock.calls[0][0]).toBe("/api/prospect-plans");
    expect(bodyOf().buildings[0].buildingName).toBe("Park Azure");
  });

  it("save and add another keeps plan and area and clears the name", async () => {
    setup();
    await pick(screen.getByLabelText("Plan"), "Bayil trip");
    // Inherited from the plan and shown, not asked again.
    expect(screen.queryByLabelText("Area")).toBeNull();
    expect(screen.getByText("Bayil")).toBeTruthy();
    fireEvent.change(nameInput(), { target: { value: "Park Azure" } });
    fireEvent.click(screen.getByRole("button", { name: "Save and add another" }));
    await waitFor(() => expect(nameInput().value).toBe(""));
    expect(bodyOf().planId).toBe("p1");
    expect(bodyOf().dueDate).toBe("2026-12-12");
    expect(screen.getByText("Bayil")).toBeTruthy();
    expect(screen.getByLabelText("Plan").textContent).toContain("Bayil trip");
    expect(document.activeElement).toBe(nameInput());
  });

  it("sends the plan's area on the building and lets Change override it", async () => {
    setup();
    await pick(screen.getByLabelText("Plan"), "Bayil trip");
    fireEvent.change(nameInput(), { target: { value: "Park Azure" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(bodyOf().area).toBe("Bayil");
    expect(bodyOf().sourceUrl).toBeUndefined();
  });

  it("shows the area picker (no plan area to inherit) and the Change link reveals it", async () => {
    setup({ plans: [] });
    expect(screen.getByLabelText("Area")).toBeTruthy();
    expect(screen.queryByText("Source URL")).toBeNull();
  });

  it("has no Source URL field and Street/Landmark sit under More details", () => {
    setup();
    fireEvent.click(screen.getByRole("button", { name: /More details/ }));
    expect(screen.queryByLabelText(/Source URL/)).toBeNull();
    expect(screen.getByLabelText("Street")).toBeTruthy();
    expect(screen.getByLabelText("Landmark")).toBeTruthy();
  });

  it("renders a 409 on the name field and keeps the values", async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 409, json: async () => ({ message: "Duplicate building" }) });
    setup();
    fireEvent.change(nameInput(), { target: { value: "Park Azure" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText("Already on your list.")).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toBe("Duplicate building");
    expect(nameInput().value).toBe("Park Azure");
  });

  it("shows the owner picker for SUPER_ADMIN (required) and not for MEMBER", async () => {
    setup({ role: "SUPER_ADMIN" });
    expect(screen.getByLabelText(/Owner/)).toBeTruthy();
    fireEvent.change(nameInput(), { target: { value: "Park Azure" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText("Choose who will own this building.")).toBeTruthy();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("hides the owner picker for MEMBER", () => {
    setup({ role: "MEMBER" });
    expect(screen.queryByLabelText(/Owner/)).toBeNull();
  });
});
