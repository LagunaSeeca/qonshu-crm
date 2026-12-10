import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from "vitest";
import { testPrisma, resetDb } from "@/test/db";
import { makeTeamWithUsers, buildingKey, confirmedPartnerLink, uniq } from "@/test/fixtures";
import type { PartnerObjectsResponse } from "@/lib/partner-api/schema";
import { syncAccountUnitCount, syncUnitCounts } from "./unit-counts";

// The REAL partner client runs here and only global fetch is stubbed, so the JSON-parse and schema
// failures below are the ones production would produce, body quotes included.
const RESIDENT = { name: "Aysel Mammadova", mobile: "+994551234567", debt: 98765.43 };
const PII = [RESIDENT.name, "Aysel", "Mammadova", RESIDENT.mobile, "994551234567", String(RESIDENT.debt), "98765"];

const unit = (id: number) => ({
  id, owner_id: 5000 + id, owner_name: RESIDENT.name, owner_mobile: RESIDENT.mobile,
  debt: RESIDENT.debt, balance: 0, net: -RESIDENT.debt,
});

// `blocks` is the number of apartments in each block; parkings and offices must never be counted.
function objects(blocks: number[]): PartnerObjectsResponse {
  let id = 0;
  return {
    partner: "p", complex_type: "RESIDENTIAL",
    buildings: [{
      id: 1, name: "Building A",
      blocks: blocks.map((n, i) => ({
        id: i, name: `Block ${i}`,
        apartments: Array.from({ length: n }, () => ({ ...unit(++id), apartment_number: String(id) })),
      })),
      parkings: [{ ...unit(900), parking_number: "P-1" }],
      properties: [],
      offices: [{ ...unit(901), office_number: "O-1" }],
    }],
  };
}

type Reply = () => Response | Promise<Response>;
const ok = (body: unknown): Reply => () => Response.json(body);
let replies: Record<string, Reply>;
const requested: string[] = [];

async function building(name: string, opts: { linked?: boolean; confirmed?: boolean; unitCount?: number } = {}) {
  const t = await makeTeamWithUsers();
  const link = confirmedPartnerLink(name);
  return testPrisma.account.create({
    data: {
      companyId: t.companyId, teamId: t.team.id, name, buildingKey: buildingKey(uniq(name)),
      accountManagerId: t.member.id,
      ...(opts.linked === false ? {} : opts.confirmed === false ? { ...link, partnerLinkConfirmedAt: null } : link),
      unitCount: opts.unitCount ?? null,
    },
  });
}
const stored = (id: string) => testPrisma.account.findUniqueOrThrow({ where: { id } });

