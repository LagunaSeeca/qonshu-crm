import { describe, it, expect } from "vitest";
import { duplicateNames, editRequest, planEditRequest, refusalKey, validateEdit, parseBuildingNames, planRequest, taskRequest, taskTimes, validatePlan, validateTask, type PlanDraft, type TaskDraft } from "./forms";

const plan = (o: Partial<PlanDraft> = {}): PlanDraft => ({ area: "Bayil", buildings: ["Park Azure", "Tower One"], from: "2026-12-05", to: "", notes: "", ownerId: "", ...o });
const task = (o: Partial<TaskDraft> = {}): TaskDraft => ({ kind: "TASK", title: "Send offer", date: "2026-12-10", from: "", until: "", notes: "", link: "", personId: "", ...o });

describe("plan form", () => {
  it("sends the area, the dates as Baku midnights and the buildings, with a derived name", () => {
    const { url, body } = planRequest(plan({ to: "2026-12-12", notes: " Bring flyers " }), "en");
    expect(url).toBe("/api/prospect-plans");
    expect(body).toEqual({
      name: "Bayil, 05 Dec 2026 – 12 Dec 2026",
      areaName: "Bayil",
      startDate: "2026-12-04T20:00:00.000Z",
      endDate: "2026-12-11T20:00:00.000Z",
      notes: "Bring flyers",
      ownerId: undefined,
      buildings: [{ buildingName: "Park Azure" }, { buildingName: "Tower One" }],
    });
  });

  it("a single date is a one-day plan, and an admin's pick becomes the owner", () => {
    const { body } = planRequest(plan({ ownerId: "u2" }), "en");
    expect(body.startDate).toBe(body.endDate);
    expect(body.ownerId).toBe("u2");
  });

  it("asks for an area and a date, a sane range, and an owner from the super admin", () => {
    expect(validatePlan(plan({ area: " ", from: "" }), false)).toEqual({ area: "Enter the area.", from: "Date is required." });
    expect(validatePlan(plan({ to: "2026-12-01" }), false).to).toBeTruthy();
    expect(validatePlan(plan(), true).owner).toBeTruthy();
    expect(validatePlan(plan({ ownerId: "u1" }), true)).toEqual({});
    // No buildings is fine: "going to Bayil" is a plan.
    expect(validatePlan(plan({ buildings: [] }), false)).toEqual({});
  });

  it("splits typed or pasted building names and drops repeats", () => {
    expect(parseBuildingNames("Park Azure, Tower One\nPARK AZURE;  Sea  Breeze ")).toEqual(["Park Azure", "Tower One", "Sea Breeze"]);
    expect(parseBuildingNames("tower one, New Tower", ["Tower One"])).toEqual(["New Tower"]);
    expect(parseBuildingNames("  ,, ")).toEqual([]);
  });

  it("reads the names a 409 lists, whatever its shape", () => {
    expect(duplicateNames({ names: ["A", "B"] })).toEqual(["A", "B"]);
    expect(duplicateNames({ buildings: [{ name: "A" }, { buildingName: "B" }, 3] })).toEqual(["A", "B"]);
    expect(duplicateNames({ error: "conflict" })).toEqual([]);
    expect(duplicateNames(null)).toEqual([]);
  });
});

