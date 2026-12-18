import { describe, it, expect, beforeEach, afterAll } from "vitest";
import type { Team, User } from "@prisma/client";
import { testPrisma, resetDb } from "@/test/db";
import { makeTeam, makeUser, su, uniq, buildingKey } from "@/test/fixtures";
import { bakuToInstant } from "@/lib/baku-time";
import { errorResponse } from "@/lib/http";
import { ForbiddenError, NotFoundError } from "@/lib/auth/guards";
import { ZodError } from "zod";
import { deleteWorkItem, updateWorkItem } from "./work-items";
import { planFreeEntry } from "./work-plan";
import { getWorkBoard, LOGGED_MEETING_CAP } from "./work-board";
import {
  setWorkItemStatus, readWritableItem, WorkItemParams, WorkStatusBody, WorkStatusChangedError, type EditableWorkSource,
} from "./work-status";
import { workStatus, type WorkStatus } from "@/lib/work-board-types";
import { AssigneeNoAccessError } from "./work-items";
import { toggleTask } from "./tasks";
import { countOverdueMeetings, getOpenWork, getUpcomingMeetings } from "./work";
import { resolveAssignableOwner } from "./scope";
import { createPlan, deletePlan, PlanBuildingsClashError } from "./prospect-plans";

const db = testPrisma;
// A client that is up to date: it sends the status the row really has as `from`.
async function move(d: typeof db, u: Parameters<typeof setWorkItemStatus>[1], src: EditableWorkSource, id: string, st: WorkStatus) {
  const cur = workStatus(await readWritableItem(d, u, src, id));
  return setWorkItemStatus(d, u, src, id, st, cur);
}
const day = (d: string) => new Date(bakuToInstant(d));
const W = (a: string, b: string) => ({ from: day(a), to: day(b) });
const NOW = day("2026-12-10");
const T = (d: string, time = "10:00") => new Date(bakuToInstant(d, time));

async function lead(team: Team, owner: User, title: string) {
  const s = await db.stage.create({ data: { companyId: team.companyId, teamId: team.id, name: "New", order: 0, type: "OPEN" } });
  return db.lead.create({
    data: { companyId: team.companyId, teamId: team.id, buildingKey: buildingKey(`${title}-${uniq()}`), title, contactName: "C", stageId: s.id, ownerId: owner.id },
  });
}
async function account(team: Team, manager: User, name: string) {
  return db.account.create({ data: { companyId: team.companyId, teamId: team.id, buildingKey: buildingKey(`${name}-${uniq()}`), name, accountManagerId: manager.id } });
}
const mkTask = (l: { id: string; companyId: string }, title: string, extra: Record<string, unknown> = {}) =>
  db.task.create({ data: { companyId: l.companyId, leadId: l.id, title, ...extra } });
const titles = (b: { items: { title: string }[] }) => b.items.map((i) => i.title).sort();

async function world() {
  const team = await makeTeam();
  const admin = await makeUser("COMPANY_ADMIN", team, { name: "Adm" });
  const zakir = await makeUser("MEMBER", team, { name: "Zakir" });
  const aysel = await makeUser("MEMBER", team, { name: "Aysel" });
  const other = await makeTeam({ companyId: team.companyId });
  const otherAdmin = await makeUser("COMPANY_ADMIN", other);
  const otherMember = await makeUser("MEMBER", other);
  const foreign = await makeTeam(); // another COMPANY
  const foreignAdmin = await makeUser("COMPANY_ADMIN", foreign);
  return { team, admin, zakir, aysel, other, otherAdmin, otherMember, foreign, foreignAdmin };
}

