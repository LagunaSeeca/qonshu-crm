import { prisma } from "@/db/client";
import type { SessionUser } from "@/lib/auth/guards";
import { quarterOf } from "@/lib/fiscal-quarter";
import { getOkrBoard, listMetrics } from "@/lib/tenant/okrs";
import { Deliverables } from "./Deliverables";
import type { DeliverableBoard } from "./deliverable-rows";

// Server half: loads the current quarter. A failure reaches the client as null, which shows a retry.
export async function DeliverablesSection({ user }: { user: SessionUser }) {
  const current = quarterOf(new Date());
  const board = await getOkrBoard(prisma, user, current).catch(() => null);
  // The same JSON the client gets from /api/okrs when it changes quarter (dates as strings).
  const initial = board ? (JSON.parse(JSON.stringify(board)) as DeliverableBoard) : null;
  return <Deliverables current={current} initial={initial} metrics={listMetrics(user)} />;
}
