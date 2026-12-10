import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import { LeadReadOnly } from "./LeadReadOnly";

describe("LeadReadOnly", () => {
  it("shows the lead and offers no controls", () => {
    render(
      <LeadReadOnly
        lead={{
          title: "Acme", contactName: "Jane", companyName: "Acme HQ", email: "j@a.com", phone: null,
          priority: "HIGH", source: null, expectedCloseDate: null, ownerName: "Sam", assignees: [],
          teamName: "Baku Sales", stageName: "Proposal", stageType: "OPEN", lostReason: null,
        }}
      />,
    );
    expect(screen.getByText("Acme")).toBeInTheDocument();
    expect(screen.getByText("Acme HQ")).toBeInTheDocument();
    expect(screen.getByText("Sam")).toBeInTheDocument();
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.queryByRole("combobox")).toBeNull();
  });
});
