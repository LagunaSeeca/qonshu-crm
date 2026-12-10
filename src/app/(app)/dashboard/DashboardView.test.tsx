import { describe, it, expect } from "vitest";
import { render, screen, within } from "@testing-library/react";
import { DashboardView, type DashboardStatsNoMoney } from "./DashboardView";

const stats = (openLeadsByStage?: DashboardStatsNoMoney["sales"]["openLeadsByStage"]): DashboardStatsNoMoney => ({
  sales: { openLeads: 7, wonInPeriod: 1, openLeadsByStage },
  activity: { meetingsDone: 0, openTasks: 0, overdueTasks: 0 },
  links: { openLeads: "/crm/list?status=open", won: "/crm/list?status=won", tasks: "/work" },
  partners: {
    accounts: 0, activeAccounts: 0, allAccounts: 0, appUsers: 0, activeAppUsers: 0, engagedUsers: 0,
    appInstalls: 0, installsIos: 0, installsAndroid: 0,
  },
});

describe("Open leads tile", () => {
  it("lists every stage in the order given, zeroes included, each with its own link", () => {
    render(
      <DashboardView
        initialPeriod="MONTH"
        initialStats={stats([
          { stageId: "s1", name: "Fresh", count: 7, href: "/crm/list?stageId=s1" },
          { stageId: "s2", name: "Called", count: 0, href: "/crm/list?stageId=s2" },
        ])}
      />,
    );
    expect(screen.getByRole("link", { name: "Open leads: 7" })).toHaveAttribute("href", "/crm/list?status=open");
    const links = within(screen.getByRole("list", { name: "Open leads by stage" })).getAllByRole("link");
    expect(links.map((l) => [l.textContent, l.getAttribute("href")])).toEqual([
      ["Fresh 7", "/crm/list?stageId=s1"],
      ["Called 0", "/crm/list?stageId=s2"],
    ]);
  });

  it.each([["absent", undefined], ["empty", []]])("keeps the plain tile when the breakdown is %s", (_, byStage) => {
    render(<DashboardView initialPeriod="MONTH" initialStats={stats(byStage)} />);
    expect(screen.queryByRole("list", { name: "Open leads by stage" })).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Open leads/ })).toHaveAttribute("href", "/crm/list?status=open");
  });
});