describe("getWorkBoard", () => {
  beforeEach(resetDb);
  afterAll(() => db.$disconnect());

  it("scopes per role and never shows another team's or company's rows", async () => {
    const w = await world();
    const lz = await lead(w.team, w.zakir, "LZ");
    const la = await lead(w.team, w.aysel, "LA");
    const lo = await lead(w.other, w.otherMember, "LO");
    const lf = await lead(w.foreign, w.foreignAdmin, "LF");
    await mkTask(lz, "z-own");
    await mkTask(la, "a-own");
    await mkTask(la, "a-delegated-to-z", { assigneeId: w.zakir.id });
    await mkTask(lz, "z-delegated-away", { assigneeId: w.aysel.id });
    await mkTask(lo, "other-team");
    await mkTask(lf, "other-company");
    await db.planEntry.create({ data: { companyId: w.team.companyId, teamId: w.team.id, ownerId: w.aysel.id, title: "a-entry" } });
    await db.planEntry.create({ data: { companyId: w.team.companyId, teamId: w.team.id, ownerId: w.zakir.id, title: "z-entry-for-a", assigneeId: w.aysel.id } });

    const member = await getWorkBoard(db, su(w.zakir), null, NOW);
    // a-delegated-to-z sits on a lead Zakir cannot open (leadScopeWhere), so it stays out, as in /work.
    expect(titles(member)).toEqual(["z-own"]);
    expect(member.people).toEqual([{ id: w.zakir.id, name: "Zakir" }]);

    const admin = await getWorkBoard(db, su(w.admin), null, NOW);
    expect(titles(admin)).toEqual(["a-delegated-to-z", "a-entry", "a-own", "z-delegated-away", "z-entry-for-a", "z-own"]);
    expect(admin.people.map((p) => p.name)).toEqual(["Adm", "Aysel", "Zakir"]);
    expect(admin.items.find((i) => i.title === "z-delegated-away")!.personName).toBe("Aysel");
    expect(admin.items.find((i) => i.title === "z-own")!.personName).toBe("Zakir");

    const sa = await makeUser("SUPER_ADMIN");
    const all = await getWorkBoard(db, { ...su(sa), companyId: w.team.companyId }, null, NOW);
    expect(titles(all)).toContain("other-team");
    expect(titles(all)).not.toContain("other-company");
    expect(all.people.length).toBe(5);
  });

  it("window edges fall on Baku midnight, half-open", async () => {
    const w = await world();
    const l = await lead(w.team, w.zakir, "L");
    await mkTask(l, "ends-at-from", { dueDate: day("2026-12-10") });          // in [10,11)
    await mkTask(l, "ends-just-before", { dueDate: new Date(day("2026-12-10").getTime() - 1) }); // 9th 23:59:59
    await mkTask(l, "starts-at-to", { startAt: day("2026-12-11"), dueDate: T("2026-12-11", "12:00") });
    await mkTask(l, "span-over", { startAt: T("2026-12-09"), dueDate: T("2026-12-12") });
    await mkTask(l, "one-date-start", { startAt: T("2026-12-10", "23:59") });
    const b = await getWorkBoard(db, su(w.zakir), W("2026-12-10", "2026-12-11"), NOW);
    expect(titles(b)).toEqual(["ends-at-from", "one-date-start", "span-over"]);
  });

  it("plans: endDate is an inclusive last Baku DAY", async () => {
    const w = await world();
    const mk = (name: string, s: string, e: string) => db.prospectPlan.create({
      data: { companyId: w.team.companyId, teamId: w.team.id, ownerId: w.zakir.id, name, startDate: day(s), endDate: day(e) },
    });
    await mk("ends-on-10", "2026-12-08", "2026-12-10");
    await mk("starts-on-12", "2026-12-12", "2026-12-14");
    await mk("ended-on-9", "2026-12-07", "2026-12-09");
    const onTen = await getWorkBoard(db, su(w.zakir), W("2026-12-10", "2026-12-11"), NOW);
    expect(titles(onTen)).toEqual(["ends-on-10"]);
    const onEleven = await getWorkBoard(db, su(w.zakir), W("2026-12-11", "2026-12-12"), NOW);
    expect(titles(onEleven)).toEqual([]);
    const twelve = await getWorkBoard(db, su(w.zakir), W("2026-12-11", "2026-12-13"), NOW);
    expect(titles(twelve)).toEqual(["starts-on-12"]);
    // late only after its last day has ended: "ends-on-10" with now = 10 Dec is not yet overdue
    expect(onTen.items[0].overdue).toBe(false);
    const later = await getWorkBoard(db, su(w.zakir), W("2026-12-10", "2026-12-11"), day("2026-12-11"));
    expect(later.items[0].overdue).toBe(true);
  });

  it("done and undated rows, and `outside` counts", async () => {
    const w = await world();
    const l = await lead(w.team, w.zakir, "L");
    await mkTask(l, "done-undated", { done: true });
    await mkTask(l, "open-undated");
    await mkTask(l, "open-overdue", { dueDate: T("2026-12-01") });
    await mkTask(l, "open-future", { dueDate: T("2026-12-30") });
    await mkTask(l, "done-old", { done: true, dueDate: T("2026-12-01") });
    await db.planEntry.create({ data: { companyId: w.team.companyId, teamId: w.team.id, ownerId: w.zakir.id, title: "entry-done-undated", done: true, completedAt: T("2026-12-10", "09:00") } });
    await db.prospectPlan.create({ data: { companyId: w.team.companyId, teamId: w.team.id, ownerId: w.zakir.id, name: "plan-undated" } });
    await db.prospectPlan.create({ data: { companyId: w.team.companyId, teamId: w.team.id, ownerId: w.zakir.id, name: "plan-late", startDate: day("2026-12-01"), endDate: day("2026-12-03") } });

    const b = await getWorkBoard(db, su(w.zakir), W("2026-12-10", "2026-12-11"), NOW);
    expect(titles(b)).toEqual(["entry-done-undated"]);
    expect(b.items[0].status).toBe("DONE");
    const z = w.zakir.id;
    expect([...b.outside].sort((a, c) => a.type.localeCompare(c.type))).toEqual([
      { personId: z, type: "PLAN", status: "TODO", overdue: 1, undated: 1 },   // plan-late; plan-undated
      { personId: z, type: "TASK", status: "TODO", overdue: 1, undated: 1 },   // open-overdue; open-undated
    ]);
    const all = await getWorkBoard(db, su(w.zakir), null, NOW);
    expect(all.items.length).toBe(8);
    expect(all.outside).toEqual([]);
  });

  it("logged meetings: history, own only for a member, capped without a window", async () => {
    const w = await world();
    const lz = await lead(w.team, w.zakir, "LZ");
    const la = await lead(w.team, w.aysel, "LA");
    const acc = await account(w.team, w.zakir, "Acc");
    const co = w.team.companyId;
    await db.activity.create({ data: { companyId: co, leadId: lz.id, kind: "MEETING", body: "met-z", authorId: w.zakir.id, occurredAt: T("2026-12-10") } });
    await db.activity.create({ data: { companyId: co, leadId: la.id, kind: "MEETING", body: "met-a", authorId: w.aysel.id, occurredAt: T("2026-12-10") } });
    await db.activity.create({ data: { companyId: co, leadId: la.id, kind: "NOTE", body: "just-a-note", authorId: w.aysel.id, occurredAt: T("2026-12-10") } });
    await db.accountActivity.create({ data: { companyId: co, accountId: acc.id, kind: "MEETING", body: "met-acc", authorId: w.zakir.id, occurredAt: T("2026-12-20") } });
    const z = await getWorkBoard(db, su(w.zakir), W("2026-12-10", "2026-12-11"), NOW);
    expect(titles(z)).toEqual(["met-z"]);
    expect(z.items[0]).toMatchObject({ source: "LOGGED_MEETING", status: "DONE", canEdit: false, personName: "Zakir" });
    const adm = await getWorkBoard(db, su(w.admin), W("2026-12-10", "2026-12-11"), NOW);
    expect(titles(adm)).toEqual(["met-a", "met-z"]);
    expect(titles(await getWorkBoard(db, su(w.zakir), null, NOW))).toEqual(["met-acc", "met-z"]);
    expect(LOGGED_MEETING_CAP).toBe(200);
  });

  it("canEdit agrees with what the status write allows, for every role", async () => {
    const w = await world();
    const l = await lead(w.team, w.zakir, "L");
    const acc = await account(w.team, w.zakir, "Acc");
    await mkTask(l, "t");
    await db.accountTask.create({ data: { companyId: w.team.companyId, accountId: acc.id, title: "at" } });
    await db.planEntry.create({ data: { companyId: w.team.companyId, teamId: w.team.id, ownerId: w.zakir.id, title: "pe" } });
    await db.prospectPlan.create({ data: { companyId: w.team.companyId, teamId: w.team.id, ownerId: w.zakir.id, name: "bp" } });
    await db.activity.create({ data: { companyId: w.team.companyId, leadId: l.id, kind: "MEETING", body: "logged" } });
    const sa = await makeUser("SUPER_ADMIN");
    for (const viewer of [su(w.zakir), su(w.admin), { ...su(sa), companyId: w.team.companyId }]) {
      const b = await getWorkBoard(db, viewer, null, NOW);
      expect(b.items.length).toBe(5);
      for (const i of b.items) {
        if (i.source === "LOGGED_MEETING") {
          expect(i.canEdit).toBe(false);
          expect(WorkItemParams.safeParse({ source: i.source, id: i.id }).success).toBe(false);
          continue;
        }
        // The super admin included: anything a team admin can do, they can.
        expect(i.canEdit, `${viewer.role} ${i.source}`).toBe(true);
        await expect(move(db, viewer, i.source as EditableWorkSource, i.id, "IN_PROGRESS"))
          .resolves.toMatchObject({ status: "IN_PROGRESS" });
      }
    }
  });
});

