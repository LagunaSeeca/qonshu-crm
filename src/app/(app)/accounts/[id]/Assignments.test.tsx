import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
const refresh = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
import { toast } from "sonner";
import { Assignments } from "./Assignments";

const assignees = [
  { userId: "u1", name: "Aysel", role: "ONBOARDING" },
  { userId: "u2", name: "Bakhtiyar", role: "MEMBER" },
];
const candidates = [{ id: "u3", name: "Camal", role: "MEMBER" }];

const fetchMock = vi.fn();
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("fetch", fetchMock);
});
const respond = (status: number) => fetchMock.mockResolvedValue({ ok: status < 300, status, json: async () => ({}) });

describe("Assignments", () => {
  it("lists assignees with name and role", () => {
    render(<Assignments accountId="a1" assignees={assignees} />);
    expect(screen.getByText("Aysel")).toBeInTheDocument();
    expect(screen.getByText("Onboarding")).toBeInTheDocument();
    expect(screen.getByText("Sales member")).toBeInTheDocument();
  });

  it("is read-only when candidates is ABSENT: no remove, no add", () => {
    render(<Assignments accountId="a1" assignees={assignees} />);
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
    expect(screen.queryByText(/grant access/i)).not.toBeInTheDocument();
  });

  it("manages when candidates is an empty array, and says nobody is left", () => {
    render(<Assignments accountId="a1" assignees={assignees} candidates={[]} />);
    expect(screen.getByRole("button", { name: "Remove Aysel" })).toBeInTheDocument();
    expect(screen.getByText(/no one else is available/i)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /grant access/i })).not.toBeInTheDocument();
  });

  it("empty state: read-only viewer gets no grant wording; manager sees it once", () => {
    const { unmount } = render(<Assignments accountId="a1" assignees={[]} />);
    expect(screen.getByText(/nobody is assigned/i)).toBeInTheDocument();
    expect(screen.queryByText(/grants them access/i)).not.toBeInTheDocument();
    unmount();
    render(<Assignments accountId="a1" assignees={[]} candidates={candidates} />);
    expect(screen.getByText(/adding a person grants them access to this building/i)).toBeInTheDocument();
  });

  it("states that adding grants access, and Grant is disabled until someone is picked", () => {
    render(<Assignments accountId="a1" assignees={assignees} candidates={candidates} />);
    expect(screen.getByText(/adding a person grants them access/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /grant access/i })).toBeDisabled();
  });

  it("remove needs a confirm step, then DELETEs and refreshes", async () => {
    respond(200);
    render(<Assignments accountId="a1" assignees={assignees} candidates={[]} />);
    fireEvent.click(screen.getByRole("button", { name: "Remove Aysel" }));
    expect(fetchMock).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Confirm removing Aysel" }));
    await waitFor(() => expect(refresh).toHaveBeenCalled());
    expect(fetchMock).toHaveBeenCalledWith("/api/accounts/a1/assignments/u1", { method: "DELETE" });
    expect(toast.success).toHaveBeenCalled();
  });

  it("cancel aborts a removal without a request", () => {
    render(<Assignments accountId="a1" assignees={assignees} candidates={[]} />);
    fireEvent.click(screen.getByRole("button", { name: "Remove Aysel" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(fetchMock).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Remove Aysel" })).toBeInTheDocument();
  });

  it("403 on remove shows our own copy and does not refresh", async () => {
    respond(403);
    render(<Assignments accountId="a1" assignees={assignees} candidates={[]} />);
    fireEvent.click(screen.getByRole("button", { name: "Remove Aysel" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm removing Aysel" }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(expect.stringMatching(/do not have permission/i)));
    expect(refresh).not.toHaveBeenCalled();
  });

  it("404 on remove says it no longer exists and refreshes the stale list", async () => {
    respond(404);
    render(<Assignments accountId="a1" assignees={assignees} candidates={[]} />);
    fireEvent.click(screen.getByRole("button", { name: "Remove Aysel" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm removing Aysel" }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(expect.stringMatching(/no longer exists/i)));
    expect(refresh).toHaveBeenCalled();
  });
});
