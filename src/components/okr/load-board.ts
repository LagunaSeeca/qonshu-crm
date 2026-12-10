import { prisma } from "@/db/client";
import type { SessionUser } from "@/lib/auth/guards";
import { getOkrBoard, type OkrBoardObjectiveNoMoney } from "@/lib/tenant/okrs";
import { quarterOf, type FiscalQuarter } from "@/lib/fiscal-quarter";
import type { Status } from "./okr-ui";

export type LoadedBoard = {
  quarter: FiscalQuarter & { daysTotal: number; daysElapsed: number };
  score: number | null;
  // Widened to the money-free row shape: every Full row satisfies it, and nothing here reads a
  // money-only key, so there is no way to index one off the union.
  objectives: OkrBoardObjectiveNoMoney[];
  skippedAccounts: number;
};

/** Current quarter's board, or null on ANY failure (live partner metrics can be slow or throw). */
export async function loadCurrentBoard(user: SessionUser): Promise<LoadedBoard | null> {
  try {
    const board = await getOkrBoard(prisma, user, quarterOf(new Date()));
    return {
      quarter: board.quarter,
      score: board.score,
      objectives: board.objectives,
      skippedAccounts: board.autoStatus.skippedAccounts,
    };
  } catch {
    return null;
  }
}

const RANK: Record<Status, number> = { behind: 3, at_risk: 2, on_track: 1, no_data: 0 };
/** An objective has no status of its own: it is its worst key result, or no_data if none has data. */
export function objectiveStatus(o: OkrBoardObjectiveNoMoney): Status {
  let worst: Status = "no_data";
  for (const kr of o.keyResults) if (RANK[kr.status] > RANK[worst]) worst = kr.status;
  return worst;
}
