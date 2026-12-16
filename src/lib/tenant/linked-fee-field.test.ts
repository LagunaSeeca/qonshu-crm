import { describe, it, expect, beforeEach, afterAll } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { testPrisma, resetDb } from "@/test/db";
import { makeTeam, makeUser, su, buildingKey } from "@/test/fixtures";
import { createFieldDef, getAccountFields, setAccountFieldValue } from "./account-fields";
import { setServiceFeeRate } from "./service-fees";
import { ForbiddenError } from "@/lib/auth/guards";

async function setup() {
  const team = await makeTeam({ name: "lf" });
  const admin = await makeUser("COMPANY_ADMIN", team);
  const member = await makeUser("MEMBER", team);
  const owner = await testPrisma.user.create({
    data: { companyId: team.companyId, teamId: null, email: "lf-owner@test.local", passwordHash: "x", name: "Owner", role: "SUPER_ADMIN" },
  });
  const acc = await testPrisma.account.create({
    data: { companyId: team.companyId, teamId: team.id, buildingKey: buildingKey("B"), name: "B", accountManagerId: member.id },
  });
  const def = await createFieldDef(testPrisma, su(admin), { label: " contract VALUE ", type: "CURRENCY" });
  return { team, admin, member, owner, acc, def };
}
const fee = async (id: string) => (await testPrisma.account.findUniqueOrThrow({ where: { id } })).monthlyServiceFee?.toFixed(2) ?? null;

describe("linked monthly service fee field", () => {
  beforeEach(resetDb);
  afterAll(() => testPrisma.$disconnect());

  it("write via the field sets monthlyServiceFee, read shows it, no value row kept", async () => {
    const { owner, admin, acc, def } = await setup();
    await setAccountFieldValue(testPrisma, su(owner), acc.id, def.id, "120.5");
    expect(await fee(acc.id)).toBe("120.50");
    expect(await testPrisma.accountFieldValue.count({ where: { accountId: acc.id } })).toBe(0);
    const row = (await getAccountFields(testPrisma, su(admin), acc.id)).find((r) => r.fieldDefId === def.id);
    expect(row?.value).toBe("120.50");
  });

  it("write via the rate endpoint service shows in the field; clearing either clears both", async () => {
    const { owner, admin, acc, def } = await setup();
    await setServiceFeeRate(testPrisma, su(owner), acc.id, "300");
    expect((await getAccountFields(testPrisma, su(admin), acc.id))[0].value).toBe("300.00");
    await setAccountFieldValue(testPrisma, su(owner), acc.id, def.id, "");
    expect(await fee(acc.id)).toBeNull();
    expect((await getAccountFields(testPrisma, su(admin), acc.id))[0].value).toBe("");
    await setServiceFeeRate(testPrisma, su(owner), acc.id, "50");
    await setServiceFeeRate(testPrisma, su(owner), acc.id, null);
    expect((await getAccountFields(testPrisma, su(admin), acc.id))[0].value).toBe("");
  });

  it("rejects an invalid amount through the field", async () => {
    const { owner, acc, def } = await setup();
    await expect(setAccountFieldValue(testPrisma, su(owner), acc.id, def.id, "abc")).rejects.toThrow();
    expect(await fee(acc.id)).toBeNull();
  });

  it("money gate: member and admin cannot write; ONBOARDING reads blank", async () => {
    const { team, owner, admin, member, acc, def } = await setup();
    await setServiceFeeRate(testPrisma, su(owner), acc.id, "99");
    await expect(setAccountFieldValue(testPrisma, su(member), acc.id, def.id, "1")).rejects.toBeInstanceOf(ForbiddenError);
    await expect(setAccountFieldValue(testPrisma, su(admin), acc.id, def.id, "1")).rejects.toBeInstanceOf(ForbiddenError);
    expect(await fee(acc.id)).toBe("99.00");
    const ob = await makeUser("ONBOARDING", team);
    await testPrisma.accountAssignment.create({ data: { companyId: team.companyId, accountId: acc.id, userId: ob.id } });
    expect((await getAccountFields(testPrisma, su(ob), acc.id))[0].value).toBe("");
    await expect(setAccountFieldValue(testPrisma, su(ob), acc.id, def.id, "1")).rejects.toThrow();
  });

  it("migration backfill: parses good values, skips bad ones and existing fees, renames def", async () => {
    const { team, member, owner, admin } = await setup();
    await testPrisma.accountFieldDef.deleteMany({});
    const d = await testPrisma.accountFieldDef.create({ data: { companyId: team.companyId, teamId: team.id, label: "Contract value", type: "CURRENCY", order: 0 } });
    const mk = async (n: string, v: string, existing?: string) => {
      const a = await testPrisma.account.create({
        data: { companyId: team.companyId, teamId: team.id, buildingKey: buildingKey(n), name: n, accountManagerId: member.id, monthlyServiceFee: existing ?? null },
      });
      await testPrisma.accountFieldValue.create({ data: { companyId: team.companyId, accountId: a.id, fieldDefId: d.id, value: v } });
      return a.id;
    };
    const ok = await mk("ok", " 1500.5 "), bad = await mk("bad", "1,5 AZN"), zero = await mk("zero", "0"), neg = await mk("neg", "-5"), has = await mk("has", "700", "100");
    const dir = readdirSync("prisma/migrations").find((n) => n.endsWith("linked_monthly_service_fee_field"))!;
    const sql = readFileSync(`prisma/migrations/${dir}/migration.sql`, "utf8").replace(/^BEGIN;|COMMIT;$/gm, "");
    for (const stmt of sql.split(/;\s*\n/).map((s) => s.replace(/^--.*$/gm, "").trim()).filter(Boolean)) await testPrisma.$executeRawUnsafe(stmt);
    expect(await fee(ok)).toBe("1500.50");
    for (const id of [bad, zero, neg]) expect(await fee(id)).toBeNull();
    expect(await fee(has)).toBe("100.00");
    expect(await testPrisma.accountFieldValue.count()).toBe(0);
    expect((await testPrisma.accountFieldDef.findUniqueOrThrow({ where: { id: d.id } })).label).toBe("Monthly service fee");
    void owner; void admin;
  });
});
