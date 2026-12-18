import { NextResponse } from "next/server";
import { ZodError } from "zod";
import { Prisma } from "@prisma/client";
import { ForbiddenError, NotFoundError } from "@/lib/auth/guards";
import { BuildingClaimedError } from "@/lib/tenant/building-claim";
import { WorkStatusChangedError } from "@/lib/tenant/work-status";
import { AssigneeNoAccessError } from "@/lib/tenant/work-items";
import { PlanBuildingsClashError } from "@/lib/tenant/prospect-plans";
import { SelfCollectingError } from "@/lib/tenant/settlements";
import { ContactRequiredError, MeetingRequiredError, NextActivityRequiredError } from "@/lib/tenant/leads";
import { EmailTakenError } from "@/lib/tenant/users";
export { ForbiddenError, NotFoundError };

export class UnauthorizedError extends Error {}

// Build a safe Content-Disposition for a download. The filename is user-supplied (uploaded),
// so injecting it raw lets a `"`, `\`, or CR/LF break the header. Emit an ASCII-sanitized
// `filename="…"` fallback plus an RFC 5987 `filename*` that carries the real (unicode) name.
export function contentDisposition(filename: string): string {
  const fallback = filename.replace(/[\r\n"\\]/g, "_").replace(/[^\x20-\x7e]/g, "_");
  return `attachment; filename="${fallback}"; filename*=UTF-8''${encodeURIComponent(filename)}`;
}

export function errorResponse(e: unknown): NextResponse {
  if (e instanceof UnauthorizedError)
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (e instanceof AssigneeNoAccessError)
    return NextResponse.json({ error: "assignee_no_access", message: e.message }, { status: 403 });
  if (e instanceof ForbiddenError)
    return NextResponse.json({ error: "forbidden" }, { status: 403 });
  if (e instanceof ZodError)
    return NextResponse.json({ error: e.message }, { status: 400 });
  // A taken building is a 409 carrying the per-caller message built in building-claim.ts.
  // Checked BEFORE the generic P2002 branch so the person is told who holds the building
  // rather than the bare "conflict" a unique-index violation would produce.
  if (e instanceof BuildingClaimedError)
    return NextResponse.json({ error: "building_claimed", message: e.message }, { status: 409 });
  // A well-formed request that the account's state makes impossible (a transfer against a
  // self-collecting building): 422, carrying the machine-readable reason so the UI can explain it
  // instead of showing a bare "forbidden" the caller's role does not actually warrant.
  if (e instanceof SelfCollectingError)
    return NextResponse.json({ error: e.reason, message: e.message }, { status: 422 });
  // A stage that demands contact details, reached (or occupied) by a lead that has none: 400, and
  // it NAMES THE MISSING FIELDS so the form can mark them instead of showing one opaque banner.
  //
  // HERE AND NOT IN A ROUTE. Four callers can raise this — leads POST, leads PATCH, the stage move
  // and the planner's new-building path — and a mapping parked in one of them leaves the other
  // three answering 500 for a request the client could have fixed. (That is not hypothetical: a
  // recent fix had to move exactly this kind of mapping out of a route for exactly that reason.)
  // Listed BEFORE the next-activity branch to mirror the order moveLeadStage checks them in.
  if (e instanceof ContactRequiredError)
    return NextResponse.json(
      { error: "contact_required", message: e.message, fields: e.fields }, { status: 400 },
    );
  if (e instanceof MeetingRequiredError)
    return NextResponse.json(
      { error: "meeting_required", message: e.message, fields: e.fields }, { status: 400 },
    );
  // A move into an OPEN stage with no next activity: a request the client can fix, so 400 rather
  // than the 500 an unknown error class gets. Thrown by moveLeadStage before any write.
  if (e instanceof NextActivityRequiredError)
    return NextResponse.json({ error: "next_activity_required", message: e.message }, { status: 400 });
  // An admin moving someone's login email onto an address another user already holds: 409, with a
  // machine-readable reason so the form can mark the email field rather than show the bare
  // "conflict" the generic P2002 branch below produces. Listed BEFORE that branch for the same
  // reason BuildingClaimedError is — both are unique-index violations wearing a specific meaning.
  // The message is deliberately generic (see users.ts): it must not reveal who holds the address.
  if (e instanceof EmailTakenError)
    return NextResponse.json({ error: "email_taken", message: e.message }, { status: 409 });
  // The card moved since the client last saw it; nothing was written. `status` is the current one.
  if (e instanceof WorkStatusChangedError)
    return NextResponse.json({ error: "status_changed", status: e.status }, { status: 409 });
  // The chosen person cannot open that lead/account, so the task would be a dead link in their list.
  if (e instanceof AssigneeNoAccessError)
    return NextResponse.json({ error: "assignee_no_access", message: e.message }, { status: 403 });
  // A plan naming buildings the owner already has: 409 with the NAMES, so the form can mark them.
  if (e instanceof PlanBuildingsClashError)
    return NextResponse.json(
      { error: "plan_buildings_exist", message: e.message, buildings: e.buildings }, { status: 409 },
    );
  if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") {
    return NextResponse.json({ error: "conflict" }, { status: 409 });
  }
  if (e instanceof NotFoundError)
    return NextResponse.json({ error: "not_found" }, { status: 404 });
  return NextResponse.json({ error: "server_error" }, { status: 500 });
}
