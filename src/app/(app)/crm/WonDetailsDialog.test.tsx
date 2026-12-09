import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { buildWonDetails, WonDetailsDialog } from "./WonDetailsDialog";

describe("buildWonDetails", () => {
  it("maps Yes / No / Not sure to true / false / null — Not sure is NOT false", () => {
    expect(buildWonDetails("yes", "SELF")).toEqual({ ok: true, value: { takesOnlinePayments: true, collectionMode: "SELF" } });
    const no = buildWonDetails("no", null);
    const unsure = buildWonDetails("unsure", null);
    expect(no.ok && no.value.takesOnlinePayments).toBe(false);
    expect(unsure.ok && unsure.value.takesOnlinePayments).toBeNull();
  });

  it("requires an answer, and a collection answer only for Yes", () => {
    expect(buildWonDetails(null, null).ok).toBe(false);
    expect(buildWonDetails("yes", null).ok).toBe(false);
  });
});

describe("WonDetailsDialog", () => {
  function setup() {
    const onConfirm = vi.fn();
    render(<WonDetailsDialog open stageName="Won" onCancel={vi.fn()} onConfirm={onConfirm} />);
    return { onConfirm };
  }

  it("preselects nothing and refuses to continue unanswered", () => {
    const { onConfirm } = setup();
    expect(screen.getAllByRole("radio").every((r) => r.getAttribute("aria-checked") === "false")).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it("asks who collects only after Yes, and sends null for Not sure", () => {
    const { onConfirm } = setup();
    expect(screen.queryByText("Do we collect on their behalf?")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("radio", { name: "Yes" }));
    expect(screen.getByText("Do we collect on their behalf?")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("radio", { name: "Not sure" }));
    expect(screen.queryByText("Do we collect on their behalf?")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(onConfirm.mock.calls[0][0].takesOnlinePayments).toBeNull();
  });
});