describe("setWorkItemStatus", () => {
  beforeEach(resetDb);

  it("lead MEETING task: exactly one activity however often DONE is set, removed on leaving DONE", async () => {
    const w = await world();
    const l = await lead(w.team, w.zakir, "L");
    const t = await mkTask(l, "Visit", { kind: "MEETING" });
    const set = (s: "TODO" | "IN_PROGRESS" | "DONE") => move(db, su(w.zakir), "LEAD_TASK", t.id, s);
    const acts = () => db.activity.count({ where: { leadId: l.id, kind: "MEETING" } });
    const row = () => db.task.findUniqueOrThrow({ where: { id: t.id } });

    expect((await set("IN_PROGRESS")).status).toBe("IN_PROGRESS");
    const started = (await row()).startedAt;
    expect(started).not.toBeNull();
    await set("IN_PROGRESS");
    expect((await row()).startedAt).toEqual(started); // not reset
    expect(await acts()).toBe(0);

    await set("DONE"); await set("DONE");
    expect(await acts()).toBe(1);
    expect((await row()).done).toBe(true);

    expect((await set("IN_PROGRESS")).status).toBe("IN_PROGRESS");
    expect(await acts()).toBe(0);
    expect((await row()).done).toBe(false);

    await set("DONE");
    expect(await acts()).toBe(1);
    await set("TODO");
    expect(await acts()).toBe(0);
    expect(await row()).toMatchObject({ done: false, startedAt: null });
    await set("TODO");
    expect(await acts()).toBe(0);
  });

  it("account MEETING task logs one account activity and removes it", async () => {
    const w = await world();
    const acc = await account(w.team, w.zakir, "Acc");
    const t = await db.accountTask.create({ data: { companyId: w.team.companyId, accountId: acc.id, title: "Visit", kind: "MEETING" } });
    const set = (s: "TODO" | "IN_PROGRESS" | "DONE") => move(db, su(w.zakir), "ACCOUNT_TASK", t.id, s);
    await set("DONE"); await set("DONE");
    expect(await db.accountActivity.count({ where: { accountId: acc.id } })).toBe(1);
    await set("IN_PROGRESS");
    expect(await db.accountActivity.count({ where: { accountId: acc.id } })).toBe(0);
    expect(await db.accountTask.findUniqueOrThrow({ where: { id: t.id } })).toMatchObject({ done: false });
    expect((await db.accountTask.findUniqueOrThrow({ where: { id: t.id } })).startedAt).not.toBeNull();
  });

  it("plan entry keeps completedAt in step; building plan sets/clears completedAt and startedAt", async () => {
    const w = await world();
    const e = await db.planEntry.create({ data: { companyId: w.team.companyId, teamId: w.team.id, ownerId: w.zakir.id, title: "pe" } });
    const p = await db.prospectPlan.create({ data: { companyId: w.team.companyId, teamId: w.team.id, ownerId: w.zakir.id, name: "bp" } });
    const u = su(w.zakir);
    await move(db, u, "PLAN_ENTRY", e.id, "DONE");
    const done1 = (await db.planEntry.findUniqueOrThrow({ where: { id: e.id } })).completedAt;
    expect(done1).not.toBeNull();
    await move(db, u, "PLAN_ENTRY", e.id, "DONE");
    expect((await db.planEntry.findUniqueOrThrow({ where: { id: e.id } })).completedAt).toEqual(done1);
    await move(db, u, "PLAN_ENTRY", e.id, "IN_PROGRESS");
    expect(await db.planEntry.findUniqueOrThrow({ where: { id: e.id } })).toMatchObject({ done: false, completedAt: null });

    await move(db, u, "BUILDING_PLAN", p.id, "DONE");
    const row = () => db.prospectPlan.findUniqueOrThrow({ where: { id: p.id } });
    const c1 = (await row()).completedAt;
    expect(c1).not.toBeNull();
    await move(db, u, "BUILDING_PLAN", p.id, "DONE");
    expect((await row()).completedAt).toEqual(c1);
    await move(db, u, "BUILDING_PLAN", p.id, "IN_PROGRESS");
    expect(await row()).toMatchObject({ completedAt: null });
    expect((await row()).startedAt).not.toBeNull();
    await move(db, u, "BUILDING_PLAN", p.id, "TODO");
    expect(await row()).toMatchObject({ completedAt: null, startedAt: null });
    const board = await getWorkBoard(db, u, null, NOW);
    expect(board.items.find((i) => i.source === "BUILDING_PLAN")!.status).toBe("TODO");
  });

  it("answers 404 for out-of-scope and invented ids alike, and writes nothing", async () => {
    const w = await world();
    const mine = await lead(w.team, w.zakir, "Mine");
    const theirs = await lead(w.team, w.aysel, "Theirs");
    const otherLead = await lead(w.other, w.otherMember, "O");
    const tMine = await mkTask(mine, "m");
    const tTheirs = await mkTask(theirs, "t");
    const tOther = await mkTask(otherLead, "o");
    const acc = await account(w.team, w.aysel, "Acc");
    const at = await db.accountTask.create({ data: { companyId: w.team.companyId, accountId: acc.id, title: "at" } });
    const pe = await db.planEntry.create({ data: { companyId: w.team.companyId, teamId: w.team.id, ownerId: w.aysel.id, title: "pe" } });
    const bp = await db.prospectPlan.create({ data: { companyId: w.team.companyId, teamId: w.team.id, ownerId: w.aysel.id, name: "bp" } });
    const z = su(w.zakir);
    const cases: [EditableWorkSource, string][] = [
      ["LEAD_TASK", tTheirs.id], ["LEAD_TASK", tOther.id], ["LEAD_TASK", "nope"],
      ["ACCOUNT_TASK", at.id], ["ACCOUNT_TASK", "nope"],
      ["PLAN_ENTRY", pe.id], ["PLAN_ENTRY", "nope"],
      ["BUILDING_PLAN", bp.id], ["BUILDING_PLAN", "nope"],
    ];
    for (const [src, id] of cases) {
      const err = await move(db, z, src, id, "DONE").catch((e) => e);
      expect(err).toBeInstanceOf(NotFoundError);
      expect(errorResponse(err).status).toBe(404);
    }
    // a team admin of another team cannot reach this team's rows either
    await expect(move(db, su(w.otherAdmin), "LEAD_TASK", tMine.id, "DONE")).rejects.toBeInstanceOf(NotFoundError);
    expect(await db.task.count({ where: { done: true } })).toBe(0);
    expect(await db.accountTask.count({ where: { done: true } })).toBe(0);
    expect(await db.planEntry.count({ where: { done: true } })).toBe(0);
    expect(await db.prospectPlan.count({ where: { completedAt: { not: null } } })).toBe(0);
  });
});