describe("task and meeting form", () => {
  it("a task with no time is due by the end of the Baku day, booked on my own time", () => {
    const { url, body } = taskRequest(task({ notes: "ASAP" }), "u1");
    expect(url).toBe("/api/work/plan");
    expect(body).toEqual({
      mode: "NONE", leadId: undefined, accountId: undefined, kind: "TASK", title: "Send offer",
      startAt: undefined, dueAt: "2026-12-10T19:59:00.000Z", notes: "ASAP",
    });
  });

  it("a meeting with a start time lasts an hour unless it says otherwise", () => {
    expect(taskTimes({ date: "2026-12-10", from: "10:00", until: "" })).toEqual({
      startAt: "2026-12-10T06:00:00.000Z", dueAt: "2026-12-10T07:00:00.000Z",
    });
    expect(taskTimes({ date: "2026-12-10", from: "10:00", until: "12:30" }).dueAt).toBe("2026-12-10T08:30:00.000Z");
  });

  it("linking picks the mode and the id", () => {
    expect(taskRequest(task({ kind: "MEETING", from: "10:00", link: "LEAD:l1" }), "u1").body).toMatchObject({ mode: "LEAD", leadId: "l1", kind: "MEETING" });
    expect(taskRequest(task({ link: "ACCOUNT:a1" }), "u1").body).toMatchObject({ mode: "ACCOUNT", accountId: "a1" });
  });

  it("giving it to someone else goes through the lead or building's task route with an assignee", () => {
    const lead = taskRequest(task({ link: "LEAD:l1", personId: "u2", notes: "n" }), "u1");
    expect(lead.url).toBe("/api/leads/l1/tasks");
    expect(lead.body).toMatchObject({ title: "Send offer", kind: "TASK", assigneeId: "u2", notes: "n", dueDate: "2026-12-10T19:59:00.000Z" });
    expect(taskRequest(task({ link: "ACCOUNT:a1", personId: "u2" }), "u1").url).toBe("/api/accounts/a1/tasks");
    // Picking myself is not "someone else".
    expect(taskRequest(task({ link: "LEAD:l1", personId: "u1" }), "u1").url).toBe("/api/work/plan");
  });

  it("a free-standing item can be given to someone through ownerId", () => {
    expect(taskRequest(task({ personId: "u2" }), "u1")).toMatchObject({ url: "/api/work/plan", body: { mode: "NONE", ownerId: "u2" } });
    expect(taskRequest(task(), "u1").body.ownerId).toBeUndefined();
    // Linked to a lead, the owner is the lead's: no ownerId is sent.
    expect(taskRequest(task({ link: "LEAD:l1" }), "u1").body.ownerId).toBeUndefined();
  });

  it("validates", () => {
    expect(validateTask(task({ title: " ", date: "" }))).toEqual({ title: "Title is required.", date: "Date is required." });
    expect(validateTask(task({ kind: "MEETING" })).from).toBeTruthy();
    expect(validateTask(task({ from: "10:00", until: "09:00" })).until).toBeTruthy();
    expect(validateTask(task({ kind: "MEETING", from: "10:00" }))).toEqual({});
  });

  it("a super admin must pick the person for a free-standing item, but not for a linked one", () => {
    expect(validateTask(task(), true).person).toBe("Choose who this is for.");
    expect(validateTask(task({ personId: "u2" }), true)).toEqual({});
    expect(validateTask(task({ link: "LEAD:l1" }), true)).toEqual({});
    expect(validateTask(task(), false)).toEqual({});
  });
});

