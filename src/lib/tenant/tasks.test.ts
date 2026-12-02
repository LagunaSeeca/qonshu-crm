import { describe, it, expect, beforeEach, afterAll } from "vitest";
import { testPrisma, resetDb } from "@/test/db";
import { makeTeam, makeUser, su } from "@/test/fixtures";
import { seedTeamStages, listStages } from "./stages";
import { createLead } from "./leads";
import { addTask, toggleTask, updateTask, listTasks, isOverdue, startOfBakuDay } from "./tasks";
import type { SessionUser } from "@/lib/auth/guards";
import { NotFoundError } from "@/lib/auth/guards";

async function lead() {
  const team = await makeTeam();
  const c = { id: team.companyId };
  await seedTeamStages(testPrisma, c.id, team.id);
  const stage = (await listStages(testPrisma, { companyId: c.id, teamId: team.id }))[0];
  const u = await makeUser("MEMBER", team);
  const user: SessionUser = su(u);
  return { c, user, l: await createLead(testPrisma, user, { title: "D", contactName: "C", stageId: stage.id, companyName: "Bldg" }) };
}

describe("tasks", () => {
  beforeEach(resetDb);
  afterAll(() => testPrisma.$disconnect());

  it("adds, toggles, detects overdue", async () => {
    const { user, l } = await lead();
    const t = await addTask(testPrisma, user, l.id, { title: "call", dueDate: new Date(Date.now() - 1000) });
    expect(isOverdue(t)).toBe(true);
    const done = await toggleTask(testPrisma, user, t.id, true);
    expect(done.done).toBe(true);
    expect(isOverdue(done)).toBe(false);
    expect((await listTasks(testPrisma, user, l.id)).length).toBe(1);
  });

  it("plumbs kind and startAt, defaulting to a plain TASK with no start", async () => {
    const { user, l } = await lead();
    const plain = await addTask(testPrisma, user, l.id, { title: "todo" });
    expect(plain.kind).toBe("TASK");
    expect(plain.startAt).toBeNull();
    const start = new Date("2026-12-02T09:00:00Z");
    const end = new Date("2026-12-02T10:00:00Z");
    const meeting = await addTask(testPrisma, user, l.id, { title: "site visit", kind: "MEETING", startAt: start, dueDate: end });
    expect(meeting.kind).toBe("MEETING");
    expect(meeting.startAt?.toISOString()).toBe(start.toISOString());
  });

  it("updateTask edits the time box, leaves unmentioned columns alone, and clears on an explicit null", async () => {
    const { user, l } = await lead();
    const t = await addTask(testPrisma, user, l.id, { title: "visit", kind: "MEETING", startAt: new Date("2026-12-02T09:00:00Z"), dueDate: new Date("2026-12-02T10:00:00Z") });
    const moved = await updateTask(testPrisma, user, t.id, { startAt: new Date("2026-12-03T14:00:00Z") });
    expect(moved.startAt?.toISOString()).toBe(new Date("2026-12-03T14:00:00Z").toISOString());
    expect(moved.title).toBe("visit");
    expect(moved.kind).toBe("MEETING");
    expect(moved.dueDate?.toISOString()).toBe(new Date("2026-12-02T10:00:00Z").toISOString());
    const cleared = await updateTask(testPrisma, user, t.id, { startAt: null, kind: "TASK" });
    expect(cleared.startAt).toBeNull();
    expect(cleared.kind).toBe("TASK");
  });

  it("updateTask applies the parent scope: another member's task is not found", async () => {
    const { user, l } = await lead();
    const t = await addTask(testPrisma, user, l.id, { title: "mine" });
    const stranger = await lead();
    await expect(updateTask(testPrisma, stranger.user, t.id, { title: "hijacked" })).rejects.toThrow(NotFoundError);
    expect((await testPrisma.task.findUniqueOrThrow({ where: { id: t.id } })).title).toBe("mine");
    expect(l.id).toBeTruthy();
  });

  // THE MEETING SIDE EFFECT. The dashboard's meetingsDone counts Activity rows, so ticking a
  // planned meeting has to write one — exactly one, in the same transaction as the `done` flip.
  it("ticking a MEETING task done writes exactly one MEETING Activity, atomically", async () => {
    const { c, user, l } = await lead();
    // RELATIVE, not a fixed date: this test's point is that occurredAt is the completion moment
    // rather than startAt, which only holds while startAt is in the FUTURE. A hard-coded date
    // silently becomes the past and the test starts failing on that day for no real reason.
    const futureStart = new Date(Date.now() + 24 * 60 * 60 * 1000);
    const futureEnd = new Date(futureStart.getTime() + 60 * 60 * 1000);
    const t = await addTask(testPrisma, user, l.id, { title: "Site visit", kind: "MEETING", startAt: futureStart, dueDate: futureEnd });
    const before = new Date();
    const done = await toggleTask(testPrisma, user, t.id, true);
    expect(done.done).toBe(true);

    const acts = await testPrisma.activity.findMany({ where: { companyId: c.id, leadId: l.id, kind: "MEETING" } });
    expect(acts.length).toBe(1);
    expect(acts[0].body).toBe("Site visit");
    expect(acts[0].authorId).toBe(user.id);
    // occurredAt is the COMPLETION MOMENT, not startAt (which is in the future here).
    expect(acts[0].occurredAt.getTime()).toBeGreaterThanOrEqual(before.getTime() - 1000);
    expect(acts[0].occurredAt.getTime()).toBeLessThan(futureStart.getTime());
  });

  it("un-ticking keeps the logged meeting, and re-ticking does not log a second one", async () => {
    const { c, user, l } = await lead();
    const t = await addTask(testPrisma, user, l.id, { title: "Kickoff", kind: "MEETING", dueDate: new Date() });
    await toggleTask(testPrisma, user, t.id, true);
    const count = () => testPrisma.activity.count({ where: { companyId: c.id, leadId: l.id, kind: "MEETING" } });
    expect(await count()).toBe(1);
    // The meeting HAPPENED: un-ticking the to-do does not un-happen it.
    await toggleTask(testPrisma, user, t.id, false);
    expect(await count()).toBe(1);
    await toggleTask(testPrisma, user, t.id, true);
    expect(await count()).toBe(1);
    // A redundant tick of an already-done task is a no-op too.
    await toggleTask(testPrisma, user, t.id, true);
    expect(await count()).toBe(1);
  });

  // THE DEFECT THIS PINS: the un-tick/re-tick guard used to match
  // (companyId, leadId, kind, body) with NO TIME BOUND, and the planner's dialogs pre-fill the SAME
  // default title for every meeting on every lead -- so the second real meeting on a lead, months
  // later, matched the first one's Activity and was silently never logged. meetingsDone undercounted
  // from the second meeting on each lead onward. The guard is now bounded to the current Baku day.
  //
  // The first meeting's Activity is backdated directly rather than by moving the clock: toggleTask
  // stamps `occurredAt: new Date()`, so pushing that row into last month is the same state the
  // November/December scenario produces, without fake timers around a live database.
  it("a second meeting with an IDENTICAL title on the same lead, on a later day, logs its own Activity", async () => {
    const { c, user, l } = await lead();
    const count = () => testPrisma.activity.count({ where: { companyId: c.id, leadId: l.id, kind: "MEETING" } });

    const first = await addTask(testPrisma, user, l.id, { title: "Follow-up meeting", kind: "MEETING", startAt: new Date(), dueDate: new Date() });
    await toggleTask(testPrisma, user, first.id, true);
    expect(await count()).toBe(1);
    await testPrisma.activity.updateMany({
      where: { companyId: c.id, leadId: l.id, kind: "MEETING" },
      data: { occurredAt: new Date("2026-11-04T10:00:00Z") },
    });

    // Same lead, same default title, a different month. This used to write nothing at all.
    const second = await addTask(testPrisma, user, l.id, { title: "Follow-up meeting", kind: "MEETING", startAt: new Date(), dueDate: new Date() });
    await toggleTask(testPrisma, user, second.id, true);
    expect(await count()).toBe(2);

    // ...and the same-day idempotence the guard exists for is untouched: un-tick and re-tick the
    // second task and there is still no third row.
    await toggleTask(testPrisma, user, second.id, false);
    await toggleTask(testPrisma, user, second.id, true);
    expect(await count()).toBe(2);
  });

  it("startOfBakuDay is Baku midnight, including while UTC is still on the previous day", async () => {
    // 22:00Z on 1 Dec is already 02:00 on 2 Dec in Baku, so the day began at 2 Dec 00:00 Baku =
    // 1 Dec 20:00Z. A UTC-day boundary would have answered 1 Dec 00:00Z here.
    expect(startOfBakuDay(new Date("2026-12-01T22:00:00Z")).toISOString()).toBe("2026-12-01T20:00:00.000Z");
    // And just after a Baku midnight it is that same instant, not the one before it.
    expect(startOfBakuDay(new Date("2026-12-01T20:00:01Z")).toISOString()).toBe("2026-12-01T20:00:00.000Z");
    expect(startOfBakuDay(new Date("2026-12-01T19:59:59Z")).toISOString()).toBe("2026-11-30T20:00:00.000Z");
  });

  it("ticking a non-MEETING task logs nothing", async () => {
    const { c, user, l } = await lead();
    const t = await addTask(testPrisma, user, l.id, { title: "Send proposal", kind: "EMAIL" });
    await toggleTask(testPrisma, user, t.id, true);
    expect(await testPrisma.activity.count({ where: { companyId: c.id, leadId: l.id } })).toBe(0);
  });

  it("addTask rejects an assigneeId from another company", async () => {
    const { user, l } = await lead();
    // Create a foreign company user
    const foreignCompany = await testPrisma.company.create({ data: { name: "B", slug: "b-tk-foreign" } });
    const foreignUser = await testPrisma.user.create({ data: { companyId: foreignCompany.id, email: "foreign@b.com", passwordHash: "x", name: "F", role: "MEMBER" } });
    await expect(
      addTask(testPrisma, user, l.id, { title: "call", assigneeId: foreignUser.id }),
    ).rejects.toThrow(NotFoundError);
  });

  it("persists notes on create, leaves them alone on a partial edit, and clears them on an explicit null", async () => {
    const { user, l } = await lead();
    const plain = await addTask(testPrisma, user, l.id, { title: "no note" });
    expect(plain.notes).toBeNull();

    const t = await addTask(testPrisma, user, l.id, { title: "with note", notes: "bring the floor plan" });
    expect(t.notes).toBe("bring the floor plan");
    expect((await testPrisma.task.findUniqueOrThrow({ where: { id: t.id } })).notes).toBe("bring the floor plan");

    // A partial edit that never names `notes` must not blank it.
    const retitled = await updateTask(testPrisma, user, t.id, { title: "renamed" });
    expect(retitled.title).toBe("renamed");
    expect(retitled.notes).toBe("bring the floor plan");

    const edited = await updateTask(testPrisma, user, t.id, { notes: "new text" });
    expect(edited.notes).toBe("new text");

    const cleared = await updateTask(testPrisma, user, t.id, { notes: null });
    expect(cleared.notes).toBeNull();
    expect(cleared.title).toBe("renamed");
  });
});