describe("plans", () => {
  beforeEach(resetDb);

  it("createPlan names the buildings the owner already has (409 plan_buildings_exist), writing nothing", async () => {
    const w = await world();
    const u = su(w.zakir);
    const base = { name: "Bayil", areaName: "Bayil", startDate: day("2026-12-10"), endDate: day("2026-12-12") };
    await createPlan(db, u, { ...base, buildings: [{ buildingName: "Nərimanov Plaza" }] });
    const err = await createPlan(db, u, {
      ...base, name: "Second",
      buildings: [{ buildingName: "  nərimanov plaza " }, { buildingName: "Fresh" }, { buildingName: "Twin" }, { buildingName: "twin" }],
    }).catch((e) => e);
    expect(err).toBeInstanceOf(PlanBuildingsClashError);
    expect(err.buildings).toEqual(["nərimanov plaza", "twin"]);
    const res = errorResponse(err);
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: "plan_buildings_exist", buildings: ["nərimanov plaza", "twin"] });
    expect(await db.prospectPlan.count()).toBe(1);
    expect(await db.prospect.count()).toBe(1);
    // a colleague holding the same building is NOT a clash
    await createPlan(db, su(w.aysel), { ...base, name: "A", buildings: [{ buildingName: "Nərimanov Plaza" }] });
  });

  it("deleting a plan keeps its buildings (planId set null); out-of-scope delete is 404", async () => {
    const w = await world();
    const u = su(w.zakir);
    const plan = await createPlan(db, u, {
      name: "P", areaName: "A", startDate: day("2026-12-10"), endDate: day("2026-12-11"),
      buildings: [{ buildingName: "B1" }, { buildingName: "B2" }],
    });
    await expect(deletePlan(db, su(w.aysel), plan.id)).rejects.toBeInstanceOf(NotFoundError);
    await deletePlan(db, u, plan.id);
    expect(await db.prospectPlan.count()).toBe(0);
    const left = await db.prospect.findMany();
    expect(left.map((p) => p.buildingName).sort()).toEqual(["B1", "B2"]);
    expect(left.every((p) => p.planId === null)).toBe(true);
  });

  it("board card carries the plan's buildings", async () => {
    const w = await world();
    await createPlan(db, su(w.zakir), {
      name: "P", areaName: "Bayil", startDate: day("2026-12-10"), endDate: day("2026-12-11"),
      buildings: [{ buildingName: "B2" }, { buildingName: "B1" }],
    });
    const b = await getWorkBoard(db, su(w.zakir), W("2026-12-10", "2026-12-11"), NOW);
    expect(b.items[0]).toMatchObject({ source: "BUILDING_PLAN", type: "PLAN", areaName: "Bayil", personName: "Zakir" });
    expect(b.items[0].buildings.map((x) => x.name)).toEqual(["B1", "B2"]);
  });
});