describe("unit counts", () => {
  const logged: unknown[] = [];

  beforeEach(async () => {
    await resetDb();
    vi.stubEnv("PARTNER_API_KEY", "sk_units");
    vi.stubEnv("PARTNER_API_BASE_URL", "https://partner.test");
    replies = {};
    requested.length = 0;
    logged.length = 0;
    vi.stubGlobal("fetch", async (url: string) => {
      const partner = new URL(url).searchParams.get("partner")!;
      requested.push(partner);
      return replies[partner] ? replies[partner]() : new Response("{}", { status: 503 });
    });
    for (const m of ["log", "info", "warn", "error", "debug"] as const) {
      vi.spyOn(console, m).mockImplementation((...args) => void logged.push(...args));
    }
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });
  afterAll(() => testPrisma.$disconnect());

  it("counts the apartments of every block, and nothing else", async () => {
    const a = await building("Alpha");
    replies.Alpha = ok(objects([3, 4]));
    expect(await syncUnitCounts(testPrisma)).toEqual({ total: 1, updated: 1, failed: 0, deferred: 0 });
    const row = await stored(a.id);
    expect(row.unitCount).toBe(7);
    expect(Math.abs(row.unitCountSyncedAt!.getTime() - Date.now())).toBeLessThan(60_000);
  });

  it("does not bump updatedAt, which orders the Buildings list", async () => {
    const a = await building("Alpha");
    replies.Alpha = ok(objects([1]));
    await syncUnitCounts(testPrisma);
    expect((await stored(a.id)).updatedAt).toEqual(a.updatedAt);
  });

  // THE CONSENT GATE: an unlinked building and one still waiting for approval are never fetched.
  it("never requests a building whose partner link is missing or not approved", async () => {
    const pending = await building("Pending", { confirmed: false });
    const unlinked = await building("Unlinked", { linked: false });
    replies.Pending = ok(objects([9]));
    expect(await syncUnitCounts(testPrisma)).toEqual({ total: 0, updated: 0, failed: 0, deferred: 0 });
    await syncAccountUnitCount(testPrisma, pending.id);
    await syncAccountUnitCount(testPrisma, unlinked.id);
    expect(requested).toEqual([]);
    expect((await stored(pending.id)).unitCount).toBeNull();
  });

  it("a failing building keeps its last good count and does not stop the others", async () => {
    const down = await building("Down", { unitCount: 120 });
    const empty = await building("Empty", { unitCount: 80 });
    const good = await building("Good");
    replies.Empty = ok({ partner: "p", complex_type: "RESIDENTIAL", buildings: [] });
    replies.Good = ok(objects([2]));
    expect(await syncUnitCounts(testPrisma)).toEqual({ total: 3, updated: 1, failed: 2, deferred: 0 });
    expect((await stored(down.id)).unitCount).toBe(120);
    expect((await stored(empty.id)).unitCount).toBe(80);
    expect((await stored(good.id)).unitCount).toBe(2);
  });

  it("drops the count if the link changed while the request was in flight", async () => {
    const a = await building("Alpha");
    replies.Alpha = async () => {
      await testPrisma.account.update({ where: { id: a.id }, data: { partnerLinkConfirmedAt: null } });
      return Response.json(objects([5]));
    };
    expect((await syncUnitCounts(testPrisma)).failed).toBe(1);
    expect((await stored(a.id)).unitCount).toBeNull();
  });

  it("runs at most 4 requests at a time, and defers what the time budget does not reach", async () => {
    let now = 0, peak = 0;
    for (let i = 0; i < 6; i++) {
      await building(`B${i}`);
      replies[`B${i}`] = async () => {
        peak = Math.max(peak, ++now);
        await new Promise((r) => setTimeout(r, 20));
        now--;
        return Response.json(objects([1]));
      };
    }
    expect(await syncUnitCounts(testPrisma, {}, { timeBudgetMs: -1 })).toEqual({ total: 6, updated: 0, failed: 0, deferred: 6 });
    expect((await syncUnitCounts(testPrisma)).updated).toBe(6);
    expect(peak).toBe(4);
  });

  // ONLY THE INTEGER LEAVES THE MODULE. The fixtures put a resident's name, phone and debt in every
  // payload, including two broken ones whose parse errors quote the body.
  it("no resident data reaches the result, the database row or the log, on success or failure", async () => {
    await building("Fine");
    await building("BadJson");
    await building("BadShape");
    replies.Fine = ok(objects([2]));
    replies.BadJson = () => new Response(`${RESIDENT.name} ${RESIDENT.mobile} ${RESIDENT.debt}`, { status: 200 });
    const broken = objects([1]);
    (broken.buildings[0].blocks[0].apartments[0] as unknown as { debt: string }).debt = `${RESIDENT.debt} ${RESIDENT.name}`;
    replies.BadShape = ok(broken);

    const result = await syncUnitCounts(testPrisma);
    expect(result).toEqual({ total: 3, updated: 1, failed: 2, deferred: 0 });
    // An Error serializes to "{}", so the log is flattened through its message, stack and cause too.
    const flat = (v: unknown): string =>
      v instanceof Error ? `${v.message} ${v.stack} ${flat(v.cause)}` : typeof v === "string" ? v : JSON.stringify(v) ?? "";
    expect(logged).toHaveLength(2);
    const everything = [flat(result), ...logged.map(flat), flat(await testPrisma.account.findMany())].join("\n");
    for (const secret of PII) expect(everything).not.toContain(secret);
  });
});
