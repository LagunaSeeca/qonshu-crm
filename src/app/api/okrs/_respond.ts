import { NextResponse } from "next/server";
import { errorResponse } from "@/lib/http";
import { QuarterClosedError } from "@/lib/tenant/okrs";

// RangeError -> 400, a closed quarter -> 409, everything else -> errorResponse.
//
// The OKR service raises RangeError for the two things a CLIENT can get wrong but zod cannot check
// on its own: a fiscal year or quarter outside the calendar, and a `metric` string that is neither
// a catalogue key nor the MANUAL sentinel (the catalogue lives in code, so the route would have to
// import and mirror it to validate there). `errorResponse` has no RangeError branch, so without
// this they would answer 500 for a request the client could fix — and src/lib/http.ts is owned
// elsewhere, so the mapping lives here instead, in ONE place rather than in each of the seven
// handlers. Same shape as the /api/analytics route's local RangeError -> invalid_range mapping.
export function okrErrorResponse(e: unknown): NextResponse {
  if (e instanceof RangeError) return NextResponse.json({ error: "invalid_request", message: e.message }, { status: 400 });
  // A well-formed write against a quarter whose figures are frozen: 409 CONFLICT, not 403. The
  // caller's role is fine — the quarter's STATE is what makes the request impossible — and 409 is
  // the status the OKR admin client's `failure()` already special-cases ("this quarter is closed")
  // and that the API, until now, never actually returned. The message is the service's, which
  // names the quarter.
  if (e instanceof QuarterClosedError)
    return NextResponse.json({ error: "quarter_closed", message: e.message }, { status: 409 });
  return errorResponse(e);
}
