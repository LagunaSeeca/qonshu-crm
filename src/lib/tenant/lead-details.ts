import { z } from "zod";
import type { Lead, Prisma } from "@prisma/client";

// Meeting / building-size / hardware-interest fields on a Lead. Shared by PATCH /api/leads/[id]
// and the stage-move body so both accept exactly the same shape.
const qty = z.number().int().min(0).max(1_000_000);
const text = (max: number) => z.string().trim().max(max);

export const LeadDetailsSchema = z.object({
  meetingAt: z.string().datetime().nullable().optional(),
  meetingNote: text(4000).nullable().optional(),
  apartmentCount: qty.nullable().optional(),
  totalArea: z.number().min(0).max(100_000_000).nullable().optional(),
  wantsHardware: z.boolean().optional(),
  hwElevatorQty: qty.nullable().optional(),
  hwDoorQty: qty.nullable().optional(),
  hwParkingQty: qty.nullable().optional(),
  hardwareNote: text(2000).nullable().optional(),
});

export type LeadDetailsInput = Partial<{
  meetingAt: Date | null; meetingNote: string | null;
  apartmentCount: number | null; totalArea: number | null;
  wantsHardware: boolean;
  hwElevatorQty: number | null; hwDoorQty: number | null; hwParkingQty: number | null;
  hardwareNote: string | null;
}>;

export const LEAD_DETAIL_KEYS = [
  "meetingAt", "meetingNote", "apartmentCount", "totalArea", "wantsHardware",
  "hwElevatorQty", "hwDoorQty", "hwParkingQty", "hardwareNote",
] as const;

// zod output (ISO string for meetingAt) -> service input (Date).
export function parseLeadDetails(d: z.infer<typeof LeadDetailsSchema>): LeadDetailsInput {
  const out: LeadDetailsInput = {};
  for (const k of LEAD_DETAIL_KEYS) {
    if (d[k] !== undefined) (out as Record<string, unknown>)[k] = d[k];
  }
  if (d.meetingAt !== undefined) out.meetingAt = d.meetingAt === null ? null : new Date(d.meetingAt);
  return out;
}

const HW_KEYS = ["hwElevatorQty", "hwDoorQty", "hwParkingQty", "hardwareNote"] as const;

function blankToNull(v: string | null | undefined): string | null {
  return v === null || v === undefined || v.trim() === "" ? null : v.trim();
}

// The column writes for `d`, applying "wantsHardware=false clears the hardware detail".
// `current` is the lead as it stands, so a request that only sends hwDoorQty on a lead that does
// not want hardware cannot smuggle a quantity in.
export function detailsUpdate(
  current: Pick<Lead, "wantsHardware">, d: LeadDetailsInput,
): Prisma.LeadUncheckedUpdateInput {
  const u: Prisma.LeadUncheckedUpdateInput = {};
  if (d.meetingAt !== undefined) u.meetingAt = d.meetingAt;
  if (d.meetingNote !== undefined) u.meetingNote = blankToNull(d.meetingNote);
  if (d.apartmentCount !== undefined) u.apartmentCount = d.apartmentCount;
  if (d.totalArea !== undefined) u.totalArea = d.totalArea;
  if (d.wantsHardware !== undefined) u.wantsHardware = d.wantsHardware;
  if (d.hwElevatorQty !== undefined) u.hwElevatorQty = d.hwElevatorQty;
  if (d.hwDoorQty !== undefined) u.hwDoorQty = d.hwDoorQty;
  if (d.hwParkingQty !== undefined) u.hwParkingQty = d.hwParkingQty;
  if (d.hardwareNote !== undefined) u.hardwareNote = blankToNull(d.hardwareNote);
  const wants = d.wantsHardware ?? current.wantsHardware;
  const touchesHw = d.wantsHardware !== undefined || HW_KEYS.some((k) => d[k] !== undefined);
  if (!wants && touchesHw) {
    u.wantsHardware = false;
    for (const k of HW_KEYS) u[k] = null;
  }
  return u;
}

// Lead row -> JSON-safe object: Decimal becomes a number (m², 2dp).
export function serializeLead<T extends { totalArea?: Prisma.Decimal | null }>(
  lead: T,
): Omit<T, "totalArea"> & { totalArea: number | null } {
  return { ...lead, totalArea: lead.totalArea == null ? null : Number(lead.totalArea) };
}
