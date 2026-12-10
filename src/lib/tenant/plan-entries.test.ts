import { describe, it, expect, beforeEach, afterAll } from "vitest";
import { ForbiddenError, NotFoundError } from "@/lib/auth/guards";
import { testPrisma, resetDb } from "@/test/db";
import { makeTeamWithUsers, makeUser, su } from "@/test/fixtures";
import {
  createPlanEntry, deletePlanEntry, getPlanEntry, isOverdue, listPlanEntries,
  togglePlanEntry, updatePlanEntry,
} from "./plan-entries";

// A PlanEntry carries its own (companyId, teamId, ownerId) and that triple IS its visibility —
// there is no parent row to authorize it. So the whole of this file is about one question: does a
// caller who may not see an entry get the same answer as a caller who named an id that never
// existed?

async function fixture(companyId?: string) {
  const t = await makeTeamWithUsers(companyId ? { companyId } : {});
  // A SECOND member of the same team: the interesting peer, because they share the team key and
  // differ only in `ownerId` — exactly the pair a dropped ownerId filter would merge.
  const other = await makeUser("MEMBER", t.team);
  return { ...t, other, suOther: su(other) };
}

const AT_TEN = new Date(Date.UTC(2031, 0, 6, 10, 0));
const AT_NOON = new Date(Date.UTC(2031, 0, 6, 12, 0));

describe("plan entries: create", () => {
  beforeEach(resetDb);
  afterAll(() => testPrisma.$disconnect());

  it("writes the owner/team pair from resolveAssignableOwner and the company from the TEAM", async () => {
    const t = await fixture();
    const entry = await createPlanEntry(testPrisma, t.suMember, {
      title: "Office day", kind: "TASK", startAt: AT_TEN, dueDate: AT_NOON,
    });

    expect(entry.ownerId).toBe(t.member.id);
    expect(entry.teamId).toBe(t.team.id);
    // Derived from the team, never from the actor's session.
    expect(entry.companyId).toBe(t.companyId);
    expect(entry.done).toBe(false);
  });

  it("ignores an ownerId a MEMBER supplies, rather than erroring", async () => {
    const t = await fixture();
    // resolveAssignableOwner's rule: a member always owns what it creates, and a tampered ownerId
    // is a value with no effect — not an error the client can probe with.
    const entry = await createPlanEntry(testPrisma, t.suMember, { title: "x", ownerId: t.other.id });
    expect(entry.ownerId).toBe(t.member.id);
  });

  it("refuses a PARTNER_VIEWER and an ONBOARDING user", async () => {
    const t = await fixture();
    const partner = su(await makeUser("PARTNER_VIEWER", t.team, { teamId: null }));
    const onboarding = su(await makeUser("ONBOARDING", t.team, { teamId: null }));
    await expect(createPlanEntry(testPrisma, { ...partner, companyId: t.companyId }, { title: "x" }))
      .rejects.toThrow(ForbiddenError);
    await expect(createPlanEntry(testPrisma, { ...onboarding, companyId: t.companyId }, { title: "x" }))
      .rejects.toThrow(ForbiddenError);
  });

  it("refuses an assignee who could not see the entry", async () => {
    const t = await fixture();
    // A teammate who is a MEMBER cannot see another member's entry, so handing them the work
    // would put a dead row in their list.
    await expect(createPlanEntry(testPrisma, t.suMember, { title: "x", assigneeId: t.other.id }))
      .rejects.toThrow(ForbiddenError);
    // The team's admin can, and is accepted.
    const ok = await createPlanEntry(testPrisma, t.suMember, { title: "x", assigneeId: t.admin.id });
    expect(ok.assigneeId).toBe(t.admin.id);
  });
});

