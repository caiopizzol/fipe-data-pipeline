import { unlink } from "node:fs/promises";
import { z } from "zod";
import { env } from "./config.js";
import { writeOutput } from "./output.js";

const DAILY_PREFIX = "daily/";
const MONTHLY_PREFIX = "monthly/";
const DAILY_KEEP = 14;
const MONTHLY_KEEP = 12;
const SCRATCH_DB = "fipe_restore_drill";

interface R2Config {
  accessKeyId: string;
  secretAccessKey: string;
  endpoint: string;
  bucket: string;
}

function requireR2(): R2Config {
  const { R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_ENDPOINT, R2_BUCKET } = env;
  if (!R2_ACCESS_KEY_ID || !R2_SECRET_ACCESS_KEY || !R2_ENDPOINT || !R2_BUCKET) {
    throw new Error(
      "R2 not configured: set R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_ENDPOINT, R2_BUCKET",
    );
  }
  return {
    accessKeyId: R2_ACCESS_KEY_ID,
    secretAccessKey: R2_SECRET_ACCESS_KEY,
    endpoint: R2_ENDPOINT,
    bucket: R2_BUCKET,
  };
}

function awsEnv(r2: R2Config) {
  return {
    ...process.env,
    AWS_ACCESS_KEY_ID: r2.accessKeyId,
    AWS_SECRET_ACCESS_KEY: r2.secretAccessKey,
    AWS_DEFAULT_REGION: "auto",
  };
}

async function run(cmd: string[], runEnv?: NodeJS.ProcessEnv): Promise<string> {
  const proc = Bun.spawn(cmd, { stdout: "pipe", stderr: "pipe", env: runEnv });
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  if (code !== 0) {
    throw new Error(
      `${cmd.slice(0, 2).join(" ")} exited ${code}: ${stderr.trim() || stdout.trim()}`,
    );
  }
  return stdout;
}

function utcStamp(d: Date): string {
  return d.toISOString().replace(/[-:]/g, "").replace(/\.\d+/, "");
}

function withDatabase(url: string, dbName: string): string {
  const u = new URL(url);
  u.pathname = `/${dbName}`;
  return u.toString();
}

const listingSchema = z.object({
  Contents: z.array(z.object({ Key: z.string() })).optional(),
});

async function s3DumpKeys(r2: R2Config, prefix: string): Promise<string[]> {
  const out = await run(
    [
      "aws",
      "s3api",
      "list-objects-v2",
      "--bucket",
      r2.bucket,
      "--prefix",
      prefix,
      "--endpoint-url",
      r2.endpoint,
      "--output",
      "json",
    ],
    awsEnv(r2),
  );
  if (!out.trim()) return [];
  const parsed = listingSchema.parse(JSON.parse(out));
  return (parsed.Contents ?? []).map((o) => o.Key).filter((k) => k.endsWith(".dump"));
}

async function s3Copy(r2: R2Config, from: string, to: string): Promise<void> {
  await run(
    ["aws", "s3", "cp", from, to, "--endpoint-url", r2.endpoint, "--only-show-errors"],
    awsEnv(r2),
  );
}

async function s3Delete(r2: R2Config, key: string): Promise<void> {
  await run(
    [
      "aws",
      "s3api",
      "delete-object",
      "--bucket",
      r2.bucket,
      "--key",
      key,
      "--endpoint-url",
      r2.endpoint,
    ],
    awsEnv(r2),
  );
}

async function prune(r2: R2Config, prefix: string, keep: number): Promise<number> {
  const keys = (await s3DumpKeys(r2, prefix)).sort();
  const toDelete = keys.slice(0, Math.max(0, keys.length - keep));
  for (const key of toDelete) {
    await s3Delete(r2, key);
  }
  return toDelete.length;
}

export async function runBackup(): Promise<void> {
  const r2 = requireR2();
  const now = new Date();
  const stamp = utcStamp(now);
  const tmp = `/tmp/fipe-${stamp}.dump`;

  try {
    writeOutput(`[backup] pg_dump -> ${tmp}`);
    await run(["pg_dump", "-Fc", "--no-owner", "--no-privileges", "-f", tmp, env.DATABASE_URL]);
    writeOutput(`[backup] dump ${(Bun.file(tmp).size / 1e6).toFixed(1)} MB`);

    const dailyKey = `${DAILY_PREFIX}fipe-${stamp}.dump`;
    await s3Copy(r2, tmp, `s3://${r2.bucket}/${dailyKey}`);
    writeOutput(`[backup] uploaded ${dailyKey}`);

    const ym = `${now.getUTCFullYear()}${String(now.getUTCMonth() + 1).padStart(2, "0")}`;
    const monthlyKey = `${MONTHLY_PREFIX}fipe-${ym}.dump`;
    if (!(await s3DumpKeys(r2, MONTHLY_PREFIX)).includes(monthlyKey)) {
      await s3Copy(r2, tmp, `s3://${r2.bucket}/${monthlyKey}`);
      writeOutput(`[backup] uploaded ${monthlyKey}`);
    }

    const prunedDaily = await prune(r2, DAILY_PREFIX, DAILY_KEEP);
    const prunedMonthly = await prune(r2, MONTHLY_PREFIX, MONTHLY_KEEP);
    writeOutput(`[backup] pruned daily=${prunedDaily} monthly=${prunedMonthly}`);
    writeOutput("[backup] done");
  } finally {
    await unlink(tmp).catch(() => {});
  }
}

export async function runRestoreDrill(): Promise<void> {
  const r2 = requireR2();
  const keys = (await s3DumpKeys(r2, DAILY_PREFIX)).sort();
  const latest = keys.at(-1);
  if (!latest) {
    throw new Error("[restore-drill] no daily backups found");
  }
  const tmp = "/tmp/restore-drill.dump";

  writeOutput(`[restore-drill] downloading ${latest}`);
  await s3Copy(r2, `s3://${r2.bucket}/${latest}`, tmp);

  const toc = await run(["pg_restore", "-l", tmp]);
  const tocEntries = toc
    .split("\n")
    .filter((l) => /TABLE DATA|MATERIALIZED VIEW|INDEX|SEQUENCE/.test(l)).length;
  writeOutput(`[restore-drill] archive TOC entries: ${tocEntries}`);

  const adminUrl = withDatabase(env.DATABASE_URL, "postgres");
  const scratchUrl = withDatabase(env.DATABASE_URL, SCRATCH_DB);
  await run([
    "psql",
    adminUrl,
    "-v",
    "ON_ERROR_STOP=1",
    "-c",
    `DROP DATABASE IF EXISTS ${SCRATCH_DB};`,
  ]);
  await run(["psql", adminUrl, "-v", "ON_ERROR_STOP=1", "-c", `CREATE DATABASE ${SCRATCH_DB};`]);
  try {
    await run(["pg_restore", "--no-owner", "--no-privileges", "-d", scratchUrl, tmp]);
    const count = Number.parseInt(
      (await run(["psql", scratchUrl, "-tAc", "SELECT count(*) FROM prices;"])).trim(),
      10,
    );
    writeOutput(`[restore-drill] restored prices rows: ${count}`);
    if (!(count > 0)) {
      throw new Error("[restore-drill] restored database has 0 prices");
    }
  } finally {
    await run([
      "psql",
      adminUrl,
      "-v",
      "ON_ERROR_STOP=1",
      "-c",
      `DROP DATABASE IF EXISTS ${SCRATCH_DB};`,
    ]).catch(() => {});
    await unlink(tmp).catch(() => {});
  }
  writeOutput("[restore-drill] OK");
}
