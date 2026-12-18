import { describe, it, expect } from "vitest";
import { createTranslator } from "@/lib/i18n/core";
import {
  applyFilters,
  dueClock,
  knownPeople,
  outsideCounts,
  byStatus,
  filterQuery,
  groupByPerson,
  initials,
  itemsOfType,
  parseFilters,
  parseStatuses,
  planName,
  sortItems,
  toggleIn,
  whenLabel,
  workHref,
} from "./board";
import { card } from "./fixtures";

const PEOPLE = [
  { id: "u1", name: "Aysel" },
  { id: "u2", name: "Zakir" },
  { id: "u3", name: "Nigar" },
];

describe("filters and their URL", () => {
  it("round-trips person, status and range", () => {
    const f = parseFilters({ person: "u2,u1", status: "todo,done", range: "next_week" });
    expect(f).toMatchObject({ person: ["u2", "u1"], status: ["TODO", "DONE"], range: "next_week" });
    expect(parseFilters(Object.fromEntries(filterQuery(f)))).toEqual(f);
    expect(workHref("tasks", f)).toBe("/work?person=u2%2Cu1&status=todo%2Cdone&range=next_week&view=tasks");
  });

  it("round-trips a custom range and drops it under a preset", () => {
    const f = parseFilters({ range: "custom", from: "2026-12-01", to: "2026-12-05" });
    expect(f.custom).toEqual({ from: "2026-12-01", to: "2026-12-05" });
    expect(Object.fromEntries(filterQuery(f))).toEqual({ range: "custom", from: "2026-12-01", to: "2026-12-05" });
    expect(workHref("board", { ...f, range: "week", custom: undefined })).toBe("/work");
  });

  it("a clean URL is the default view: the board, this week, everyone, any status", () => {
    expect(workHref("board", parseFilters({}))).toBe("/work");
    expect(parseFilters({})).toMatchObject({ person: [], status: [], range: "week" });
  });

  it("'open' means to do and in progress, and writes itself back as 'open'", () => {
    expect(parseStatuses("open")).toEqual(["TODO", "IN_PROGRESS"]);
    expect(workHref("board", parseFilters({ status: "open" }))).toBe("/work?status=open");
    expect(parseStatuses("in_progress,bogus")).toEqual(["IN_PROGRESS"]);
    // Everything ticked is the same as no filter.
    expect(workHref("board", parseFilters({ status: "todo,in_progress,done,cancelled" }))).toBe("/work");
  });

  it("toggling a person or status adds and removes it", () => {
    expect(toggleIn(["u1"], "u2")).toEqual(["u1", "u2"]);
    expect(toggleIn(["u1", "u2"], "u1")).toEqual(["u2"]);
  });

  it("carries the filters onto every work view", () => {
    const f = parseFilters({ person: "u1", status: "done" });
    for (const v of ["board", "plans", "tasks"] as const) {
      expect(workHref(v, f)).toContain("person=u1");
      expect(workHref(v, f)).toContain("status=done");
    }
  });
});

describe("narrowing", () => {
  const items = [
    card({ id: "a", personId: "u1", status: "TODO" }),
    card({ id: "b", personId: "u2", status: "DONE" }),
    card({ id: "c", personId: "u2", status: "IN_PROGRESS", type: "PLAN", kind: null }),
    card({ id: "d", personId: null, status: "TODO", type: "MEETING", kind: "MEETING" }),
  ];

  it("filters by person, by status, and by both", () => {
    expect(applyFilters(items, { person: ["u2"], status: [] }).map((i) => i.id)).toEqual(["b", "c"]);
    expect(applyFilters(items, { person: [], status: ["TODO"] }).map((i) => i.id)).toEqual(["a", "d"]);
    expect(applyFilters(items, { person: ["u2"], status: ["DONE", "IN_PROGRESS"] }).map((i) => i.id)).toEqual(["b", "c"]);
    expect(applyFilters(items, { person: ["u1", "u2"], status: ["TODO"] }).map((i) => i.id)).toEqual(["a"]);
  });

  it("splits plans from tasks and meetings", () => {
    expect(itemsOfType(items, ["PLAN"]).map((i) => i.id)).toEqual(["c"]);
    expect(itemsOfType(items, ["TASK", "MEETING"]).map((i) => i.id)).toEqual(["a", "b", "d"]);
  });
});

