import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: () => {}, replace: () => {} }),
  usePathname: () => "/service-fees",
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
import { I18nProvider } from "./client";
import { ServiceFeesView } from "@/app/(app)/service-fees/ServiceFeesView";

describe("a converted screen in Azerbaijani", () => {
  it("shows Azerbaijani labels, months and empty values, and no English column names", () => {
    render(
      <I18nProvider locale="az">
        <ServiceFeesView
          totals={{ billed: 300, paid: 100, outstanding: 200, overdue: 150 }}
          rows={[{ accountId: "a", accountName: "Alpha", monthlyServiceFee: null, billed: 300, paid: 100, outstanding: 200, overdue: 150 }]}
          canPrice
          defaultMonth="2026-11"
        />
      </I18nProvider>,
    );
    expect(screen.getAllByText("Hesablanıb").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Qalıq borc").length).toBeGreaterThan(0);
    expect(screen.getByText("Təyin edilməyib")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Haqları hesabla: .*noyabr/i })).toBeInTheDocument();
    expect(screen.queryByText(/Billed|Paid|Outstanding|Overdue|Not set/)).not.toBeInTheDocument();
  });
});