describe("editing a card", () => {
  const before = { title: "Send offer", date: "2026-12-10", endDate: "2026-12-10", from: "", until: "", notes: "", personId: "u1" };

  it("sends only what changed", () => {
    expect(editRequest(before, { ...before, title: " New title ", notes: "  hi " })).toEqual({ title: "New title", notes: "hi" });
    expect(editRequest(before, before)).toEqual({});
    expect(editRequest({ ...before, notes: "x" }, { ...before, notes: "" })).toEqual({ notes: null });
    expect(editRequest(before, { ...before, personId: "u2" })).toEqual({ assigneeId: "u2" });
    expect(editRequest(before, { ...before, personId: "" })).toEqual({ assigneeId: null });
  });

  it("leaves the stored dates alone unless date or time was touched", () => {
    const odd = { ...before, from: "23:30", endDate: "2026-12-11", until: "00:30" };
    expect(editRequest(odd, { ...odd, title: "Renamed" })).toEqual({ title: "Renamed" });
  });

  it("a change to either date sends both, so the server can check their order", () => {
    expect(editRequest(before, { ...before, from: "10:00" })).toEqual({
      startAt: "2026-12-10T06:00:00.000Z", dueDate: "2026-12-10T07:00:00.000Z",
    });
    expect(editRequest(before, { ...before, date: "2026-12-11", endDate: "2026-12-11" })).toEqual({ startAt: null, dueDate: "2026-12-11T19:59:00.000Z" });
    const timed = { ...before, from: "10:00", until: "11:00" };
    expect(editRequest(timed, { ...timed, until: "12:00" })).toEqual({
      startAt: "2026-12-10T06:00:00.000Z", dueDate: "2026-12-10T08:00:00.000Z",
    });
  });

  it("a meeting saved with only its end keeps that time when the date moves", () => {
    const dueOnly = { ...before, until: "14:00" };
    expect(editRequest(dueOnly, { ...dueOnly, date: "2026-12-12", endDate: "2026-12-10" })).toEqual({
      startAt: null, dueDate: "2026-12-12T10:00:00.000Z",
    });
    expect(editRequest(dueOnly, { ...dueOnly, title: "x" })).toEqual({ title: "x" });
  });

  it("something that runs past midnight can be edited, and keeps its length when moved", () => {
    const night = { ...before, from: "23:30", endDate: "2026-12-11", until: "00:30" };
    expect(validateEdit(night, { ...night, until: "01:00" })).toEqual({});
    expect(editRequest(night, { ...night, until: "01:00" })).toEqual({
      startAt: "2026-12-10T19:30:00.000Z", dueDate: "2026-12-10T21:00:00.000Z",
    });
    expect(editRequest(night, { ...night, date: "2026-12-14" })).toEqual({
      startAt: "2026-12-14T19:30:00.000Z", dueDate: "2026-12-14T20:30:00.000Z",
    });
    // The same wall-clock times on ONE day are an end before the start.
    const sameDay = { ...before, from: "23:30", until: "00:30" };
    expect(validateEdit(before, sameDay).until).toBeTruthy();
  });

  it("validates title, date and times", () => {
    expect(validateEdit(before, { ...before, title: " ", date: "" })).toEqual({ title: "Title is required.", date: "Date is required." });
    expect(validateEdit(before, { ...before, from: "10:00", until: "09:00" }).until).toBeTruthy();
    expect(validateEdit(before, { ...before, until: "09:00" })).toEqual({});
    expect(validateEdit(before, before)).toEqual({});
  });
});

describe("editing a plan", () => {
  const plan = { name: "Bayil, 05 Dec 2026", area: "Bayil", from: "2026-12-05", to: "2026-12-05", notes: "" };

  it("a typed name survives editing anything else", () => {
    const custom = { ...plan, name: "Bayil VIP trip" };
    expect(planEditRequest(custom, { ...custom, area: "Yasamal", to: "2026-12-09", notes: "n" }, "en")).toEqual({
      areaName: "Yasamal", endDate: "2026-12-08T20:00:00.000Z", notes: "n",
    });
  });

  it("a generated name follows the area and dates", () => {
    expect(planEditRequest(plan, { ...plan, area: "Yasamal" }, "en")).toEqual({ name: "Yasamal, 05 Dec 2026", areaName: "Yasamal" });
    expect(planEditRequest(plan, { ...plan, to: "2026-12-07" }, "en")).toMatchObject({ name: "Bayil, 05 Dec 2026 – 07 Dec 2026" });
    expect(planEditRequest(plan, { ...plan, notes: "n" }, "en")).toEqual({ notes: "n" });
  });

  it("a name the person types is sent as typed", () => {
    expect(planEditRequest(plan, { ...plan, name: " Weekend push " }, "en")).toEqual({ name: "Weekend push" });
    expect(planEditRequest(plan, plan, "en")).toEqual({});
  });
});

describe("refusals", () => {
  it("explains the two the user can act on", () => {
    expect(refusalKey(403, { error: "assignee_no_access" })).toBe("This person is not assigned to that lead or building.");
    expect(refusalKey(409, { error: "status_changed", status: "DONE" })).toBe("Someone else changed this card. It now shows the latest status.");
    expect(refusalKey(403, { error: "forbidden" })).toBeNull();
  });
});
