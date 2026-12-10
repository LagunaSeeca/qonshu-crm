import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { NextRequest } from "next/server";
import type { SessionUser } from "@/lib/auth/guards";

vi.mock("@/db/client", () => ({ prisma: {} }));
vi.mock("@/lib/tenant/unit-counts", () => ({ syncUnitCounts: vi.fn() }));
let mockUser: SessionUser | null = null;
vi.mock("@/lib/auth/session", () => ({ getSessionUser: async () => mockUser }));

import { syncUnitCounts } from "@/lib/tenant/unit-counts";
import { GET } from "./route";
import { POST } from "../../accounts/unit-counts/route";

const SUMMARY = { total: 2, updated: 1, failed: 1, deferred: 0 };
const call = (authorization?: string) =>
  GET(new NextRequest("http://localhost/api/cron/unit-counts", { headers: authorization === undefined ? {} : { authorization } }));

beforeEach(() => {
  vi.mocked(syncUnitCounts).mockReset().mockResolvedValue(SUMMARY);
  mockUser = null;
});
afterEach(() => vi.unstubAllEnvs());

describe("GET /api/cron/unit-counts", () => {
  it("runs for the right bearer and answers with counts only", async () => {
    vi.stubEnv("CRON_SECRET", "s3cret");
    const res = await call("Bearer s3cret");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(SUMMARY);
  });

  it.each([undefined, "", "Bearer", "Bearer ", "s3cret", "Bearer s3cre", "Bearer s3cret2", "Bearer wrong!"])(
    "refuses %j",
    async (header) => {
      vi.stubEnv("CRON_SECRET", "s3cret");
      expect((await call(header)).status).toBe(401);
      expect(syncUnitCounts).not.toHaveBeenCalled();
    },
  );

  it.each([undefined, "", "  "])("refuses everything when CRON_SECRET is %j", async (secret) => {
    vi.stubEnv("CRON_SECRET", secret);
    for (const header of [undefined, "", "Bearer ", "Bearer undefined"]) {
      expect((await call(header)).status).toBe(401);
    }
    expect(syncUnitCounts).not.toHaveBeenCalled();
  });
});

describe("POST /api/accounts/unit-counts", () => {
  const as = (role: SessionUser["role"]): SessionUser => ({ id: "u", companyId: "c1", teamId: "t1", role });

  it("runs for a SUPER_ADMIN, confined to their own company", async () => {
    mockUser = { ...as("SUPER_ADMIN"), teamId: null };
    expect((await POST()).status).toBe(200);
    expect(vi.mocked(syncUnitCounts).mock.calls[0][1]).toEqual({ companyId: "c1" });
  });

  it("refuses everyone else", async () => {
    expect((await POST()).status).toBe(401);
    for (const role of ["COMPANY_ADMIN", "MEMBER", "ONBOARDING", "PARTNER_VIEWER"] as const) {
      mockUser = as(role);
      expect((await POST()).status).toBe(403);
    }
    expect(syncUnitCounts).not.toHaveBeenCalled();
  });
});