describe("plan entries: a MEMBER and a teammate's entry", () => {
  beforeEach(resetDb);
  afterAll(() => testPrisma.$disconnect());

  it("cannot be read, and the refusal is identical for an invented id", async () => {
    const t = await fixture();
    const theirs = await createPlanEntry(testPrisma, t.suOther, { title: "Their office day" });

    // The real id of a real row, named by someone who may not see it...
    expect(await getPlanEntry(testPrisma, t.suMember, theirs.id)).toBeNull();
    // ...answers exactly what an id that never existed answers. If these two differed, the
    // difference would be an id-probing oracle over every plan entry in the org.
    expect(await getPlanEntry(testPrisma, t.suMember, "cl_does_not_exist")).toBeNull();

    // And the row is still there — the read refused, it did not fail open or delete anything.
    expect(await testPrisma.planEntry.count({ where: { id: theirs.id } })).toBe(1);
  });

  it("cannot be toggled, and the refusal is identical for an invented id", async () => {
    const t = await fixture();
    const theirs = await createPlanEntry(testPrisma, t.suOther, { title: "Their office day" });

    await expect(togglePlanEntry(testPrisma, t.suMember, theirs.id, true))
      .rejects.toThrow(NotFoundError);
    await expect(togglePlanEntry(testPrisma, t.suMember, "cl_does_not_exist", true))
      .rejects.toThrow(NotFoundError);
    // Same MESSAGE, not merely the same class: the class is invisible over HTTP (both are 404),
    // but a differing message would leak the distinction straight through errorResponse.
    const a = await togglePlanEntry(testPrisma, t.suMember, theirs.id, true).catch((e) => e.message);
    const b = await togglePlanEntry(testPrisma, t.suMember, "cl_nope", true).catch((e) => e.message);
    expect(a).toBe(b);

    expect((await testPrisma.planEntry.findUniqueOrThrow({ where: { id: theirs.id } })).done).toBe(false);
  });

  it("cannot be updated or deleted", async () => {
    const t = await fixture();
    const theirs = await createPlanEntry(testPrisma, t.suOther, { title: "Their office day" });

    await expect(updatePlanEntry(testPrisma, t.suMember, theirs.id, { title: "mine now" }))
      .rejects.toThrow(NotFoundError);
    await expect(deletePlanEntry(testPrisma, t.suMember, theirs.id)).rejects.toThrow(NotFoundError);
    expect((await testPrisma.planEntry.findUniqueOrThrow({ where: { id: theirs.id } })).title)
      .toBe("Their office day");
  });

  it("is listed for the team admin but not for the teammate", async () => {
    const t = await fixture();
    await createPlanEntry(testPrisma, t.suOther, { title: "Theirs" });
    await createPlanEntry(testPrisma, t.suMember, { title: "Mine" });

    // The ordinary scope: a MEMBER sees its own rows only, a COMPANY_ADMIN its whole team.
    expect((await listPlanEntries(testPrisma, t.suMember)).map((e) => e.title)).toEqual(["Mine"]);
    expect((await listPlanEntries(testPrisma, t.suAdmin)).map((e) => e.title).sort())
      .toEqual(["Mine", "Theirs"]);
  });

  it("stays out of a sibling team's list", async () => {
    const a = await fixture();
    const b = await fixture(a.companyId);
    await createPlanEntry(testPrisma, a.suMember, { title: "A's" });

    expect(await listPlanEntries(testPrisma, b.suAdmin)).toEqual([]);
    expect(await getPlanEntry(testPrisma, b.suAdmin, (await testPrisma.planEntry.findFirstOrThrow()).id))
      .toBeNull();
  });

  it("narrows rather than widens when a filter is added", async () => {
    const t = await fixture();
    const theirs = await createPlanEntry(testPrisma, t.suOther, { title: "Theirs", dueDate: AT_NOON });
    await createPlanEntry(testPrisma, t.suMember, { title: "Mine", dueDate: AT_NOON });

    // THE REGRESSION THIS PINS. The filters are composed as `{ AND: [scope, ...filters] }`; the
    // spread form `{ ...scope, OR: [...] }` returns the WHOLE TEAM instead of fewer rows
    // (scope.ts:127-146). A member asking for a teammate's entries by ownerId must get nothing.
    expect(await listPlanEntries(testPrisma, t.suMember, { ownerId: t.other.id })).toEqual([]);
    expect((await listPlanEntries(testPrisma, t.suMember, { done: false })).map((e) => e.title))
      .toEqual(["Mine"]);
    // The window is read off dueDate, and the teammate's row is in it — and still not returned.
    const windowed = await listPlanEntries(testPrisma, t.suMember, {
      from: AT_TEN, to: new Date(Date.UTC(2031, 0, 7)),
    });
    expect(windowed.map((e) => e.id)).not.toContain(theirs.id);
  });
});

