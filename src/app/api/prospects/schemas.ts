import { z } from "zod";

// Phone is deliberately loose (+994 50 123 45 67, (012) 555-0101, ext. 4): the only thing rejected
// is a value with no digit in it. Email is shape-checked only when non-empty.
export const Phone = z.string().trim().max(40)
  .refine((v) => v === "" || /\d/.test(v), "phone must contain a digit").nullish();
export const Email = z.string().trim().max(200)
  .refine((v) => v === "" || z.string().email().safeParse(v).success, "invalid email").nullish();
