import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
import { Onboarding, type OnboardingStepData } from "./Onboarding";

function step(o: Partial<OnboardingStepData> & { id: string; title: string }): OnboardingStepData {
  return {
    templateKey: "X", position: 1, done: false, applicable: true, completedAt: null, completedByName: null,
    assigneeId: null, assigneeName: null, dueDate: null, note: null, isCustom: false, ...o,
  };
}
const steps = [
  step({ id: "s1", templateKey: "COLLECT_BUILDING_DATA", title: "Collect data", done: true }),
  step({ id: "s2", templateKey: "PAYMENT_PROVIDER_CONTRACT", title: "Sign payment contract" }),
  step({ id: "s3", templateKey: "TRAIN_MANAGERS", title: "Train manager" }),
  step({ id: "s4", templateKey: null, title: "Custom thing", isCustom: true }),
];
const ok = (body: unknown) => vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => body });
const progress = () => screen.getByTestId("onboarding-progress").textContent;
const mount = (flag: boolean | null) =>
  render(<Onboarding accountId="a1" initialSteps={steps} assignees={[{ id: "u1", name: "Ann" }]} initialTakesOnlinePayments={flag} />);

beforeEach(() => vi.unstubAllGlobals());

describe("Onboarding", () => {
  it("counts the payment step while the flag is unknown or yes", () => {
    mount(null);
    expect(progress()).toBe("1/4");
    expect(screen.queryByText(/not applicable/i)).not.toBeInTheDocument();
  });

  it("cash-only: payment step shown greyed and labelled, excluded from progress", () => {
    mount(false);
    expect(screen.getByText("Not applicable — cash-only")).toBeInTheDocument();
    expect(screen.getByText("Sign payment contract")).toBeInTheDocument();
    expect(screen.getByLabelText("Mark done: Sign payment contract")).toBeDisabled();
    expect(progress()).toBe("1/3");
  });

  it("three-state control sends true/false/null and updates progress", async () => {
    const f = ok({});
    vi.stubGlobal("fetch", f);
    mount(null);
    fireEvent.click(screen.getByRole("radio", { name: "No" }));
    await waitFor(() => expect(progress()).toBe("1/3"));
    expect(f.mock.calls[0][0]).toBe("/api/accounts/a1/onboarding");
    expect(f.mock.calls[0][1].method).toBe("PATCH");
    expect(JSON.parse(f.mock.calls[0][1].body)).toEqual({ takesOnlinePayments: false });
    fireEvent.click(screen.getByRole("radio", { name: "Yes" }));
    await waitFor(() => expect(JSON.parse(f.mock.calls[1][1].body)).toEqual({ takesOnlinePayments: true }));
    fireEvent.click(screen.getByRole("radio", { name: "Unknown" }));
    await waitFor(() => expect(JSON.parse(f.mock.calls[2][1].body)).toEqual({ takesOnlinePayments: null }));
  });

  it("does not flip the flag when the request fails", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false, status: 403, json: async () => ({}) }));
    mount(null);
    fireEvent.click(screen.getByRole("radio", { name: "No" }));
    await waitFor(() => expect(screen.getByRole("radio", { name: "No" })).not.toBeDisabled());
    expect(screen.getByRole("radio", { name: "Unknown" })).toHaveAttribute("aria-checked", "true");
    expect(progress()).toBe("1/4");
  });

  it("ticking a step PATCHes done and applies the response", async () => {
    const f = ok({ ...steps[2], done: true });
    vi.stubGlobal("fetch", f);
    mount(null);
    fireEvent.click(screen.getByLabelText("Mark done: Train manager"));
    await waitFor(() => expect(progress()).toBe("2/4"));
    expect(f.mock.calls[0][0]).toBe("/api/accounts/a1/onboarding/s3");
    expect(JSON.parse(f.mock.calls[0][1].body)).toEqual({ done: true });
  });

  it("only custom steps have a delete button", () => {
    mount(null);
    expect(screen.getByRole("button", { name: "Delete step: Custom thing" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Delete step: Train manager" })).not.toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: /delete step/i })).toHaveLength(1);
  });

  it("deletes a custom step", async () => {
    const f = ok({});
    vi.stubGlobal("fetch", f);
    mount(null);
    fireEvent.click(screen.getByRole("button", { name: "Delete step: Custom thing" }));
    await waitFor(() => expect(screen.queryByText("Custom thing")).not.toBeInTheDocument());
    expect(f.mock.calls[0][1].method).toBe("DELETE");
  });

  it("adds a custom step", async () => {
    const f = ok(step({ id: "s9", templateKey: null, title: "Brand new", isCustom: true }));
    vi.stubGlobal("fetch", f);
    mount(null);
    fireEvent.change(screen.getByLabelText("New step title"), { target: { value: "Brand new" } });
    fireEvent.click(screen.getByRole("button", { name: /add step/i }));
    await screen.findByText("Brand new");
    expect(f.mock.calls[0][1].method).toBe("POST");
    expect(JSON.parse(f.mock.calls[0][1].body)).toEqual({ title: "Brand new" });
    expect(progress()).toBe("1/5");
  });
});
