import type { Prisma } from "@prisma/client";
import { describe, it, expect, beforeEach, afterAll } from "vitest";
import { testPrisma, resetDb } from "@/test/db";
import { makeTeamWithUsers, makeUser, uniq, buildingKey } from "@/test/fixtures";
import { ONBOARDING_TEMPLATE, RETIRED_TEMPLATE_KEYS } from "./onboarding-template";
import { syncOnboardingTemplate } from "./onboarding-seed";

// The reconcile/backfill for the 6-step -> 10-step template rewrite. These tests are the contract
// the production run is judged against, so they assert the things a careless implementation gets
// wrong: never un-ticking (or pre-ticking) anything, never claiming the retired "enter the data"
// step's progress for the five new per-category steps, and never touching a non-ACTIVE account.

beforeEach(async () => { await resetDb(); });
afterAll(async () => { await testPrisma.$disconnect(); });

const RETIRED_KEY = RETIRED_TEMPLATE_KEYS[0]; // ENTER_ADMIN_DATA
const day = (y: number, m: number, d: number) => new Date(Date.UTC(y, m - 1, d));

// The template AS IT SHIPPED, 6 steps, with the keys and order the old code wrote. Hard-coded on
// purpose: the point of the test is to reconcile real legacy rows, so it must NOT be derived from
// the current constant (which would make the test pass by construction).
const OLD_TEMPLATE: { key: string; title: string }[] = [
  { key: "COLLECT_BUILDING_DATA", title: "Collect the building's apartment and building data" },
  { key: "PAYMENT_PROVIDER_CONTRACT", title: "Sign contract with the payment processor" },
  { key: RETIRED_KEY, title: "Enter the building's data into the admin dashboard" },
  { key: "TRAIN_MANAGERS", title: "Train the building manager" },
  { key: "RESIDENT_SMS", title: "Send an SMS to all residents announcing Qonshu is starting" },
  { key: "WHATSAPP_VIDEO", title: "Send the WhatsApp video" },
];

type AccountStatus = "DEMO" | "ACTIVE" | "AT_RISK" | "CHURNED";

async function makeAccount(
  t: { team: { id: string }; companyId: string; member: { id: string } },
  status: AccountStatus = "ACTIVE",
  seededAt: Date | null = day(2020, 1, 1),
) {
  const name = uniq("Bldg ");
  return testPrisma.account.create({
    data: {
      companyId: t.companyId,
      teamId: t.team.id,
      name,
      buildingKey: buildingKey(name),
      accountManagerId: t.member.id,
      status,
      onboardingSeededAt: seededAt,
      // The DB CHECK requires a trial window on DEMO; the sync must never read it.
      ...(status === "DEMO" ? { trialStartsAt: day(2030, 1, 1), trialEndsAt: day(2030, 2, 1) } : {}),
    },
  });
}

async function seedOldSet(accountId: string, companyId: string) {
  await testPrisma.onboardingStep.createMany({
    data: OLD_TEMPLATE.map((s, i) => ({
      companyId, accountId, templateKey: s.key, title: s.title, position: i + 1,
    })),
  });
}

async function addCustom(accountId: string, companyId: string, title: string, position: number) {
  return testPrisma.onboardingStep.create({
    data: { companyId, accountId, templateKey: null, title, position },
  });
}

const sync = (accountId: string) =>
  testPrisma.$transaction((tx) => syncOnboardingTemplate(tx, { id: accountId }));

const rows = (accountId: string) =>
  testPrisma.onboardingStep.findMany({ where: { accountId }, orderBy: { position: "asc" } });

const keysOf = (list: { templateKey: string | null }[]) => list.map((r) => r.templateKey);
const TEMPLATE_KEYS = ONBOARDING_TEMPLATE.map((s) => s.key);