describe("editing, deleting and handing out items", () => {
  beforeEach(resetDb);

  it("PATCH edits fields under the same scope; assignee rules apply; 404 out of scope", async () => {
    const w = await world();
    const l = await lead(w.team, w.zakir, "L");
    const t = await mkTask(l, "old");
    const z = su(w.zakir);
    await updateWorkItem(db, z, "LEAD_TASK", t.id, { title: "new", notes: null, dueDate: T("2026-12-11").toISOString() });
    expect(await db.task.findUniqueOrThrow({ where: { id: t.id } })).toMatchObject({ title: "new" });
    // Aysel cannot open Zakir's lead -> not an assignee
    await expect(updateWorkItem(db, z, "LEAD_TASK", t.id, { assigneeId: w.aysel.id })).rejects.toBeInstanceOf(ForbiddenError);
    await updateWorkItem(db, su(w.admin), "LEAD_TASK", t.id, { assigneeId: w.admin.id });
    await expect(updateWorkItem(db, su(w.aysel), "LEAD_TASK", t.id, { title: "x" })).rejects.toBeInstanceOf(NotFoundError);
    await expect(updateWorkItem(db, su(w.otherAdmin), "LEAD_TASK", t.id, { title: "x" })).rejects.toBeInstanceOf(NotFoundError);
    const pe = await db.planEntry.create({ data: { companyId: w.team.companyId, teamId: w.team.id, ownerId: w.zakir.id, title: "pe" } });
    await updateWorkItem(db, su(w.admin), "PLAN_ENTRY", pe.id, { assigneeId: w.admin.id });
    expect((await getWorkBoard(db, su(w.admin), null, NOW)).items.find((i) => i.id === pe.id)!.personName).toBe("Adm");
    await expect(updateWorkItem(db, su(w.aysel), "PLAN_ENTRY", pe.id, { title: "x" })).rejects.toBeInstanceOf(NotFoundError);
  });

  it("DELETE removes only the task: the meeting it logged stays, unlinked; 404 out of scope", async () => {
    const w = await world();
    const l = await lead(w.team, w.zakir, "L");
    const t = await mkTask(l, "Visit", { kind: "MEETING" });
    await move(db, su(w.zakir), "LEAD_TASK", t.id, "DONE");
    expect(await db.activity.count({ where: { leadId: l.id, kind: "MEETING" } })).toBe(1);
    await expect(deleteWorkItem(db, su(w.aysel), "LEAD_TASK", t.id)).rejects.toBeInstanceOf(NotFoundError);
    await deleteWorkItem(db, su(w.zakir), "LEAD_TASK", t.id);
    expect(await db.task.count()).toBe(0);
    const act = await db.activity.findMany({ where: { leadId: l.id } });
    expect(act.length).toBe(1);
    expect(act[0].sourceTaskId).toBeNull();

    const acc = await account(w.team, w.zakir, "Acc");
    const at = await db.accountTask.create({ data: { companyId: w.team.companyId, accountId: acc.id, title: "a", kind: "MEETING" } });
    await move(db, su(w.zakir), "ACCOUNT_TASK", at.id, "DONE");
    await deleteWorkItem(db, su(w.zakir), "ACCOUNT_TASK", at.id);
    expect(await db.accountActivity.count({ where: { accountId: acc.id } })).toBe(1);
    const pe = await db.planEntry.create({ data: { companyId: w.team.companyId, teamId: w.team.id, ownerId: w.zakir.id, title: "pe" } });
    await expect(deleteWorkItem(db, su(w.aysel), "PLAN_ENTRY", pe.id)).rejects.toBeInstanceOf(NotFoundError);
    await deleteWorkItem(db, su(w.zakir), "PLAN_ENTRY", pe.id);
    expect(await db.planEntry.count()).toBe(0);
  });

  it("free entry for a person lands on THEIR board; member cannot redirect; super admin needs an owner", async () => {
    const w = await world();
    const act = { kind: "MEETING" as const, title: "Sync", startAt: T("2026-12-10"), dueAt: T("2026-12-10", "11:00") };
    await planFreeEntry(db, su(w.admin), act, w.zakir.id);
    const zb = await getWorkBoard(db, su(w.zakir), null, NOW);
    expect(zb.items.map((i) => i.title)).toEqual(["Sync"]);
    expect(zb.items[0].personName).toBe("Zakir");
    expect((await getWorkBoard(db, su(w.aysel), null, NOW)).items).toEqual([]);
    await expect(planFreeEntry(db, su(w.admin), act, w.otherMember.id)).rejects.toBeInstanceOf(ForbiddenError);
    await planFreeEntry(db, su(w.zakir), { ...act, title: "Mine" }, w.aysel.id); // ignored
    expect((await getWorkBoard(db, su(w.aysel), null, NOW)).items).toEqual([]);
    const sa = { ...su(await makeUser("SUPER_ADMIN")), companyId: w.team.companyId };
    await expect(planFreeEntry(db, sa, act)).rejects.toBeInstanceOf(ForbiddenError);
    await planFreeEntry(db, sa, act, w.aysel.id);
    expect((await getWorkBoard(db, su(w.aysel), null, NOW)).items.length).toBe(1);
  });
});

