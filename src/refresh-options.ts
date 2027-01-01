import { z } from "zod";

export const refreshOptions = z
  .object({
    backup: z.boolean().optional(),
    fullHistory: z.boolean().optional(),
    from: z
      .string()
      .regex(/^[1-9]\d{3}-(0[1-9]|1[0-2])$/, "Expected --from YYYY-MM")
      .transform((value) => ({ year: Number(value.slice(0, 4)), month: Number(value.slice(5)) }))
      .optional(),
  })
  .transform(({ backup, from, fullHistory }) => ({
    backup,
    start: fullHistory ? ("all" as const) : from,
  }));