describe("groupByPerson", () => {
  const items = [
    card({ id: "1", personId: "u2", personName: "Zakir", dueAt: "2026-12-12T10:00:00.000Z" }),
    card({ id: "2", personId: "u2", personName: "Zakir", dueAt: "2026-12-10T10:00:00.000Z", status: "DONE" }),
    card({ id: "3", personId: "u1", personName: "Aysel", overdue: true }),
  ];

  it("makes one column per person, ordered by name, with cards by date", () => {
    const { columns, hidden } = groupByPerson(items, PEOPLE, []);
    expect(columns.map((c) => c.name)).toEqual(["Aysel", "Zakir"]);
    expect(columns[1].items.map((i) => i.id)).toEqual(["2", "1"]);
    expect(columns[1].counts).toMatchObject({ TODO: 1, IN_PROGRESS: 0, DONE: 1, overdue: 0 });
    expect(columns[0].counts.overdue).toBe(1);
    // Nigar has nothing and no one asked for her: left out, and counted.
    expect(hidden).toBe(1);
  });

  it("gives a picked person a column even with nothing to do", () => {
    const { columns, hidden } = groupByPerson(items, PEOPLE, ["u3", "u2"]);
    expect(columns.map((c) => [c.id, c.items.length])).toEqual([["u2", 2], ["u3", 0]]);
    expect(hidden).toBe(0);
  });

  it("puts work with no one in charge in its own last column", () => {
    const { columns } = groupByPerson([...items, card({ id: "4", personId: null, personName: "—" })], PEOPLE, []);
    expect(columns.at(-1)?.name).toBe("");
    expect(columns.at(-1)?.items).toHaveLength(1);
  });
});

describe("ordering and labels", () => {
  it("sorts by start or due, soonest first, undated last", () => {
    const sorted = sortItems([
      card({ id: "late", dueAt: "2026-12-20T00:00:00.000Z" }),
      card({ id: "none", dueAt: null }),
      card({ id: "early", startAt: "2026-12-08T05:00:00.000Z", dueAt: "2026-12-30T00:00:00.000Z" }),
    ]);
    expect(sorted.map((i) => i.id)).toEqual(["early", "late", "none"]);
  });

  it("buckets by status", () => {
    const b = byStatus([card({ id: "a", status: "DONE" }), card({ id: "b" }), card({ id: "c", status: "IN_PROGRESS" })]);
    expect([b.TODO.length, b.IN_PROGRESS.length, b.DONE.length]).toEqual([1, 1, 1]);
  });

  it("names a plan from its area and dates, never asks", () => {
    expect(planName("Bayil", "2026-12-05", "2026-12-05", "en")).toBe("Bayil, 05 Dec 2026");
    expect(planName(" Bayil ", "2026-12-05", "2026-12-12", "en")).toBe("Bayil, 05 Dec 2026 – 12 Dec 2026");
    expect(planName("Bayil", "2026-12-05", "", "en")).toBe("Bayil, 05 Dec 2026");
  });

  it("writes when a card happens, in Baku time", () => {
    const t = createTranslator("en");
    expect(whenLabel({ type: "MEETING", startAt: "2026-12-10T06:00:00.000Z", dueAt: "2026-12-10T07:00:00.000Z" }, t)).toBe("10 Dec 2026, 10:00–11:00");
    expect(whenLabel({ type: "TASK", startAt: null, dueAt: "2026-12-10T19:59:00.000Z" }, t)).toBe("10 Dec 2026");
    expect(whenLabel({ type: "PLAN", startAt: "2026-12-04T20:00:00.000Z", dueAt: "2026-12-11T20:00:00.000Z" }, t)).toBe("05 Dec 2026 – 12 Dec 2026");
    expect(whenLabel({ type: "TASK", startAt: null, dueAt: null }, t)).toBe("No date");
  });

  it("makes initials", () => {
    expect(initials("Zakir Aliyev")).toBe("ZA");
    expect(initials("Aysel")).toBe("AY");
    expect(initials("")).toBe("?");
  });
});

