import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {} }) }));
import { Analytics } from "./Analytics";

const data = {
  kpis: { activeUsers: 5, totalUsers: 8, totalDebt: 1200, paymentsCount: 40, paymentsAmount: 9000, utilityCount: 10, utilityAmount: 2000 },
  byMethod: [] as { method: string; count: number; amount: number }[],
  byCategory: [] as { category: string; count: number; amount: number }[],
  trend: [] as { date: string; count: number; amount: number }[],
  topUsers: [] as { name: string; paid: number; debt: number }[],
  installs: { total: 10, ios: 6, android: 4, activated: 7, activationRate: 70 },
};

describe("Analytics", () => {
  it("renders KPI tiles from initialData", () => {
    render(<Analytics accountId="a1" initialData={data} />);
    expect(screen.getByText(/active users/i)).toBeInTheDocument();
    expect(screen.getByText("5")).toBeInTheDocument();
  });

  it("renders empty states for trend and breakdowns without crashing", () => {
    render(<Analytics accountId="a1" initialData={data} />);
    expect(screen.getAllByText(/no data for this range/i).length).toBeGreaterThan(0);
  });

  it("renders installs & activation tiles from initialData", () => {
    render(<Analytics accountId="a1" initialData={data} />);
    expect(screen.getByText(/installs & activation/i)).toBeInTheDocument();
    expect(screen.getByText(/active on app/i)).toBeInTheDocument();
    expect(screen.getByText("10")).toBeInTheDocument();
    expect(screen.getByText(/activation rate/i)).toBeInTheDocument();
    expect(screen.getByText("70%")).toBeInTheDocument();
  });
});

describe("Analytics period", () => {
  afterEach(() => vi.unstubAllGlobals());

  function stubFetch() {
    const urls: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      urls.push(url);
      if (url.includes("/payments")) return Response.json({ rows: [], total: 60, page: 1, pageCount: 3 });
      if (url.includes("/platform-installs")) return Response.json([]);
      return Response.json(data);
    });
    return urls;
  }
  const settled = () => waitFor(() => expect(screen.getByRole("button", { name: "Today" })).toBeEnabled());

  it("opens on this month and offers the shared presets", async () => {
    const urls = stubFetch();
    render(<Analytics accountId="a1" />);
    await settled();
    expect(urls).toContain("/api/accounts/a1/analytics?period=MONTH");
    expect(screen.getByRole("button", { name: "This month" })).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(screen.getByRole("button", { name: "Today" }));
    await settled();
    expect(urls).toContain("/api/accounts/a1/analytics?period=TODAY");
  });

  it("sends a complete custom range, and for a backwards one sends nothing and pages the last good range", async () => {
    const urls = stubFetch();
    render(<Analytics accountId="a1" />);
    await settled();
    fireEvent.change(screen.getByLabelText("From"), { target: { value: "2026-12-01" } });
    fireEvent.change(screen.getByLabelText("To"), { target: { value: "2026-12-05" } });
    await settled();
    expect(urls).toContain("/api/accounts/a1/analytics?period=CUSTOM&from=2026-12-01&to=2026-12-05");

    await waitFor(() => expect(screen.getByRole("button", { name: "Next" })).toBeEnabled());
    urls.length = 0;
    fireEvent.change(screen.getByLabelText("To"), { target: { value: "2026-11-05" } });
    expect(screen.getByRole("alert")).toBeInTheDocument();
    expect(urls).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    await waitFor(() => expect(urls).toHaveLength(1));
    expect(urls[0]).toContain("from=2026-12-01&to=2026-12-05&page=2");
  });
});
