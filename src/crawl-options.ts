import { z } from "zod";

function numberList(max: number) {
  return z.string().transform((value, ctx) => {
    const results = new Set<number>();
    for (const part of value.split(",")) {
      const match = /^(\d+)(?:\s*-\s*(\d+))?$/.exec(part.trim());
      const start = Number(match?.[1]);
      const end = Number(match?.[2] ?? start);
      if (!match || start < 1 || start > end || end > max) {
        ctx.addIssue({
          code: "custom",
          message: `Expected a number or ascending range from 1 to ${max}: ${part}`,
        });
        return z.NEVER;
      }
      for (let i = start; i <= end; i++) results.add(i);
    }
    return [...results].sort((a, b) => a - b);
  });
}

function parseCommaSeparated(value: string): string[] {
  return [
    ...new Set(
      value
        .split(",")
        .map((v) => v.trim())
        .filter(Boolean),
    ),
  ];
}

const codes = z.string().transform(parseCommaSeparated).pipe(z.array(z.string()).min(1));

export const crawlOptions = z
  .object({
    reference: z
      .string()
      .trim()
      .regex(/^\d+$/)
      .transform(Number)
      .pipe(z.int().positive())
      .optional(),
    year: numberList(9999).optional(),
    month: numberList(12).optional(),
    brand: codes.optional(),
    model: codes.optional(),
    classify: z.boolean().optional(),
    force: z.boolean().optional(),
  })
  .transform(({ reference, year, month, brand, model, classify, force }) => ({
    referenceCode: reference,
    years: year,
    months: month,
    brandCodes: brand,
    modelCodes: model,
    classify,
    force,
  }));