describe("review fixes", () => {
  beforeEach(resetDb);

  it("from mismatch -> status_changed (409) and nothing written; TODO<->IN_PROGRESS never reopens a DONE row", async () => {
    const w = await world();
    const l = await lead(w.team, w.zakir, "L");
    const t = await mkTask(l, "Visit", { kind: "MEETING" });
    const z = su(w.zakir);
    await setWorkItemStatus(db, z, "LEAD_TASK", t.id, "DONE", "TODO");
    const acts = () => db.activity.count({ where: { leadId: l.id } });
    expect(await acts()).toBe(1);
    // a stale client still showing TODO tries IN_PROGRESS / TODO
    for (const target of ["IN_PROGRESS", "TODO"] as const) {
      const err = await setWorkItemStatus(db, z, "LEAD_TASK", t.id, target, "TODO").catch((e) => e);
      expect(err).toBeInstanceOf(WorkStatusChangedError);
      expect(err.status).toBe("DONE");
      const res = errorResponse(err);
      expect(res.status).toBe(409);
      expect(await res.json()).toEqual({ error: "status_changed", status: "DONE" });
    }
    // no `from` cannot reopen either
    await expect(setWorkItemStatus(db, z, "LEAD_TASK", t.id, "TODO")).rejects.toBeInstanceOf(WorkStatusChangedError);
    expect(await acts()).toBe(1);
    expect((await db.task.findUniqueOrThrow({ where: { id: t.id } })).done).toBe(true);
    // from DONE may reopen
    await setWorkItemStatus(db, z, "LEAD_TASK", t.id, "TODO", "DONE");
    expect(await acts()).toBe(0);
    // same status again is a no-op, and an out-of-scope id stays 404 whatever `from` says
    await expect(setWorkItemStatus(db, su(w.aysel), "LEAD_TASK", t.id, "DONE", "DONE")).rejects.toBeInstanceOf(NotFoundError);
  });

  it("two racing DONE moves log exactly one meeting; a racing stale move loses with 409", async () => {
    const w = await world();
    const l = await lead(w.team, w.zakir, "L");
    const t = await mkTask(l, "Visit", { kind: "MEETING" });
    const z = su(w.zakir);
    const r = await Promise.allSettled([
      setWorkItemStatus(db, z, "LEAD_TASK", t.id, "DONE", "TODO"),
      setWorkItemStatus(db, z, "LEAD_TASK", t.id, "IN_PROGRESS", "TODO"),
    ]);
    expect(await db.activity.count({ where: { leadId: l.id } })).toBe(
      (await db.task.findUniqueOrThrow({ where: { id: t.id } })).done ? 1 : 0,
    );
    expect(r.filter((x) => x.status === "rejected").length).toBe(1);
  });

  it("PLAN_ENTRY assigneeId hands the entry over completely; a member cannot; lead task without access -> assignee_no_access", async () => {
    const w = await world();
    const pe = await db.planEntry.create({ data: { companyId: w.team.companyId, teamId: w.team.id, ownerId: w.zakir.id, title: "pe" } });
    await expect(updateWorkItem(db, su(w.zakir), "PLAN_ENTRY", pe.id, { assigneeId: w.aysel.id })).rejects.toBeInstanceOf(ForbiddenError);
    await updateWorkItem(db, su(w.admin), "PLAN_ENTRY", pe.id, { assigneeId: w.aysel.id });
    expect(await db.planEntry.findUniqueOrThrow({ where: { id: pe.id } })).toMatchObject({ ownerId: w.aysel.id, assigneeId: w.aysel.id, teamId: w.team.id });
    expect((await getWorkBoard(db, su(w.zakir), null, NOW)).items).toEqual([]);
    expect((await getWorkBoard(db, su(w.aysel), null, NOW)).items.map((i) => i.title)).toEqual(["pe"]);
    await expect(updateWorkItem(db, su(w.admin), "PLAN_ENTRY", pe.id, { assigneeId: w.otherMember.id })).rejects.toBeInstanceOf(ForbiddenError);

    const l = await lead(w.team, w.zakir, "L");
    const t = await mkTask(l, "t");
    const err = await updateWorkItem(db, su(w.zakir), "LEAD_TASK", t.id, { assigneeId: w.aysel.id }).catch((e) => e);
    expect(err).toBeInstanceOf(AssigneeNoAccessError);
    const res = errorResponse(err);
    expect(res.status).toBe(403);
    expect((await res.json()).error).toBe("assignee_no_access");
    const acc = await account(w.team, w.zakir, "Acc");
    const at = await db.accountTask.create({ data: { companyId: w.team.companyId, accountId: acc.id, title: "a" } });
    await expect(updateWorkItem(db, su(w.zakir), "ACCOUNT_TASK", at.id, { assigneeId: w.aysel.id })).rejects.toBeInstanceOf(AssigneeNoAccessError);
  });

  it("logged meeting outcome comes through as notes", async () => {
    const w = await world();
    const l = await lead(w.team, w.zakir, "L");
    const acc = await account(w.team, w.zakir, "Acc");
    const co = w.team.companyId;
    await db.activity.create({ data: { companyId: co, leadId: l.id, kind: "MEETING", body: "m1", outcome: "signed", authorId: w.zakir.id } });
    await db.accountActivity.create({ data: { companyId: co, accountId: acc.id, kind: "MEETING", body: "m2", outcome: "renewed", authorId: w.zakir.id } });
    const b = await getWorkBoard(db, su(w.zakir), null, NOW);
    expect(Object.fromEntries(b.items.map((i) => [i.title, i.notes]))).toEqual({ m1: "signed", m2: "renewed" });
  });

  it("PATCH date check runs on merged values, after scope; meetings keep a time", async () => {
    const w = await world();
    const l = await lead(w.team, w.zakir, "L");
    const z = su(w.zakir);
    const t = await mkTask(l, "t", { startAt: T("2026-12-10"), dueDate: T("2026-12-10", "12:00") });
    // moving only the due date before the stored start is a 400
    await expect(updateWorkItem(db, z, "LEAD_TASK", t.id, { dueDate: T("2026-12-09").toISOString() })).rejects.toThrow(ZodError);
    await updateWorkItem(db, z, "LEAD_TASK", t.id, { dueDate: T("2026-12-10", "13:00").toISOString() });
    // out of scope: 404, never a date error that would reveal the stored dates
    await expect(updateWorkItem(db, su(w.aysel), "LEAD_TASK", t.id, { dueDate: T("2026-12-09").toISOString() })).rejects.toBeInstanceOf(NotFoundError);
    // title-only edits do not run the date check, even on a row already inverted
    const bad = await mkTask(l, "bad", { startAt: T("2026-12-10"), dueDate: T("2026-12-09") });
    await updateWorkItem(db, z, "LEAD_TASK", bad.id, { title: "renamed" });
    // meeting: cannot lose all time; dueDate-only meeting stays editable
    const m = await mkTask(l, "m", { kind: "MEETING", dueDate: T("2026-12-10") });
    await expect(updateWorkItem(db, z, "LEAD_TASK", m.id, { dueDate: null })).rejects.toThrow(ZodError);
    await updateWorkItem(db, z, "LEAD_TASK", m.id, { dueDate: T("2026-12-11").toISOString(), title: "m2" });
    const m2 = await mkTask(l, "m2", { kind: "MEETING", startAt: T("2026-12-10"), dueDate: T("2026-12-10", "11:00") });
    await updateWorkItem(db, z, "LEAD_TASK", m2.id, { startAt: null }); // dueDate remains
    await expect(updateWorkItem(db, z, "LEAD_TASK", m2.id, { dueDate: null })).rejects.toThrow(ZodError);
  });

  it("super admin cannot name an owner from another company", async () => {
    const w = await world();
    const sa = { ...su(await makeUser("SUPER_ADMIN")), companyId: w.team.companyId };
    await expect(resolveAssignableOwner(db, sa, w.foreignAdmin.id)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(resolveAssignableOwner(db, sa, w.zakir.id)).resolves.toMatchObject({ ownerId: w.zakir.id });
  });
});

describe("cancelling", () => {
  beforeEach(resetDb);

  it("cancels every kind of card with a reason, and reopening forgets it", async () => {
    const w = await world(); const z = su(w.zakir);
    const l = await lead(w.team, w.zakir, "L"); const a = await account(w.team, w.zakir, "A");
    const own = { companyId: w.team.companyId, teamId: w.team.id, ownerId: w.zakir.id };
    const past = { startAt: T("2026-12-08"), dueDate: T("2026-12-08", "11:00") };
    const ids: [EditableWorkSource, string][] = [
      ["LEAD_TASK", (await mkTask(l, "t", past)).id],
      ["ACCOUNT_TASK", (await db.accountTask.create({ data: { companyId: a.companyId, accountId: a.id, title: "at", ...past } })).id],
      ["PLAN_ENTRY", (await db.planEntry.create({ data: { ...own, title: "e", ...past } })).id],
      ["BUILDING_PLAN", (await db.prospectPlan.create({ data: { ...own, name: "p", startDate: day("2026-12-08"), endDate: day("2026-12-08") } })).id],
    ];
    const week = W("2026-12-07", "2026-12-14");
    expect((await getWorkBoard(db, z, week, NOW)).items.every((i) => i.overdue)).toBe(true);
    for (const [src, id] of ids) await setWorkItemStatus(db, z, src, id, "CANCELLED", "TODO", "  Client is away ");
    const b = await getWorkBoard(db, z, week, NOW);
    expect(b.items).toHaveLength(4);
    for (const i of b.items) expect(i).toMatchObject({ status: "CANCELLED", cancelReason: "Client is away", overdue: false });
    // Closed work is not "left out" by other dates.
    expect((await getWorkBoard(db, z, W("2026-12-21", "2026-12-28"), NOW)).outside).toEqual([]);
    for (const [src, id] of ids) await setWorkItemStatus(db, z, src, id, "TODO", "CANCELLED");
    for (const i of (await getWorkBoard(db, z, week, NOW)).items) expect(i).toMatchObject({ status: "TODO", cancelReason: null });
  });

  it("needs a reason, and a page that did not see the cancellation cannot undo it", async () => {
    const w = await world(); const z = su(w.zakir);
    const t = await mkTask(await lead(w.team, w.zakir, "L"), "t");
    expect(WorkStatusBody.safeParse({ status: "CANCELLED", reason: "  " }).success).toBe(false);
    expect(WorkStatusBody.safeParse({ status: "CANCELLED", reason: "x" }).success).toBe(true);
    await expect(setWorkItemStatus(db, z, "LEAD_TASK", t.id, "CANCELLED", "TODO")).rejects.toThrow(RangeError);
    await setWorkItemStatus(db, z, "LEAD_TASK", t.id, "CANCELLED", "TODO", "x");
    await expect(setWorkItemStatus(db, z, "LEAD_TASK", t.id, "IN_PROGRESS")).rejects.toBeInstanceOf(WorkStatusChangedError);
    await expect(setWorkItemStatus(db, su(w.aysel), "LEAD_TASK", t.id, "TODO", "CANCELLED")).rejects.toBeInstanceOf(NotFoundError);
  });

  it("un-logs a finished meeting that is cancelled, and ticking it done again ends the cancellation", async () => {
    const w = await world(); const z = su(w.zakir);
    const t = await mkTask(await lead(w.team, w.zakir, "L"), "Meet", { kind: "MEETING" });
    await setWorkItemStatus(db, z, "LEAD_TASK", t.id, "DONE", "TODO");
    await setWorkItemStatus(db, z, "LEAD_TASK", t.id, "CANCELLED", "DONE", "no show");
    expect(await db.activity.count({ where: { kind: "MEETING" } })).toBe(0);
    await toggleTask(db, z, t.id, true);
    expect(await db.task.findUniqueOrThrow({ where: { id: t.id } })).toMatchObject({ done: true, cancelledAt: null, cancelReason: null });
  });

  it("leaves the open and overdue counts and the upcoming meetings", async () => {
    const w = await world(); const z = su(w.zakir);
    const l = await lead(w.team, w.zakir, "L");
    const late = await mkTask(l, "late", { kind: "MEETING", dueDate: new Date(Date.now() - 86_400_000) });
    const next = await mkTask(l, "next", { kind: "MEETING", dueDate: new Date(Date.now() + 86_400_000) });
    const seen = async () => [(await getOpenWork(db, z, "me")).length, await countOverdueMeetings(db, z), (await getUpcomingMeetings(db, z, { limit: 5 })).length];
    expect(await seen()).toEqual([2, 1, 1]);
    for (const t of [late, next]) await setWorkItemStatus(db, z, "LEAD_TASK", t.id, "CANCELLED", "TODO", "x");
    expect(await seen()).toEqual([0, 0, 0]);
  });
});

describe("dates are the planned ones, never the day a card was made", () => {
  beforeEach(resetDb);

  it("keeps next week's work, created this week, out of this week", async () => {
    const w = await world(); const z = su(w.zakir);
    const own = { companyId: w.team.companyId, teamId: w.team.id, ownerId: w.zakir.id, createdAt: NOW };
    const l = await lead(w.team, w.zakir, "L");
    await mkTask(l, "task", { createdAt: NOW, dueDate: T("2026-12-16", "23:59") });
    await db.planEntry.create({ data: { ...own, title: "meeting", kind: "MEETING", startAt: T("2026-12-15"), dueDate: T("2026-12-15", "11:00") } });
    await db.prospectPlan.create({ data: { ...own, name: "plan", startDate: day("2026-12-14"), endDate: day("2026-12-18") } });
    expect(titles(await getWorkBoard(db, z, W("2026-12-07", "2026-12-14"), NOW))).toEqual([]);
    expect(titles(await getWorkBoard(db, z, W("2026-12-14", "2026-12-21"), NOW))).toEqual(["meeting", "plan", "task"]);
  });
});