describe("what the dates leave out", () => {
  const rows = [
    { personId: "u2", type: "TASK" as const, status: "TODO" as const, overdue: 2, undated: 1 },
    { personId: "u2", type: "PLAN" as const, status: "IN_PROGRESS" as const, overdue: 1, undated: 0 },
    { personId: "u1", type: "TASK" as const, status: "IN_PROGRESS" as const, overdue: 4, undated: 3 },
    { personId: null, type: "MEETING" as const, status: "TODO" as const, overdue: 1, undated: 0 },
  ];

  it("adds up only the tab, the people and the status on screen", () => {
    expect(outsideCounts(rows, { person: [], status: [] }, ["TASK", "MEETING", "PLAN"])).toEqual({ overdue: 8, undated: 4 });
    expect(outsideCounts(rows, { person: [], status: [] }, ["PLAN"])).toEqual({ overdue: 1, undated: 0 });
    expect(outsideCounts(rows, { person: ["u2"], status: [] }, ["TASK", "MEETING"])).toEqual({ overdue: 2, undated: 1 });
    expect(outsideCounts(rows, { person: ["u2", "u1"], status: ["IN_PROGRESS"] }, ["TASK", "MEETING", "PLAN"])).toEqual({ overdue: 5, undated: 3 });
  });

  it("the late view lists open work that is overdue or undated", () => {
    const items = [
      card({ id: "a", overdue: true }),
      card({ id: "b", dueAt: null, startAt: null }),
      card({ id: "c" }),
      card({ id: "d", overdue: true, status: "DONE" }),
    ];
    expect(applyFilters(items, { person: [], status: [], late: true }).map((i) => i.id)).toEqual(["a", "b"]);
    expect(workHref("tasks", parseFilters({ focus: "outside", range: "week", person: "u2" }))).toBe("/work?person=u2&focus=outside&view=tasks");
    expect(parseFilters({ focus: "outside", range: "today" }).range).toBe("all");
  });

  it("ignores people the board does not know", () => {
    expect(knownPeople(["u1", "ghost"], PEOPLE)).toEqual(["u1"]);
  });
});

describe("a time of day for something saved with only an end", () => {
  const t = createTranslator("en");
  it("shows 14:00 but not the 23:59 a date-only task is stored with", () => {
    expect(dueClock({ type: "MEETING", startAt: null, dueAt: "2026-12-10T10:00:00.000Z" })).toBe("14:00");
    expect(dueClock({ type: "TASK", startAt: null, dueAt: "2026-12-10T19:59:00.000Z" })).toBe("");
    expect(dueClock({ type: "TASK", startAt: null, dueAt: "2026-12-09T20:00:00.000Z" })).toBe("");
    // A bare "2026-12-10" from the lead or building page is midnight UTC, 04:00 in Baku.
    expect(dueClock({ type: "TASK", startAt: null, dueAt: "2026-12-10T00:00:00.000Z" })).toBe("");
    expect(dueClock({ type: "MEETING", startAt: "2026-12-10T06:00:00.000Z", dueAt: "2026-12-10T10:00:00.000Z" })).toBe("");
    expect(whenLabel({ type: "MEETING", startAt: null, dueAt: "2026-12-10T10:00:00.000Z" }, t)).toBe("10 Dec 2026, 14:00");
    expect(whenLabel({ type: "TASK", startAt: null, dueAt: "2026-12-10T19:59:00.000Z" }, t)).toBe("10 Dec 2026");
  });
});
