import { describe, it, expect, beforeEach, afterAll } from "vitest";
import type { Account, Team, User } from "@prisma/client";
import { testPrisma, resetDb } from "@/test/db";
import { buildingKey, makeCompany, makeTeam, makeUser, su, uniq } from "@/test/fixtures";
import { ForbiddenError, NotFoundError } from "@/lib/auth/guards";
import {
  createAccount, deleteAccount, getAccount, getAccountForView, listAccounts, listAccountsForView, updateAccount,
} from "./accounts";
import { maskAccount } from "./account-dto";
import { addAccountAttachment, listAccountAttachments } from "./account-attachments";
import { getAccountFields, setAccountFieldValue } from "./account-fields";
import { getCompanyAnalytics } from "./company-analytics";
import { getDashboardStats } from "./dashboard";
import { listLeadCards } from "./leads";
import { canEditReadableAccount } from "./scope";
import { getAccountServiceFees, listCompanyServiceFees } from "./service-fees";
import { getAccountSettlement, listCompanySettlements, resolveSettlementPeriod } from "./settlements";
import { createUser, setUserPassword } from "./users";

const RANGE = { from: new Date("2026-01-01"), to: new Date("2026-02-01") };

function building(team: Team, manager: User): Promise<Account> {
  const name = uniq("Tower ");
  return testPrisma.account.create({
    data: {
      companyId: team.companyId, teamId: team.id, accountManagerId: manager.id, name,
      buildingKey: buildingKey(name), monthlyServiceFee: "250.00", status: "ACTIVE",
    },
  });
}

async function world() {
  const company = await makeCompany();
  const teamA = await makeTeam({ companyId: company.id, name: "Team A" });
  const teamB = await makeTeam({ companyId: company.id, name: "Team B" });
  const adminA = await makeUser("COMPANY_ADMIN", teamA);
  const m1 = await makeUser("MEMBER", teamA);
  const m2 = await makeUser("MEMBER", teamB);
  const support = await makeUser("SUPPORT", teamA);
  return {
    teamA, teamB, adminA, m1, m2, support,
    accA: await building(teamA, m1), accB: await building(teamB, m2),
  };
}

let w: Awaited<ReturnType<typeof world>>;
beforeEach(async () => { await resetDb(); w = await world(); });
afterAll(async () => { await testPrisma.$disconnect(); });

