import { vi } from "vitest";
import { describe, it, expect } from "vitest";
import { render, screen, within } from "@testing-library/react";
import { AccountTable, buildingTotals, type AccountRow } from "./AccountTable";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }));

const row = (over: Partial<AccountRow> = {}): AccountRow => ({
  id: "1", name: "Partner Co", managerName: "M1", ...over,
});
const usage = (appUsers: number | null, users: number | null, apartments: number | null, penetration: number | null) =>
  ({ appUsers, users, apartments, apartmentsSource: apartments === null ? null : ("api" as const), penetration });
const cells = (name: string) =>
  within(screen.getByText(name).closest("tr")!).getAllByRole("cell").map((c) => c.textContent);

describe("AccountTable", () => {
  it("renders account rows with the manager and no status", () => {
    render(<AccountTable rows={[row()]} />);
    expect(screen.getByText("Partner Co")).toBeInTheDocument();
    expect(screen.queryByText("ACTIVE")).not.toBeInTheDocument();
    expect(screen.queryByText("Status")).not.toBeInTheDocument();
  });

  it("shows app users, users, apartments and penetration, with a dash where there is no figure", () => {
    render(
      <AccountTable
        rows={[
          row({ usage: usage(150, 100, 80, 150) }),
          row({ id: "2", name: "Unlinked", usage: usage(null, null, null, null) }),
          row({ id: "3", name: "Nobody yet", usage: usage(0, 10, 10, 0) }),
        ]}
      />,
    );
    expect(cells("Partner Co")).toEqual(["Partner Co", "150", "100", "80", "150%", "M1"]);
    expect(cells("Unlinked")).toEqual(["Unlinked", "—", "—", "—", "—", "M1"]);
    expect(cells("Nobody yet")).toEqual(["Nobody yet", "0", "10", "10", "0%", "M1"]);
    expect(screen.getByText("Penetration %", { selector: "span[title]" })).toHaveAttribute("title", expect.stringContaining("above 100%"));
  });

  it("shows the list and the apartments while the partner figures are still loading", () => {
    render(<AccountTable rows={[row({ usage: { appUsers: "loading", users: "loading", apartments: 100, apartmentsSource: "manual" } })]} />);
    expect(cells("Partner Co")).toEqual(["Partner Co", "", "", "100", "", "M1"]);
    // 3 cells in the row plus the 3 KPI tiles still waiting on the partner API.
    expect(screen.getAllByLabelText("Loading")).toHaveLength(6);
  });

  it("has no usage columns and no KPI cards for a viewer who may not see them", () => {
    render(<AccountTable rows={[row()]} />);
    expect(screen.getAllByRole("columnheader").map((h) => h.textContent)).toEqual(["Name", "Building manager"]);
    expect(screen.queryByTestId("building-kpis")).not.toBeInTheDocument();
  });

  it("shows the delete button only on rows the viewer may delete", () => {
    render(<AccountTable rows={[row({ canDelete: true }), row({ id: "2", name: "Other" })]} />);
    expect(screen.getAllByRole("button", { name: "Delete building" })).toHaveLength(1);
  });

  it("has no delete column at all when no row can be deleted", () => {
    render(<AccountTable rows={[row()]} />);
    expect(screen.queryByRole("button", { name: "Delete building" })).not.toBeInTheDocument();
  });

  it("KPI cards sum each column; penetration is sum(app users)/sum(users) over buildings with both", () => {
    const rows = [
      row({ usage: usage(10, 100, 50, 10) }),
      row({ id: "2", usage: usage(30, 100, 70, 30) }),
      row({ id: "3", usage: usage(null, null, null, null) }),
      row({ id: "4", usage: usage(5, null, 20, null) }),
    ];
    expect(buildingTotals(rows)).toEqual({ buildings: 4, appUsers: 45, users: 200, apartments: 140, penetration: 20, loading: false });
    render(<AccountTable rows={rows} />);
    const kpis = within(screen.getByTestId("building-kpis"));
    expect(kpis.getByText("Partner Buildings").parentElement!.parentElement!.textContent).toContain("4");
    expect(kpis.getByText("20%")).toBeInTheDocument();
  });
});
