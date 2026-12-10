import { describe, it, expect, beforeEach, afterAll } from "vitest";
import type { Team, User } from "@prisma/client";
import { testPrisma, resetDb } from "@/test/db";
import { makeTeam, makeUser, su, uniq, buildingKey } from "@/test/fixtures";
import { NotFoundError } from "@/lib/auth/guards";
import {
  addAccountTask, toggleAccountTask, updateAccountTask, listAccountTasks, isOverdue,
} from "./account-tasks";

// The planner half of account tasks: the two new columns (`kind`, `startAt`), the edit path, and
// the MEETING side effect — ticking a planned meeting done ALSO logs an AccountActivity, because
// the dashboard's `meetingsDone` counts activity rows and not tasks.

async function account(team: Team, manager: User, name: string) {
  return testPrisma.account.create({
    data: {
      companyId: team.companyId, teamId: team.id, buildingKey: buildingKey(`${name}-${uniq()}`),
      name, accountManagerId: manager.id,
    },
  });
}

async function setup() {
  const team = await makeTeam();
  const manager = await makeUser("MEMBER", team);
  const acc = await account(team, manager, "Tower");
  return { team, manager, user: su(manager), acc };
}

const meetingCount = (companyId: string, accountId: string) =>
  testPrisma.accountActivity.count({ where: { companyId, accountId, kind: "MEETING" } });

