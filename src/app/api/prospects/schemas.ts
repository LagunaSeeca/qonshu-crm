import { z } from "zod";

// Phone is deliberately loose (+994 50 123 45 67, (012) 555-0101, ext. 4): the only thing rejected
// is a value with no digit in it. Email is shape-checked only when non-empty.
export const Phone = z.string().trim().max(40)
  .refine((v) => v === "" || /\d/.test(v), "phone must contain a digit").nullish();
export const Email = z.string().trim().max(200)
  .refine((v) => v === "" || z.string().email().safeParse(v).success, "invalid email").nullish();

// Shared building-planning fields. Only buildingName is ever required (see route files).
const Url = z.string().trim().max(500)
  .refine((v) => v === "" || z.string().url().safeParse(v).success, "invalid URL").nullish();
const Count = z.number().int().min(0).max(100000).nullish();
const DueDate = z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/, "dueDate must be YYYY-MM-DD").nullish();
export const PlanningFields = {
  buildingType: z.enum(["BUSINESS", "RESIDENTIAL"]).nullish(),
  street: z.string().trim().max(200).nullish(),
  floors: Count,
  units: Count,
  sourceUrl: Url,
  dueDate: DueDate,
  planId: z.string().min(1).nullish(),
};
