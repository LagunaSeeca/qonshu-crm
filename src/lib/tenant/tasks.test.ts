import { describe, it, expect, beforeEach, afterAll } from "vitest";
import { testPrisma, resetDb } from "@/test/db";
import { makeTeam, makeUser, su } from "@/test/fixtures";
import { seedTeamStages, listStages } from "./stages";
import { createLead } from "./leads";
import { addTask, loggedByHand, toggleTask, updateTask, listTasks, isOverdue } from "./tasks";
import type { SessionUser } from "@/lib/auth/guards";
import { NotFoundError } from "@/lib/auth/guards";

async function lead() {
  const team = await makeTeam();
  const c = { id: team.companyId };
  await seedTeamStages(testPrisma, c.id, team.id);
  const stage = (await listStages(testPrisma, { companyId: c.id, teamId: team.id }))[0];
  const u = await makeUser("MEMBER", team);
  const user: SessionUser = su(u);
  return { c, user, l: await createLead(testPrisma, user, { title: "D", contactName: "C", phone: "+994500000000", stageId: stage.id, companyName: "Bldg" }) };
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

  // A MEETING LOGGED BY HAND IS NOT COUNTED TWICE: ticking the matching task adds nothing, and since
  // the hand-logged row stays unlinked, un-ticking does not delete it.
  it("ticking a meeting already logged by hand adds no Activity, and un-ticking keeps the hand-logged one", async () => {
    const { c, user, l } = await lead();
    const t = await addTask(testPrisma, user, l.id, { title: "Kickoff", kind: "MEETING", dueDate: new Date() });
    const manual = await testPrisma.activity.create({
      data: { companyId: c.id, leadId: l.id, authorId: user.id, kind: "MEETING", body: " kickoff " },
    });
    const meetings = () => testPrisma.activity.findMany({ where: { leadId: l.id, kind: "MEETING" } });

    expect((await toggleTask(testPrisma, user, t.id, true)).done).toBe(true);
    expect(await meetings()).toEqual([manual]);
    expect((await toggleTask(testPrisma, user, t.id, false)).done).toBe(false);
    expect(await meetings()).toEqual([manual]);
  });

  it("matches a hand-logged meeting on the day it was planned for, even when ticked off later", async () => {
    const { c, user, l } = await lead();
    const monday = new Date(Date.now() - 3 * 86400000);
    const t = await addTask(testPrisma, user, l.id, { title: "Kickoff", kind: "MEETING", startAt: monday, dueDate: monday });
    await testPrisma.activity.create({
      data: { companyId: c.id, leadId: l.id, authorId: user.id, kind: "MEETING", body: "Kickoff", occurredAt: monday },
    });
    await toggleTask(testPrisma, user, t.id, true);
    expect(await testPrisma.activity.count({ where: { leadId: l.id, kind: "MEETING" } })).toBe(1);
  });

  it("still logs the meeting when the hand-logged row is another title, day, kind or lead", async () => {
    const { c, user, l } = await lead();
    const other = await lead();
    const base = { companyId: c.id, leadId: l.id, authorId: user.id };
    await testPrisma.activity.createMany({ data: [
      { ...base, kind: "MEETING", body: "Another meeting" },
      { ...base, kind: "MEETING", body: "Kickoff", occurredAt: new Date(Date.now() - 2 * 86400000) },
      { ...base, kind: "NOTE", body: "Kickoff" },
      { companyId: other.c.id, leadId: other.l.id, kind: "MEETING", body: "Kickoff" },
    ] });
    const t = await addTask(testPrisma, user, l.id, { title: "Kickoff", kind: "MEETING", dueDate: new Date() });
    await toggleTask(testPrisma, user, t.id, true);
    expect(await testPrisma.activity.count({ where: { sourceTaskId: t.id } })).toBe(1);
  });

  it("loggedByHand compares Baku days, not UTC ones", () => {
    const now = new Date("2026-12-01T21:00:00Z"); // 01:00 on 2 Dec in Baku
    const task = { title: "Kickoff", startAt: null, dueDate: null };
    const on = (iso: string) => loggedByHand(task, [{ body: "Kickoff", occurredAt: new Date(iso) }], now);
    expect(on("2026-12-02T10:00:00Z")).toBe(true);
    expect(on("2026-12-01T19:00:00Z")).toBe(false);
  });

  it("un-ticking removes exactly the Activity ticking wrote, and re-ticking logs it once again", async () => {
    const { c, user, l } = await lead();
    const t = await addTask(testPrisma, user, l.id, { title: "Kickoff", kind: "MEETING", dueDate: new Date() });
    // Logged by hand under another title: a different meeting, so nothing below may touch it.
    const manual = await testPrisma.activity.create({
      data: { companyId: c.id, leadId: l.id, authorId: user.id, kind: "MEETING", body: "Site walk" },
    });
    const meetings = () => testPrisma.activity.findMany({ where: { companyId: c.id, leadId: l.id, kind: "MEETING" } });

    await toggleTask(testPrisma, user, t.id, true);
    expect((await meetings()).filter((a) => a.sourceTaskId === t.id)).toHaveLength(1);
    expect(await meetings()).toHaveLength(2);
    // A redundant tick of an already-done task is a no-op.
    await toggleTask(testPrisma, user, t.id, true);
    expect(await meetings()).toHaveLength(2);

    await toggleTask(testPrisma, user, t.id, false);
    expect((await meetings()).map((a) => a.id)).toEqual([manual.id]);

    await toggleTask(testPrisma, user, t.id, true);
    expect(await meetings()).toHaveLength(2);
  });

  it("un-ticking removes the logged meeting even if the task was re-typed after it was ticked", async () => {
    const { l, user } = await lead();
    const t = await addTask(testPrisma, user, l.id, { title: "Visit", kind: "MEETING" });
    await toggleTask(testPrisma, user, t.id, true);
    await updateTask(testPrisma, user, t.id, { kind: "CALL" });
    await toggleTask(testPrisma, user, t.id, false);
    expect(await testPrisma.activity.count({ where: { leadId: l.id, kind: "MEETING" } })).toBe(0);
  });

  // THE DEFECT THIS PINS: the de-dup used to match on the TITLE, and the planner's dialogs pre-fill the
  // SAME default title for every meeting, so a second real meeting on a lead could be silently never
  // logged. It is now keyed on the source task, so even two on one day are two meetings.
  it("two meetings with an IDENTICAL title on the same lead and day each log their own Activity", async () => {
    const { c, user, l } = await lead();
    const count = () => testPrisma.activity.count({ where: { companyId: c.id, leadId: l.id, kind: "MEETING" } });
    const mk = () => addTask(testPrisma, user, l.id, { title: "Follow-up meeting", kind: "MEETING", startAt: new Date(), dueDate: new Date() });
    const [first, second] = [await mk(), await mk()];
    await toggleTask(testPrisma, user, first.id, true);
    await toggleTask(testPrisma, user, second.id, true);
    expect(await count()).toBe(2);
    // Un-ticking one leaves the other's record alone.
    await toggleTask(testPrisma, user, second.id, false);
    const left = await testPrisma.activity.findMany({ where: { leadId: l.id, kind: "MEETING" } });
    expect(left.map((a) => a.sourceTaskId)).toEqual([first.id]);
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
