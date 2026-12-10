import { describe, it, expect } from "vitest";
import { render, screen, within } from "@testing-library/react";
import { AccountTable, type AccountRow } from "./AccountTable";

const row = (over: Partial<AccountRow> = {}): AccountRow => ({
  id: "1", name: "Partner Co", status: "ACTIVE", managerName: "M1", ...over,
});
const cells = (name: string) =>
  within(screen.getByText(name).closest("tr")!).getAllByRole("cell").map((c) => c.textContent);

describe("AccountTable", () => {
  it("renders account rows with status + manager", () => {
    render(<AccountTable rows={[row()]} />);
    expect(screen.getByText("Partner Co")).toBeInTheDocument();
    expect(screen.getByText("ACTIVE")).toBeInTheDocument();
  });

  it("shows users, apartments and penetration, with a dash where there is no figure", () => {
    render(
      <AccountTable
        rows={[
          row({ usage: { appUsers: 150, apartments: 100, penetration: 150 } }),
          row({ id: "2", name: "Unlinked", usage: { appUsers: null, apartments: null, penetration: null } }),
          row({ id: "3", name: "Nobody yet", usage: { appUsers: 0, apartments: 10, penetration: 0 } }),
        ]}
      />,
    );
    expect(cells("Partner Co")).toEqual(["Partner Co", "ACTIVE", "150", "100", "150%", "M1"]);
    expect(cells("Unlinked")).toEqual(["Unlinked", "ACTIVE", "—", "—", "—", "M1"]);
    expect(cells("Nobody yet")).toEqual(["Nobody yet", "ACTIVE", "0", "10", "0%", "M1"]);
    expect(screen.queryByText("Industry")).not.toBeInTheDocument();
    expect(screen.getByText("Penetration %")).toHaveAttribute("title", expect.stringContaining("above 100%"));
  });

  it("shows the list and the apartments while the partner figures are still loading", () => {
    render(<AccountTable rows={[row({ usage: { appUsers: "loading", apartments: 100 } })]} />);
    expect(cells("Partner Co")).toEqual(["Partner Co", "ACTIVE", "", "100", "", "M1"]);
    expect(screen.getAllByLabelText("Loading")).toHaveLength(2);
  });

  it("has no usage columns for a viewer who may not see them", () => {
    render(<AccountTable rows={[row()]} />);
    expect(screen.getAllByRole("columnheader").map((h) => h.textContent)).toEqual(["Name", "Status", "Building manager"]);
  });
});