describe("SUPPORT", () => {
  it("lists, opens and edits every building, whatever the team", async () => {
    const s = su(w.support);
    expect(s.teamId).toBeNull();
    expect((await listAccountsForView(testPrisma, s)).map((a) => a.id).sort()).toEqual([w.accA.id, w.accB.id].sort());
    for (const a of [w.accA, w.accB]) {
      expect((await updateAccount(testPrisma, s, a.id, { industry: "Homes" })).industry).toBe("Homes");
    }
  });

  it("sees usage analytics with no money key anywhere in the payload", async () => {
    const data = await getCompanyAnalytics(testPrisma, su(w.support), RANGE, { readScope: true });
    expect(data.accountStatuses).toHaveLength(2);
    const member = await getCompanyAnalytics(testPrisma, su(w.m1), RANGE);
    const admin = await getCompanyAnalytics(testPrisma, su(w.adminA), RANGE);
    // Same shape a sales manager gets, and smaller than an admin's: the keys are absent, not zero.
    expect(Object.keys(data.totals).sort()).toEqual(Object.keys(member.totals).sort());
    expect(Object.keys(data.totals).length).toBeLessThan(Object.keys(admin.totals).length);
    expect(JSON.stringify(data.totals)).not.toMatch(/debt|payment|utility|paying/i);
  });

  it("is refused settlements, service fees and files, and gets no fee rate with a building", async () => {
    const s = su(w.support);
    const calls = [
      () => getAccountSettlement(testPrisma, s, w.accA.id, resolveSettlementPeriod({})),
      () => listCompanySettlements(testPrisma, s, resolveSettlementPeriod({})),
      () => getAccountServiceFees(testPrisma, s, w.accA.id),
      () => listCompanyServiceFees(testPrisma, s),
      () => listAccountAttachments(testPrisma, s, w.accA.id),
      () => addAccountAttachment(testPrisma, s, w.accA.id, { filename: "a.txt", mime: "text/plain", bytes: Buffer.from("a") }),
    ];
    for (const call of calls) {
      await expect((async () => call())()).rejects.toBeInstanceOf(ForbiddenError);
    }
    const json = JSON.parse(JSON.stringify(maskAccount(w.accA, s)));
    expect(json).not.toHaveProperty("monthlyServiceFee");
    expect(json).not.toHaveProperty("collectionMode");
  });

  it("never sees a currency field and cannot overwrite one", async () => {
    const def = await testPrisma.accountFieldDef.create({
      data: { companyId: w.teamA.companyId, teamId: w.teamA.id, label: "Deposit", type: "CURRENCY", order: 0 },
    });
    await setAccountFieldValue(testPrisma, su(w.adminA), w.accA.id, def.id, "900");
    const row = (await getAccountFields(testPrisma, su(w.support), w.accA.id)).find((r) => r.fieldDefId === def.id);
    expect(row?.value).toBe("");
    await expect(setAccountFieldValue(testPrisma, su(w.support), w.accA.id, def.id, "")).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("has no CRM or dashboard, and cannot delete a building", async () => {
    const s = su(w.support);
    await expect((async () => listLeadCards(testPrisma, s))()).rejects.toBeInstanceOf(ForbiddenError);
    await expect((async () => getDashboardStats(testPrisma, s, RANGE))()).rejects.toBeInstanceOf(ForbiddenError);
    await expect(deleteAccount(testPrisma, s, w.accA.id)).rejects.toBeInstanceOf(ForbiddenError);
    expect(await testPrisma.account.count()).toBe(2);
  });

  it("creates a building only with a named manager, who decides the team", async () => {
    const s = su(w.support);
    await expect(createAccount(testPrisma, s, { name: uniq("New ") })).rejects.toThrow();
    await expect(createAccount(testPrisma, s, { name: uniq("New "), accountManagerId: w.support.id })).rejects.toThrow();
    expect(await testPrisma.account.count()).toBe(2);
    const made = await createAccount(testPrisma, s, { name: uniq("New "), accountManagerId: w.m2.id });
    expect(made).toMatchObject({ teamId: w.teamB.id, accountManagerId: w.m2.id });
  });

  it("is created by the owner only, always without a team, and a team admin cannot reach its login", async () => {
    const root = { ...su(await makeUser("SUPER_ADMIN")), companyId: w.teamA.companyId };
    const input = () => ({
      name: "S", email: `${uniq("s-")}@test.local`, password: "password1", role: "SUPPORT" as const,
    });
    const u = await createUser(testPrisma, root, input());
    expect(u).toMatchObject({ role: "SUPPORT", teamId: null, companyId: w.teamA.companyId });
    for (const actor of [w.adminA, w.m1]) {
      await expect(createUser(testPrisma, su(actor), input())).rejects.toBeInstanceOf(ForbiddenError);
    }
    // Resetting the password would be as good as creating the login.
    await expect(setUserPassword(testPrisma, su(w.adminA), u.id, "password2")).rejects.toThrow();
  });
});

describe("a team admin reads every building and edits their own team's", () => {
  it("opens another team's building but every write is refused", async () => {
    const a = su(w.adminA);
    expect((await getAccountForView(testPrisma, a, w.accB.id))?.id).toBe(w.accB.id);
    expect(canEditReadableAccount(a, w.accA)).toBe(true);
    expect(canEditReadableAccount(a, w.accB)).toBe(false);
    expect(await getAccount(testPrisma, a, w.accB.id)).toBeNull();
    await expect(updateAccount(testPrisma, a, w.accB.id, { industry: "X" })).rejects.toBeInstanceOf(NotFoundError);
    await expect(deleteAccount(testPrisma, a, w.accB.id)).rejects.toBeInstanceOf(NotFoundError);
  });

  it("does not widen for a member", async () => {
    expect(await getAccountForView(testPrisma, su(w.m1), w.accB.id)).toBeNull();
    expect((await listAccountsForView(testPrisma, su(w.m1))).map((x) => x.id)).toEqual([w.accA.id]);
  });

  it("the dashboard's building tile equals the list, while fees and settlements stay with the team", async () => {
    const a = su(w.adminA);
    const list = await listAccountsForView(testPrisma, a);
    expect(list).toHaveLength(2);
    expect((await getDashboardStats(testPrisma, a, RANGE, { readScope: true })).partners.accounts).toBe(2);
    expect((await getCompanyAnalytics(testPrisma, a, RANGE, { readScope: true })).accountStatuses).toHaveLength(2);
    // The default is the narrow scope, which is what the reports read.
    expect((await getCompanyAnalytics(testPrisma, a, RANGE)).accountStatuses).toHaveLength(1);
    expect((await listAccounts(testPrisma, a)).map((x) => x.id)).toEqual([w.accA.id]);
    const settlements = JSON.stringify(await listCompanySettlements(testPrisma, a, resolveSettlementPeriod({})));
    expect(settlements).toContain(w.accA.id);
    expect(settlements).not.toContain(w.accB.id);
  });
});