describe("account tasks", () => {
  beforeEach(resetDb);
  afterAll(() => testPrisma.$disconnect());

  it("plumbs kind and startAt, defaulting to a plain TASK with no start", async () => {
    const { user, acc } = await setup();
    const plain = await addAccountTask(testPrisma, user, acc.id, { title: "QBR prep" });
    expect(plain.kind).toBe("TASK");
    expect(plain.startAt).toBeNull();

    const start = new Date("2026-12-02T09:00:00Z");
    const t = await addAccountTask(testPrisma, user, acc.id, {
      title: "Quarterly review", kind: "MEETING", startAt: start, dueDate: new Date("2026-12-02T10:00:00Z"),
    });
    expect(t.kind).toBe("MEETING");
    expect(t.startAt?.toISOString()).toBe(start.toISOString());
    expect((await listAccountTasks(testPrisma, user, acc.id)).length).toBe(2);
  });

  it("isOverdue is the shared read-time computation", async () => {
    const { user, acc } = await setup();
    const t = await addAccountTask(testPrisma, user, acc.id, { title: "late", dueDate: new Date(Date.now() - 1000) });
    expect(isOverdue(t)).toBe(true);
    expect(isOverdue(await toggleAccountTask(testPrisma, user, t.id, true))).toBe(false);
  });

  it("updateAccountTask edits the time box and leaves unmentioned columns alone", async () => {
    const { user, acc } = await setup();
    const t = await addAccountTask(testPrisma, user, acc.id, {
      title: "Review", kind: "MEETING", startAt: new Date("2026-12-02T09:00:00Z"), dueDate: new Date("2026-12-02T10:00:00Z"),
    });
    const moved = await updateAccountTask(testPrisma, user, t.id, { startAt: new Date("2026-12-04T13:00:00Z") });
    expect(moved.startAt?.toISOString()).toBe(new Date("2026-12-04T13:00:00Z").toISOString());
    expect(moved.title).toBe("Review");
    expect(moved.kind).toBe("MEETING");
    expect(moved.dueDate?.toISOString()).toBe(new Date("2026-12-02T10:00:00Z").toISOString());
    const cleared = await updateAccountTask(testPrisma, user, t.id, { startAt: null });
    expect(cleared.startAt).toBeNull();
  });

  // THE PARENT ACCOUNT IS THE AUTHORIZATION, not the companyId: the same rule toggleAccountTask
  // documents, now applied to the new edit path.
  it("updateAccountTask refuses a task on an account outside the caller's scope", async () => {
    const { user, acc } = await setup();
    const t = await addAccountTask(testPrisma, user, acc.id, { title: "mine" });
    const stranger = await setup();
    await expect(updateAccountTask(testPrisma, stranger.user, t.id, { title: "hijacked" }))
      .rejects.toThrow(NotFoundError);
    expect((await testPrisma.accountTask.findUniqueOrThrow({ where: { id: t.id } })).title).toBe("mine");
  });

  it("ticking a MEETING account task done writes exactly one MEETING AccountActivity, atomically", async () => {
    const { team, user, acc } = await setup();
    // RELATIVE, not a fixed date — see the matching test in tasks.test.ts: the assertion below
    // only means anything while startAt is in the future, so a hard-coded date time-bombs it.
    const futureStart = new Date(Date.now() + 24 * 60 * 60 * 1000);
    const futureEnd = new Date(futureStart.getTime() + 60 * 60 * 1000);
    const t = await addAccountTask(testPrisma, user, acc.id, {
      title: "Quarterly review", kind: "MEETING", startAt: futureStart, dueDate: futureEnd,
    });
    const before = new Date();
    expect((await toggleAccountTask(testPrisma, user, t.id, true)).done).toBe(true);

    const acts = await testPrisma.accountActivity.findMany({ where: { companyId: team.companyId, accountId: acc.id } });
    expect(acts.length).toBe(1);
    expect(acts[0].kind).toBe("MEETING");
    expect(acts[0].body).toBe("Quarterly review");
    expect(acts[0].authorId).toBe(user.id);
    // The COMPLETION MOMENT, not startAt (which is in the future here).
    expect(acts[0].occurredAt.getTime()).toBeGreaterThanOrEqual(before.getTime() - 1000);
    expect(acts[0].occurredAt.getTime()).toBeLessThan(futureStart.getTime());
  });

  it("ticking a meeting already logged by hand adds no AccountActivity, and un-ticking keeps the hand-logged one", async () => {
    const { team, user, acc } = await setup();
    const t = await addAccountTask(testPrisma, user, acc.id, { title: "Kickoff", kind: "MEETING", dueDate: new Date() });
    const manual = await testPrisma.accountActivity.create({
      data: { companyId: team.companyId, accountId: acc.id, authorId: user.id, kind: "MEETING", body: "Kickoff" },
    });
    const meetings = () => testPrisma.accountActivity.findMany({ where: { accountId: acc.id, kind: "MEETING" } });

    expect((await toggleAccountTask(testPrisma, user, t.id, true)).done).toBe(true);
    expect(await meetings()).toEqual([manual]);
    expect((await toggleAccountTask(testPrisma, user, t.id, false)).done).toBe(false);
    expect(await meetings()).toEqual([manual]);
  });

  it("un-ticking removes exactly the AccountActivity ticking wrote, and re-ticking logs it once again", async () => {
    const { team, user, acc } = await setup();
    const t = await addAccountTask(testPrisma, user, acc.id, { title: "Kickoff", kind: "MEETING", dueDate: new Date() });
    const manual = await testPrisma.accountActivity.create({
      data: { companyId: team.companyId, accountId: acc.id, authorId: user.id, kind: "MEETING", body: "Site walk" },
    });
    await toggleAccountTask(testPrisma, user, t.id, true);
    expect(await meetingCount(team.companyId, acc.id)).toBe(2);
    await toggleAccountTask(testPrisma, user, t.id, true);
    expect(await meetingCount(team.companyId, acc.id)).toBe(2);

    await toggleAccountTask(testPrisma, user, t.id, false);
    const left = await testPrisma.accountActivity.findMany({ where: { accountId: acc.id, kind: "MEETING" } });
    expect(left.map((a) => a.id)).toEqual([manual.id]);

    await toggleAccountTask(testPrisma, user, t.id, true);
    expect(await meetingCount(team.companyId, acc.id)).toBe(2);
  });

  // The account-side mirror of the tasks.ts test: de-dup is by source task, never by title.
  it("two meetings with an IDENTICAL title on the same account and day each log their own AccountActivity", async () => {
    const { team, user, acc } = await setup();
    for (let i = 0; i < 2; i++) {
      const t = await addAccountTask(testPrisma, user, acc.id, { title: "Meeting", kind: "MEETING", startAt: new Date(), dueDate: new Date() });
      await toggleAccountTask(testPrisma, user, t.id, true);
    }
    expect(await meetingCount(team.companyId, acc.id)).toBe(2);
  });

  it("ticking a non-MEETING account task logs nothing", async () => {
    const { team, user, acc } = await setup();
    const t = await addAccountTask(testPrisma, user, acc.id, { title: "Send invoice", kind: "EMAIL" });
    await toggleAccountTask(testPrisma, user, t.id, true);
    expect(await testPrisma.accountActivity.count({ where: { companyId: team.companyId, accountId: acc.id } })).toBe(0);
  });

  it("persists notes on create, leaves them alone on a partial edit, and clears them on an explicit null", async () => {
    const { user, acc } = await setup();
    const plain = await addAccountTask(testPrisma, user, acc.id, { title: "no note" });
    expect(plain.notes).toBeNull();

    const t = await addAccountTask(testPrisma, user, acc.id, { title: "with note", notes: "ask for the facilities lead" });
    expect(t.notes).toBe("ask for the facilities lead");
    expect((await testPrisma.accountTask.findUniqueOrThrow({ where: { id: t.id } })).notes).toBe("ask for the facilities lead");

    const retitled = await updateAccountTask(testPrisma, user, t.id, { title: "renamed" });
    expect(retitled.title).toBe("renamed");
    expect(retitled.notes).toBe("ask for the facilities lead");

    const edited = await updateAccountTask(testPrisma, user, t.id, { notes: "new text" });
    expect(edited.notes).toBe("new text");

    const cleared = await updateAccountTask(testPrisma, user, t.id, { notes: null });
    expect(cleared.notes).toBeNull();
    expect(cleared.title).toBe("renamed");
  });
});
