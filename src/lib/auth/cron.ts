import { createHash, timingSafeEqual } from "node:crypto";
import type { NextRequest } from "next/server";

// FAILS CLOSED: with CRON_SECRET unset or blank every request is refused, including one that sends
// an empty bearer. Both sides are hashed first because timingSafeEqual needs equal lengths, and
// returning early on a length mismatch would leak the secret's length.
export function isCronAuthorized(req: NextRequest): boolean {
  const secret = process.env.CRON_SECRET?.trim();
  if (!secret) return false;
  const digest = (s: string) => createHash("sha256").update(s).digest();
  return timingSafeEqual(digest(req.headers.get("authorization") ?? ""), digest(`Bearer ${secret}`));
}
