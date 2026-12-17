import { z } from "zod";
import { writeError } from "./output.js";

const envSchema = z.object({
  DATABASE_URL: z.string().min(1),
  RATE_LIMIT_MS: z.coerce.number().default(800),
  MAX_THROTTLE_MS: z.coerce.number().default(5000),
  MAX_RETRIES: z.coerce.number().default(3),
  ANTHROPIC_API_KEY: z.string().optional(),
  FIPE_PROXY: z.string().url().optional(),
  HC_REFRESH_URL: z.string().url().optional(),
  R2_ACCESS_KEY_ID: z.string().optional(),
  R2_SECRET_ACCESS_KEY: z.string().optional(),
  R2_ENDPOINT: z.string().url().optional(),
  R2_BUCKET: z.string().optional(),
});

const parsed = envSchema.safeParse(process.env);

if (!parsed.success) {
  writeError("Invalid environment variables:", parsed.error.flatten());
  process.exit(1);
}

export const env = parsed.data;
