import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/db/client";
import { getSessionUser } from "@/lib/auth/session";
import { planAccountMeeting, planFreeEntry, planLeadMeeting } from "@/lib/tenant/work-plan";
import { errorResponse, UnauthorizedError } from "@/lib/http";

// POST /api/work/plan — "book this on my calendar", from one body, four targets.
//
// NO NEW `Action` IN guards.ts. Each mode reuses the gate the thing it writes already has:
//
//   LEAD / NEW_BUILDING  leadScopeWhere, inside the service (it refuses PARTNER_VIEWER,
//                        ONBOARDING and a session with no company before reading the body's ids)
//   ACCOUNT              edit_accounts + accountScopeWhere, i.e. getWritableAccount's two halves
//   NONE                 plan-entries.ts create, which resolves the owner through
//                        resolveAssignableOwner (same two roles refused)
//
// So there is no capability here that is not already enforced one layer down, and nothing for a
// route-only gate to drift away from.

// A planned item's time box: `startAt` is the start, `dueAt` the end — and `dueAt` is the only
// column overdue is ever computed from. Nothing about a deadline passing is stored.
//
// WHAT EACH KIND NEEDS. A plain TASK is a to-do with a date and no clock ("call them back
// sometime this week"), so `startAt` is optional. A CALL, MEETING or EMAIL is a thing that happens
// AT a time, and a meeting with no start time is not a plan — it is a reminder — so those three
// require both ends. Enforced here, in the schema, because it is a pure fact about the body: no
// database read can make `startAt` more or less required.
const Activity = z.object({
  kind: z.enum(["TASK", "CALL", "MEETING", "EMAIL"]),
  // Trimmed BEFORE the length check, so a title of 120 spaces is a 400 rather than a row whose
  // title renders as nothing.
  title: z.string().trim().min(1).max(120),
  startAt: z.string().datetime().optional(),
  dueAt: z.string().datetime(),
  // Optional free-text note, stored on whichever of Task / AccountTask / PlanEntry the mode writes.
  // Trimmed before the cap, matching title. work-plan.ts maps whitespace-only to NULL, so "no
  // note" is one value in the database rather than two.
  notes: z.string().trim().max(2000).optional(),
});

const Body = z.object({
  mode: z.enum(["LEAD", "ACCOUNT", "NEW_BUILDING", "NONE"]),
  leadId: z.string().min(1).optional(),
  accountId: z.string().min(1).optional(),
  newBuilding: z.object({
    // The building name IS the claim identity (normalizeBuildingName of it), so a blank or
    // whitespace-only name would claim the empty key — one claim shared by every unnamed building
    // in the company.
    name: z.string().trim().min(1).max(200),
    // OPTIONAL, like the leads POST: planning a first visit to a building you have only driven
    // past is the normal case, and the new lead lands in the team's first stage, which is not a
    // flagged one. If an admin HAS flagged that first column, createLeadInTx refuses with
    // `contact_required` before anything is written — lead, claim and meeting all or nothing.
    contactName: z.string().trim().max(200).optional(),
    phone: z.string().trim().max(40).optional(),
  }).optional(),
}).and(Activity).superRefine((b, ctx) => {
  // The time box must be a box. `dueAt` is the END, so an end at or before the start is not a
  // short meeting, it is a typo — and it would read as instantly overdue.
  if (b.startAt && !(new Date(b.dueAt) > new Date(b.startAt))) {
    ctx.addIssue({ code: "custom", path: ["dueAt"], message: "dueAt must be after startAt" });
  }
  if (b.kind !== "TASK" && !b.startAt) {
    ctx.addIssue({ code: "custom", path: ["startAt"], message: `startAt is required for a ${b.kind}` });
  }
  // The id the mode needs. Required HERE rather than left to the service, so a missing id is a 400
  // that names the field instead of a 404 about a record nobody asked for.
  if (b.mode === "LEAD" && !b.leadId) {
    ctx.addIssue({ code: "custom", path: ["leadId"], message: "leadId is required for mode LEAD" });
  }
  if (b.mode === "ACCOUNT" && !b.accountId) {
    ctx.addIssue({ code: "custom", path: ["accountId"], message: "accountId is required for mode ACCOUNT" });
  }
  if (b.mode === "NEW_BUILDING" && !b.newBuilding) {
    ctx.addIssue({ code: "custom", path: ["newBuilding"], message: "newBuilding is required for mode NEW_BUILDING" });
  }
});

export async function POST(req: NextRequest) {
  try {
    const user = await getSessionUser(); if (!user) throw new UnauthorizedError();
    const b = Body.parse(await req.json());
    const activity = {
      kind: b.kind, title: b.title,
      startAt: b.startAt ? new Date(b.startAt) : null,
      dueAt: new Date(b.dueAt),
      notes: b.notes,
    };

    // NO ROLE GATE ON THIS SWITCH. Each branch's service is the gate; adding a second one here
    // would be a copy that can drift from the one that actually protects the row.
    const result =
      b.mode === "NONE" ? await planFreeEntry(prisma, user, activity)
      : b.mode === "ACCOUNT" ? await planAccountMeeting(prisma, user, b.accountId!, activity)
      : await planLeadMeeting(prisma, user, {
          leadId: b.mode === "LEAD" ? b.leadId : undefined,
          // `?? ""` only to satisfy work-plan.ts's NewBuildingInput, which still types
          // contactName as a required string (that file is owned elsewhere). Harmless: the empty
          // string is blank by the service's trim rule, so it normalizes to NULL on the row and
          // counts as missing for the requiresContact check — identical to passing undefined.
          newBuilding: b.mode === "NEW_BUILDING" && b.newBuilding
            ? { ...b.newBuilding, contactName: b.newBuilding.contactName ?? "" }
            : undefined,
          activity,
        });

    return NextResponse.json(result, { status: 201 });
  } catch (e) {
    // errorResponse maps BuildingClaimedError to 409 carrying ONLY the per-caller message built in
    // building-claim.ts — never the holder's record id and never a link, because on every path
    // that reaches this 409 the holder is by construction out of the caller's scope (claimMessage
    // adds a link only for the holder themselves, a team admin of the holder's own team, or a super
    // admin, all of whom would have matched the scoped findFirst and taken the link branch
    // instead). A raw P2002 cannot escape either: the claim is read under the advisory lock inside
    // the same transaction as the insert, so a concurrent planner loses the race with a 409 rather
    // than with a unique-index violation.
    return errorResponse(e);
  }
}