describe("syncOnboardingTemplate", () => {
  it("gives a fresh ACTIVE account with no steps all 10, in template order, all unchecked", async () => {
    const t = await makeTeamWithUsers();
    const account = await makeAccount(t, "ACTIVE");

    const result = await sync(account.id);
    expect(result.status).toBe("SYNCED");
    if (result.status !== "SYNCED") return;
    expect(result.changed).toBe(true);
    expect(result.plan.insert.map((i) => i.templateKey)).toEqual(TEMPLATE_KEYS);

    const list = await rows(account.id);
    expect(list.length).toBe(ONBOARDING_TEMPLATE.length);
    expect(keysOf(list)).toEqual(TEMPLATE_KEYS);
    expect(list.map((r) => r.title)).toEqual(ONBOARDING_TEMPLATE.map((s) => s.title));
    expect(list.map((r) => r.position)).toEqual(ONBOARDING_TEMPLATE.map((_, i) => i + 1));
    // NOTHING is pre-ticked, and no completion metadata is invented.
    expect(list.every((r) => r.done === false)).toBe(true);
    expect(list.every((r) => r.completedAt === null && r.completedById === null)).toBe(true);
    expect(list.every((r) => r.assigneeId === null && r.note === null && r.dueDate === null)).toBe(true);
  });

  it("stamps onboardingSeededAt only when it is null, and never overwrites an existing stamp", async () => {
    const t = await makeTeamWithUsers();
    const stamped = await makeAccount(t, "ACTIVE", day(2020, 1, 1));
    const unstamped = await makeAccount(t, "ACTIVE", null);

    await sync(stamped.id);
    await sync(unstamped.id);

    const a = await testPrisma.account.findUniqueOrThrow({ where: { id: stamped.id } });
    const b = await testPrisma.account.findUniqueOrThrow({ where: { id: unstamped.id } });
    expect(a.onboardingSeededAt?.toISOString()).toBe("2020-01-01T00:00:00.000Z");
    expect(b.onboardingSeededAt).toBeInstanceOf(Date);
  });

  it("is idempotent: a second run leaves byte-identical rows and reports no change", async () => {
    const t = await makeTeamWithUsers();
    const account = await makeAccount(t, "ACTIVE");
    await seedOldSet(account.id, t.companyId);
    await addCustom(account.id, t.companyId, "Chase the building manager", 7);

    await sync(account.id);
    const first = await rows(account.id);

    const second = await sync(account.id);
    expect(second.status).toBe("SYNCED");
    if (second.status !== "SYNCED") return;
    expect(second.changed).toBe(false);
    expect(second.plan.insert).toEqual([]);
    expect(second.plan.update).toEqual([]);
    expect(second.plan.delete).toEqual([]);

    // Byte-identical INCLUDING updatedAt: a no-op run must issue no writes at all, or the
    // @updatedAt column alone would make "idempotent" untrue.
    expect(await rows(account.id)).toEqual(first);

    // And a third, for good measure.
    await sync(account.id);
    expect(await rows(account.id)).toEqual(first);
  });

  it("skips DEMO, AT_RISK and CHURNED accounts entirely", async () => {
    const t = await makeTeamWithUsers();
    for (const status of ["DEMO", "AT_RISK", "CHURNED"] as const) {
      const account = await makeAccount(t, status, null);
      const result = await sync(account.id);
      expect(result.status).toBe("SKIPPED");
      if (result.status !== "SKIPPED") return;
      expect(result.reason).toBe("NOT_ACTIVE");
      expect(result.actualStatus).toBe(status);
      // No steps, and the null stamp is left null: the account is untouched.
      expect(await rows(account.id)).toEqual([]);
      const after = await testPrisma.account.findUniqueOrThrow({ where: { id: account.id } });
      expect(after.onboardingSeededAt).toBeNull();
    }
  });

  it("reconciles the old 6-step set and keeps done, assignee and note on surviving rows", async () => {
    const t = await makeTeamWithUsers();
    const onboarder = await makeUser("ONBOARDING", t.team, { name: "Onboarder" });
    const account = await makeAccount(t, "ACTIVE");
    await seedOldSet(account.id, t.companyId);

    // State on three rows that all survive the rewrite.
    const collect = await testPrisma.onboardingStep.findFirstOrThrow({
      where: { accountId: account.id, templateKey: "COLLECT_BUILDING_DATA" },
    });
    await testPrisma.onboardingStep.update({
      where: { id: collect.id },
      data: { done: true, completedById: onboarder.id, completedAt: day(2026, 3, 1) },
    });
    const train = await testPrisma.onboardingStep.findFirstOrThrow({
      where: { accountId: account.id, templateKey: "TRAIN_MANAGERS" },
    });
    await testPrisma.onboardingStep.update({
      where: { id: train.id },
      data: { assigneeId: onboarder.id, note: "manager is away until April", dueDate: day(2026, 4, 1) },
    });

    const result = await sync(account.id);
    expect(result.status).toBe("SYNCED");
    if (result.status !== "SYNCED") return;
    // Exactly the five new data-entry steps are added. The retired row is gone (untouched), so the
    // old set's 5 surviving rows + 5 new = 10.
    expect(result.plan.insert.map((i) => i.templateKey).sort()).toEqual(
      ["ENTER_APARTMENTS", "ENTER_DEBT_PAYMENTS", "ENTER_NON_RESIDENTIAL", "ENTER_PARKING", "ENTER_RESIDENTS"],
    );

    const list = await rows(account.id);
    expect(keysOf(list)).toEqual(TEMPLATE_KEYS);
    expect(list.map((r) => r.title)).toEqual(ONBOARDING_TEMPLATE.map((s) => s.title));
    expect(list.map((r) => r.position)).toEqual(ONBOARDING_TEMPLATE.map((_, i) => i + 1));

    const byKey = new Map(list.map((r) => [r.templateKey, r]));
    const keptDone = byKey.get("COLLECT_BUILDING_DATA");
    expect(keptDone?.done).toBe(true);
    expect(keptDone?.completedById).toBe(onboarder.id);
    expect(keptDone?.completedAt?.toISOString()).toBe("2026-03-01T00:00:00.000Z");
    expect(keptDone?.id).toBe(collect.id); // the same ROW, not a replacement

    const keptMeta = byKey.get("TRAIN_MANAGERS");
    expect(keptMeta?.id).toBe(train.id);
    expect(keptMeta?.assigneeId).toBe(onboarder.id);
    expect(keptMeta?.note).toBe("manager is away until April");
    expect(keptMeta?.dueDate?.toISOString()).toBe("2026-04-01T00:00:00.000Z");
    expect(keptMeta?.done).toBe(false); // assigning is not finishing

    // Retitled in place where the template reworded a kept key.
    expect(byKey.get("WHATSAPP_VIDEO")?.title).toBe(
      ONBOARDING_TEMPLATE.find((s) => s.key === "WHATSAPP_VIDEO")?.title,
    );

    // Every newly inserted step is unchecked. Specifically: the retired row's state is NOT copied
    // onto the five ENTER_* steps, even when it was done (next test).
    const added = list.filter((r) => r.templateKey?.startsWith("ENTER_"));
    expect(added.length).toBe(5);
    expect(added.every((r) => r.done === false && r.assigneeId === null)).toBe(true);
  });

  it("a DONE retired step survives as a custom step and does not pre-tick the five new ENTER_* steps", async () => {
    const t = await makeTeamWithUsers();
    const onboarder = await makeUser("ONBOARDING", t.team, { name: "Onboarder" });
    const account = await makeAccount(t, "ACTIVE");
    await seedOldSet(account.id, t.companyId);
    const retired = await testPrisma.onboardingStep.findFirstOrThrow({
      where: { accountId: account.id, templateKey: RETIRED_KEY },
    });
    await testPrisma.onboardingStep.update({
      where: { id: retired.id },
      data: { done: true, completedById: onboarder.id, completedAt: day(2026, 2, 2), note: "residents only" },
    });

    const result = await sync(account.id);
    expect(result.status).toBe("SYNCED");
    if (result.status !== "SYNCED") return;
    expect(result.plan.delete).toEqual([]);
    expect(result.plan.demoted.map((d) => d.key)).toEqual([RETIRED_KEY]);

    const list = await rows(account.id);
    expect(list.length).toBe(ONBOARDING_TEMPLATE.length + 1);
    // Template first, the demoted row last.
    expect(keysOf(list)).toEqual([...TEMPLATE_KEYS, null]);

    const survivor = list[list.length - 1];
    expect(survivor.id).toBe(retired.id);
    expect(survivor.templateKey).toBeNull();
    expect(survivor.title).toBe("Enter the building's data into the admin dashboard");
    expect(survivor.done).toBe(true);
    expect(survivor.completedById).toBe(onboarder.id);
    expect(survivor.note).toBe("residents only");
    expect(survivor.position).toBe(ONBOARDING_TEMPLATE.length + 1);

    // The whole point: its done is NOT inherited by the per-category steps.
    expect(list.filter((r) => r.templateKey?.startsWith("ENTER_")).every((r) => !r.done)).toBe(true);
  });

  // "Touched" is four separate things, and getting any one of them wrong silently destroys work,
  // so each is asserted on its own rather than only via `done`.
  const TOUCHES: [string, (onboarderId: string) => Prisma.OnboardingStepUpdateInput][] = [
    ["an assignee", (onboarderId) => ({ assigneeId: onboarderId })],
    ["a note", () => ({ note: "half done" })],
    ["a due date", () => ({ dueDate: day(2026, 5, 5) })],
  ];
  for (const [label, patch] of TOUCHES) {
    it(`a retired step with ${label} survives rather than being deleted`, async () => {
      const t = await makeTeamWithUsers();
      const onboarder = await makeUser("ONBOARDING", t.team, { name: "Onboarder" });
      const account = await makeAccount(t, "ACTIVE");
      await seedOldSet(account.id, t.companyId);
      const retired = await testPrisma.onboardingStep.findFirstOrThrow({
        where: { accountId: account.id, templateKey: RETIRED_KEY },
      });
      await testPrisma.onboardingStep.update({
        where: { id: retired.id },
        data: patch(onboarder.id),
      });

      const result = await sync(account.id);
      expect(result.status).toBe("SYNCED");
      if (result.status !== "SYNCED") return;
      expect(result.plan.delete).toEqual([]);

      const survivor = await testPrisma.onboardingStep.findUnique({ where: { id: retired.id } });
      expect(survivor).not.toBeNull();
      expect(survivor?.templateKey).toBeNull();
      expect(survivor?.position).toBe(ONBOARDING_TEMPLATE.length + 1);
    });
  }

  it("an untouched retired step is deleted", async () => {
    const t = await makeTeamWithUsers();
    const account = await makeAccount(t, "ACTIVE");
    await seedOldSet(account.id, t.companyId);
    const retired = await testPrisma.onboardingStep.findFirstOrThrow({
      where: { accountId: account.id, templateKey: RETIRED_KEY },
    });

    const result = await sync(account.id);
    expect(result.status).toBe("SYNCED");
    if (result.status !== "SYNCED") return;
    expect(result.plan.delete.map((d) => d.key)).toEqual([RETIRED_KEY]);
    expect(result.plan.demoted).toEqual([]);

    expect(await testPrisma.onboardingStep.findUnique({ where: { id: retired.id } })).toBeNull();
    const list = await rows(account.id);
    expect(list.length).toBe(ONBOARDING_TEMPLATE.length);
    expect(keysOf(list)).toEqual(TEMPLATE_KEYS);
  });

  it("custom steps survive, keep their relative order, and sort after the whole template", async () => {
    const t = await makeTeamWithUsers();
    const account = await makeAccount(t, "ACTIVE");
    await seedOldSet(account.id, t.companyId);
    // Added in the old world, so they sit at positions 7 and 8 — i.e. BELOW where the five new
    // template steps need to go.
    const first = await addCustom(account.id, t.companyId, "Collect the gate codes", 7);
    const second = await addCustom(account.id, t.companyId, "Photograph the lobby", 8);

    await sync(account.id);
    const list = await rows(account.id);
    expect(keysOf(list)).toEqual([...TEMPLATE_KEYS, null, null]);

    const tail = list.slice(ONBOARDING_TEMPLATE.length);
    expect(tail.map((r) => r.id)).toEqual([first.id, second.id]);
    expect(tail.map((r) => r.title)).toEqual(["Collect the gate codes", "Photograph the lobby"]);
    expect(tail.map((r) => r.position)).toEqual([
      ONBOARDING_TEMPLATE.length + 1,
      ONBOARDING_TEMPLATE.length + 2,
    ]);
    // Positions are a contiguous 1..N with no duplicates, which is what the UI's ordering assumes.
    expect(list.map((r) => r.position)).toEqual(list.map((_, i) => i + 1));
  });

  it("never writes outside the account it targets", async () => {
    const t = await makeTeamWithUsers();
    const otherTeam = await makeTeamWithUsers();
    const target = await makeAccount(t, "ACTIVE");
    await seedOldSet(target.id, t.companyId);

    // A bystander in the SAME company and one in another, both ACTIVE and both stale.
    const sameCompany = await makeAccount(t, "ACTIVE");
    await seedOldSet(sameCompany.id, t.companyId);
    const otherCompany = await makeAccount(otherTeam, "ACTIVE");
    await seedOldSet(otherCompany.id, otherTeam.companyId);

    const beforeSame = await rows(sameCompany.id);
    const beforeOther = await rows(otherCompany.id);
    const beforeSameAccount = await testPrisma.account.findUniqueOrThrow({ where: { id: sameCompany.id } });

    await sync(target.id);

    expect((await rows(target.id)).length).toBe(ONBOARDING_TEMPLATE.length);
    expect(await rows(sameCompany.id)).toEqual(beforeSame);
    expect(await rows(otherCompany.id)).toEqual(beforeOther);
    expect(await testPrisma.account.findUniqueOrThrow({ where: { id: sameCompany.id } })).toEqual(
      beforeSameAccount,
    );
  });

  it("skips an account that does not exist", async () => {
    const result = await sync("no-such-account-id");
    expect(result.status).toBe("SKIPPED");
    if (result.status !== "SKIPPED") return;
    expect(result.reason).toBe("NOT_FOUND");
  });

  it("leaves an unrecognised templateKey alone, sorted into the custom tail", async () => {
    const t = await makeTeamWithUsers();
    const account = await makeAccount(t, "ACTIVE");
    await seedOldSet(account.id, t.companyId);
    const future = await testPrisma.onboardingStep.create({
      data: {
        companyId: t.companyId, accountId: account.id,
        templateKey: "FROM_A_NEWER_BUILD", title: "Something this build has never heard of",
        position: 7, done: true,
      },
    });

    const result = await sync(account.id);
    expect(result.status).toBe("SYNCED");
    if (result.status !== "SYNCED") return;
    expect(result.plan.unknownKeys).toEqual(["FROM_A_NEWER_BUILD"]);

    const kept = await testPrisma.onboardingStep.findUniqueOrThrow({ where: { id: future.id } });
    expect(kept.templateKey).toBe("FROM_A_NEWER_BUILD"); // NOT rewritten
    expect(kept.done).toBe(true);
    expect(kept.title).toBe("Something this build has never heard of");
    expect(kept.position).toBe(ONBOARDING_TEMPLATE.length + 1);
  });
});
