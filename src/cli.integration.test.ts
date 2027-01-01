import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { expect, test } from "vite-plus/test";
import { TestPostgres } from "./test/postgres.js";

test("Bun loads the example environment and explains crawl filters and backup retries", () => {
  const help = (command: string) =>
    execFileSync("bun", ["--env-file=.env.example", "src/index.ts", command, "--help"], {
      env: { PATH: process.env.PATH },
      encoding: "utf8",
    }).replace(/\s+/g, " ");
  const crawl = help("crawl");
  expect(crawl).toContain("Without --brand, all brands are eligible");
  expect(crawl).toContain("Clear all checkpoints for each selected reference before filtering");
  const refresh = help("refresh");
  expect(refresh).toContain("retry pending backups");
  expect(refresh).toContain("--from <YYYY-MM>");
  expect(refresh).toContain("--full-history");
});

test("Docker reads the example throttle and retry settings as numbers", () => {
  const values = execFileSync(
    "docker",
    [
      "run",
      "--rm",
      "--network",
      "none",
      "--env-file",
      ".env.example",
      "--entrypoint",
      "printenv",
      "postgres:17-alpine",
      "RATE_LIMIT_MS",
      "MAX_THROTTLE_MS",
      "MAX_RETRIES",
    ],
    { encoding: "utf8", timeout: 120_000 },
  );
  expect(values.trim().split("\n")).toEqual([
    expect.stringMatching(/^\d+$/),
    expect.stringMatching(/^\d+$/),
    expect.stringMatching(/^\d+$/),
  ]);
}, 130_000);

test("classification preview limits output and leaves every label intact", async () => {
  const postgres = new TestPostgres();
  try {
    await postgres.start(true);
    const sql = (query: string) => postgres.sql("postgres", query);
    sql(readFileSync(new URL("../initial.sql", import.meta.url), "utf8"));
    const env = { PATH: process.env.PATH, DATABASE_URL: postgres.url("postgres") };
    const preview = (flag: string) =>
      execFileSync("bun", ["--no-env-file", "src/index.ts", "classify", flag], {
        env,
        encoding: "utf8",
        timeout: 15_000,
      });
    sql(`INSERT INTO brands (fipe_code, name) VALUES ('59', 'Example');
         INSERT INTO models (brand_id, fipe_code, name, segment) VALUES (1, 'done', 'Labeled', 'SUV');`);
    expect(preview("--dry-run")).toContain("already classified");
    const addPending = (first: number, last: number) =>
      sql(`INSERT INTO models (brand_id, fipe_code, name)
           SELECT 1, i::text, 'Pending ' || i FROM generate_series(${first}, ${last}) i;`);
    const labels = "SELECT id, segment, segment_source FROM models ORDER BY id";
    addPending(1, 20);
    const atLimit = sql(labels);
    const full = preview("--dry-run");
    expect(full.match(/Example Pending \d+/g)).toHaveLength(20);
    expect(full).not.toContain("more");
    expect(sql(labels)).toBe(atLimit);

    addPending(21, 22);
    const before = sql(labels);
    const output = preview("-n");
    expect(output.match(/Example Pending \d+/g)).toHaveLength(20);
    expect(output).toContain("and 2 more");
    expect(output).not.toContain("Labeled");
    expect(sql(labels)).toBe(before);

    const failed = spawnSync("bun", ["--no-env-file", "src/index.ts", "classify"], {
      env,
      encoding: "utf8",
      timeout: 15_000,
    });
    expect(failed.status).toBe(1);
    expect(failed.stdout).toContain("Classified: 0, Failed: 22");
    expect(sql(labels)).toBe(before);
  } finally {
    postgres.stop();
  }
}, 180_000);
