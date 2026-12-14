// SERVICE ROW -> CLIENT ROW.
//
// types.ts mirrors the wire contract the page was specced against; the service
// (src/lib/tenant/prospects.ts) is what actually exists, and the two differ in vocabulary:
// warnings are lowercase `colleague | lead | account` carrying `holderName`, where the client union
// is `PROSPECT | LEAD | ACCOUNT` carrying `ownerName` / `name`. This is the ONE place that
// translation happens, and it copies exactly the fields the server disclosed and no others — an
// ACCOUNT warning never gains an id here because the service never sent one.
//
// It accepts either the server-side row (Dates) or the same row after a JSON round trip (strings),
// because the page builds rows from the service directly and the view rebuilds one from
// GET /api/prospects/[id] after a quick-add.

import type { ProspectRow as ServiceRow } from "@/lib/tenant/prospects";
import type { ProspectAttempt, ProspectRow, ProspectWarning } from "./types";

type When = string | Date;

export type ServiceRowLike = Omit<ServiceRow, "lastAttemptAt" | "promotedAt" | "createdAt" | "updatedAt" | "dueDate" | "overdue"> & {
  dueDate?: When | null;
  overdue?: boolean;
  lastAttemptAt?: When | null;
  promotedAt?: When | null;
  createdAt?: When;
  updatedAt?: When;
};

export type AttemptLike = {
  id: string;
  channel: string;
  outcome: string;
  note?: string | null;
  occurredAt: When;
};

export function toIso(v: When): string {
  return v instanceof Date ? v.toISOString() : v;
}

export function toClientAttempt(a: AttemptLike): ProspectAttempt {
  return {
    id: a.id,
    channel: a.channel as ProspectAttempt["channel"],
    outcome: a.outcome as ProspectAttempt["outcome"],
    note: a.note ?? null,
    occurredAt: toIso(a.occurredAt),
  };
}

function toClientWarning(w: ServiceRow["warnings"][number]): ProspectWarning {
  switch (w.kind) {
    case "colleague":
      return { kind: "PROSPECT", ownerName: w.holderName };
    case "lead":
      return { kind: "LEAD", ownerName: w.holderName, teamName: w.teamName, leadId: w.leadId };
    case "account":
      return { kind: "ACCOUNT", name: w.holderName, teamName: w.teamName };
  }
}

/** `attempts` must be newest-first; `lastAttempt` is read off the head. */
export function toClientRow(row: ServiceRowLike, attempts: AttemptLike[]): ProspectRow {
  const history = attempts.map(toClientAttempt);
  const head = history[0];
  return {
    id: row.id,
    area: row.area,
    areaKey: row.areaKey,
    buildingName: row.buildingName,
    address: row.address,
    contactName: row.contactName,
    phone: row.phone,
    email: row.email,
    notes: row.notes,
    status: row.status,
    buildingType: row.buildingType ?? null,
    street: row.street ?? null,
    floors: row.floors ?? null,
    units: row.units ?? null,
    sourceUrl: row.sourceUrl ?? null,
    dueDate: row.dueDate ? toIso(row.dueDate) : null,
    planId: row.planId ?? null,
    planName: row.planName ?? null,
    ownerId: row.ownerId,
    ownerName: row.ownerName,
    lastAttempt: head ? { channel: head.channel, outcome: head.outcome, occurredAt: head.occurredAt } : null,
    attemptCount: row.attemptCount,
    promotedLeadId: row.promotedLeadId,
    promotedAt: row.promotedAt ? toIso(row.promotedAt) : null,
    warnings: row.warnings.map(toClientWarning),
    attempts: history,
  };
}