describe("plan entries: the owner's own entry", () => {
  beforeEach(resetDb);
  afterAll(() => testPrisma.$disconnect());

  it("toggles, updates and deletes", async () => {
    const t = await fixture();
    const mine = await createPlanEntry(testPrisma, t.suMember, { title: "Office day", dueDate: AT_NOON });

    expect((await togglePlanEntry(testPrisma, t.suMember, mine.id, true)).done).toBe(true);
    const renamed = await updatePlanEntry(testPrisma, t.suMember, mine.id, {
      title: "Office day (half)", kind: "MEETING", startAt: AT_TEN,
    });
    expect(renamed.title).toBe("Office day (half)");
    expect(renamed.kind).toBe("MEETING");
    expect(renamed.startAt).toEqual(AT_TEN);
    // The pair that IS the visibility is untouched by an edit.
    expect(renamed.ownerId).toBe(t.member.id);
    expect(renamed.teamId).toBe(t.team.id);

    await deletePlanEntry(testPrisma, t.suMember, mine.id);
    expect(await testPrisma.planEntry.count({ where: { id: mine.id } })).toBe(0);
  });

  it("stamps completedAt on the tick, keeps it on a redundant one, clears it on un-tick", async () => {
    const t = await fixture();
    const e = await createPlanEntry(testPrisma, t.suMember, { title: "Meeting", kind: "MEETING", dueDate: AT_NOON });
    expect(e.completedAt).toBeNull();
    // Both writers of `done`: the toggle and the PATCH path.
    const writers = [
      (done: boolean) => togglePlanEntry(testPrisma, t.suMember, e.id, done),
      (done: boolean) => updatePlanEntry(testPrisma, t.suMember, e.id, { done }),
    ];
    for (const write of writers) {
      const before = Date.now();
      const ticked = await write(true);
      expect(ticked.completedAt!.getTime()).toBeGreaterThanOrEqual(before);
      expect((await write(true)).completedAt).toEqual(ticked.completedAt);
      // An edit that does not name `done` leaves the moment alone.
      expect((await updatePlanEntry(testPrisma, t.suMember, e.id, { title: "x" })).completedAt).toEqual(ticked.completedAt);
      expect((await write(false)).completedAt).toBeNull();
    }
  });

  it("is overdue only by computation, never by a stored flag", async () => {
    const t = await fixture();
    const past = await createPlanEntry(testPrisma, t.suMember, {
      title: "Was due", dueDate: new Date(Date.UTC(2020, 0, 1)),
    });
    expect(isOverdue(past)).toBe(true);
    // Ticking it done is the only thing that clears it, because overdue is derived from
    // `!done && dueDate < now` at read time and there is no status column to fall out of date.
    expect(isOverdue(await togglePlanEntry(testPrisma, t.suMember, past.id, true))).toBe(false);
    const undated = await createPlanEntry(testPrisma, t.suMember, { title: "Someday" });
    expect(isOverdue(undated)).toBe(false);
  });
});

describe("plan entries: notes", () => {
  beforeEach(resetDb);
  afterAll(() => testPrisma.$disconnect());

  it("persists notes on create, leaves them alone on a partial edit, and clears them on an explicit null", async () => {
    const t = await fixture();
    const plain = await createPlanEntry(testPrisma, t.suMember, { title: "no note" });
    expect(plain.notes).toBeNull();

    const entry = await createPlanEntry(testPrisma, t.suMember, { title: "Office day", notes: "parking is round the back" });
    expect(entry.notes).toBe("parking is round the back");
    expect((await getPlanEntry(testPrisma, t.suMember, entry.id))?.notes).toBe("parking is round the back");

    const retitled = await updatePlanEntry(testPrisma, t.suMember, entry.id, { title: "renamed" });
    expect(retitled.title).toBe("renamed");
    expect(retitled.notes).toBe("parking is round the back");

    const edited = await updatePlanEntry(testPrisma, t.suMember, entry.id, { notes: "new text" });
    expect(edited.notes).toBe("new text");

    const cleared = await updatePlanEntry(testPrisma, t.suMember, entry.id, { notes: null });
    expect(cleared.notes).toBeNull();
    expect(cleared.title).toBe("renamed");
  });
});
