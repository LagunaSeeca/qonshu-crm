import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from "vitest";
import { testPrisma, resetDb } from "@/test/db";
import { makeTeamWithUsers, makeUser, su, buildingKey, confirmedPartnerLink, uniq } from "@/test/fixtures";
import { makePartnerPayment, makePartnerStats } from "@/test/partner-stats-fixture";
import { PartnerApiUnavailableError } from "@/lib/partner-api/errors";
import { ForbiddenError } from "@/lib/auth/guards";
import { resolvePeriod } from "@/lib/reports/period";

vi.mock("@/lib/partner-api/client", () => ({ fetchPartnerStats: vi.fn(), fetchPartnerObjects: vi.fn() }));

import { fetchPartnerStats, fetchPartnerObjects } from "@/lib/partner-api/client";
import { getBuildingUsage, resolveApartments } from "./building-usage";
import { getDashboardStats } from "./dashboard";
import { listAccounts } from "./accounts";
import { maskAccount } from "./account-dto";

describe("resolveApartments", () => {
  it("prefers the API count, falls back to the manual one, and never invents a figure", () => {
    expect(resolveApartments(200, 50)).toEqual({ apartments: 200, source: "api" });
    expect(resolveApartments(0, 50)).toEqual({ apartments: 50, source: "manual" });
    expect(resolveApartments(null, 50)).toEqual({ apartments: 50, source: "manual" });
    expect(resolveApartments(0, null)).toEqual({ apartments: 0, source: "api" });
    expect(resolveApartments(null, null)).toEqual({ apartments: null, source: null });
  });
});

describe("getBuildingUsage", () => {
  let t: Awaited<ReturnType<typeof makeTeamWithUsers>>;

  beforeEach(async () => {
    await resetDb();
    vi.stubEnv("PARTNER_API_KEY", "sk_usage");
    vi.mocked(fetchPartnerStats).mockReset();
    vi.mocked(fetchPartnerObjects).mockReset();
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
    // Users = total_users; penetration = logged_in_users / total_users (NOT / apartments).
    expect(usage[a.id]).toEqual({ appUsers: 17, users: 50, apartments: 200, apartmentsSource: "api", penetration: 34 });
    expect(usage[b.id]).toEqual({ appUsers: 18, users: 60, apartments: 40, apartmentsSource: "api", penetration: 30 });

    const dash = await getDashboardStats(testPrisma, t.suMember, resolvePeriod({ type: "MONTH" }));
    expect(dash.partners.activeAppUsers).toBe(usage[a.id].appUsers! + usage[b.id].appUsers!);
  });

  it("has no figure, rather than 0, for a pending link, an unlinked building and a failed request", async () => {
    const pending = await building("P", t.member.id, { externalPartnerKey: "P", unitCount: 10 });
    const unlinked = await building("U", t.member.id, {});
    const down = await building("D", t.member.id, { ...confirmedPartnerLink("D"), unitCount: 30 });
    vi.mocked(fetchPartnerStats).mockRejectedValue(new PartnerApiUnavailableError());

    const usage = await getBuildingUsage(t.suMember, await listAccounts(testPrisma, t.suMember));
    const none = { appUsers: null, users: null, apartments: null, apartmentsSource: null, penetration: null };
    expect(usage[pending.id]).toEqual(none);
    expect(usage[unlinked.id]).toEqual(none);
    expect(usage[down.id]).toEqual({ appUsers: null, users: null, apartments: 30, apartmentsSource: "api", penetration: null });
    // Only the approved link was ever asked about.
    expect(vi.mocked(fetchPartnerStats).mock.calls.map((c) => c[0].partner)).toEqual(["D"]);
  });

  it("reads the partner API live on every view (no cache), and the consent gate still applies", async () => {
    const a = await building("A", t.member.id, confirmedPartnerLink("A"));
    vi.mocked(fetchPartnerStats).mockResolvedValue(
      makePartnerStats({ total_users: 9, logged_in_users: 5, payments: [makePartnerPayment({ user_name: "Aysel Mammadova" })] }));
    const read = async () => (await getBuildingUsage(t.suMember, await listAccounts(testPrisma, t.suMember)))[a.id].appUsers;

    expect(await read()).toBe(5);
    vi.mocked(fetchPartnerStats).mockResolvedValue(makePartnerStats({ total_users: 9, logged_in_users: 7 }));
    expect(await read()).toBe(7);
    expect(fetchPartnerStats).toHaveBeenCalledTimes(2);

    await testPrisma.account.update({ where: { id: a.id }, data: { partnerLinkConfirmedAt: null } });
    expect(await read()).toBeNull();
  });

  it("counts a COMMERCIAL complex's users (employees + office owners = total_users) and uses the manual apartment count", async () => {
    const sabah = await building("Sabah", t.member.id, { ...confirmedPartnerLink("Sabah"), manualApartmentCount: 120 });
    vi.mocked(fetchPartnerStats).mockResolvedValue(
      makePartnerStats({ total_users: 2280, logged_in_users: 1265 }));
    // The API lists offices, not apartments: a 0 count means "none", so the manual number takes over.
    vi.mocked(fetchPartnerObjects).mockResolvedValue({
      partner: "Sabah", complex_type: "COMMERCIAL",
      buildings: [{ id: 1, name: "B", blocks: [], parkings: [], properties: [], offices: [] }],
    });
    const usage = await getBuildingUsage(t.suMember, await listAccounts(testPrisma, t.suMember));
    expect(usage[sabah.id]).toEqual({ appUsers: 1265, users: 2280, apartments: 120, apartmentsSource: "manual", penetration: 55.5 });
  });

  it("carries no resident data: only integers and a source word", async () => {
    const a = await building("A", t.member.id, confirmedPartnerLink("A"));
    vi.mocked(fetchPartnerStats).mockResolvedValue(
      makePartnerStats({ payments: [makePartnerPayment({ user_name: "Aysel Mammadova" })] }));
    const usage = await getBuildingUsage(t.suMember, await listAccounts(testPrisma, t.suMember));
    expect(JSON.stringify(usage)).not.toContain("Aysel");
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
