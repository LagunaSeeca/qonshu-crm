import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from "vitest";
import { testPrisma, resetDb } from "@/test/db";
import { makeTeamWithUsers, makeUser, su, buildingKey, confirmedPartnerLink, uniq } from "@/test/fixtures";
import { makePartnerPayment, makePartnerStats } from "@/test/partner-stats-fixture";
import { PartnerApiUnavailableError } from "@/lib/partner-api/errors";
import { ForbiddenError } from "@/lib/auth/guards";
import { resolvePeriod } from "@/lib/reports/period";

vi.mock("@/lib/partner-api/client", () => ({ fetchPartnerStats: vi.fn() }));
// A Map stands in for Next's data cache so the test can look at exactly what gets stored.
const cache = new Map<string, unknown>();
vi.mock("next/cache", () => ({
  unstable_cache: (fn: () => Promise<unknown>, key: string[]) => async () => {
    const k = key.join("|");
    if (!cache.has(k)) cache.set(k, await fn());
    return cache.get(k);
  },
}));

import { fetchPartnerStats } from "@/lib/partner-api/client";
import { getBuildingUsage } from "./building-usage";
import { getDashboardStats } from "./dashboard";
import { listAccounts } from "./accounts";
import { maskAccount } from "./account-dto";

describe("getBuildingUsage", () => {
  let t: Awaited<ReturnType<typeof makeTeamWithUsers>>;

  beforeEach(async () => {
    await resetDb();
    cache.clear();
    vi.stubEnv("PARTNER_API_KEY", "sk_usage");
    vi.mocked(fetchPartnerStats).mockReset();
    t = await makeTeamWithUsers();
  });
  afterEach(() => vi.unstubAllEnvs());
  afterAll(() => testPrisma.$disconnect());

  const building = (name: string, managerId: string, extra: object) =>
    testPrisma.account.create({
      data: {
        companyId: t.companyId, teamId: t.team.id, name, buildingKey: buildingKey(uniq(name)),
        accountManagerId: managerId, ...extra,
      },
    });

  it("gives users, apartments and the rate, and adds up to the dashboard's active app users", async () => {
    const a = await building("A", t.member.id, { ...confirmedPartnerLink("A"), unitCount: 200 });
    const b = await building("B", t.member.id, { ...confirmedPartnerLink("B"), unitCount: 40 });
    // Every user-like field differs, so picking the wrong one cannot agree by accident.
    vi.mocked(fetchPartnerStats).mockImplementation(async ({ partner }) =>
      partner === "A"
        ? makePartnerStats({ total_users: 50, active_users: 31, logged_in_users: 17, total_installations: 23 })
        : makePartnerStats({ total_users: 60, active_users: 32, logged_in_users: 18, total_installations: 24 }));

    const usage = await getBuildingUsage(t.suMember, await listAccounts(testPrisma, t.suMember));
    expect(usage[a.id]).toEqual({ appUsers: 17, apartments: 200, penetration: 8.5 });
    expect(usage[b.id]).toEqual({ appUsers: 18, apartments: 40, penetration: 45 });

    const dash = await getDashboardStats(testPrisma, t.suMember, resolvePeriod({ type: "MONTH" }));
    expect(dash.partners.activeAppUsers).toBe(usage[a.id].appUsers! + usage[b.id].appUsers!);
  });

  it("has no figure, rather than 0, for a pending link, an unlinked building and a failed request", async () => {
    const pending = await building("P", t.member.id, { externalPartnerKey: "P", unitCount: 10 });
    const unlinked = await building("U", t.member.id, {});
    const down = await building("D", t.member.id, { ...confirmedPartnerLink("D"), unitCount: 30 });
    vi.mocked(fetchPartnerStats).mockRejectedValue(new PartnerApiUnavailableError());

    const usage = await getBuildingUsage(t.suMember, await listAccounts(testPrisma, t.suMember));
    const none = { appUsers: null, apartments: null, penetration: null };
    expect(usage[pending.id]).toEqual(none);
    expect(usage[unlinked.id]).toEqual(none);
    expect(usage[down.id]).toEqual({ appUsers: null, apartments: 30, penetration: null });
    // Only the approved link was ever asked about.
    expect(vi.mocked(fetchPartnerStats).mock.calls.map((c) => c[0].partner)).toEqual(["D"]);
  });

  it("caches the bare number (no payer), and the consent gate still applies to a cached figure", async () => {
    const a = await building("A", t.member.id, confirmedPartnerLink("A"));
    vi.mocked(fetchPartnerStats).mockResolvedValue(
      makePartnerStats({ total_users: 9, logged_in_users: 5, payments: [makePartnerPayment({ user_name: "Aysel Mammadova" })] }));
    const read = async () => (await getBuildingUsage(t.suMember, await listAccounts(testPrisma, t.suMember)))[a.id].appUsers;

    expect(await read()).toBe(5);
    expect(await read()).toBe(5);
    expect(fetchPartnerStats).toHaveBeenCalledTimes(1);
    expect([...cache.values()]).toEqual([5]);
    expect([...cache.keys()].join()).not.toContain("sk_usage");

    await testPrisma.account.update({ where: { id: a.id }, data: { partnerLinkConfirmedAt: null } });
    expect(await read()).toBeNull();
  });

  it("is refused without view_usage_analytics, before any request, and the API row omits the count too", async () => {
    const a = await building("A", t.member.id, { ...confirmedPartnerLink("A"), unitCount: 12 });
    const onboarding = su(await makeUser("ONBOARDING", t.team));
    await expect(getBuildingUsage(onboarding, [a])).rejects.toBeInstanceOf(ForbiddenError);
    expect(fetchPartnerStats).not.toHaveBeenCalled();
    expect(JSON.stringify(maskAccount(a, onboarding))).not.toContain("unitCount");
    expect(maskAccount(a, t.suMember).unitCount).toBe(12);
  });
});
