import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { expect, test } from "vite-plus/test";
import { TestPostgres } from "./test/postgres.js";

test("Bun can load the example environment before displaying CLI help", () => {
  const help = execFileSync("bun", ["--env-file=.env.example", "src/index.ts", "--help"], {
    env: { PATH: process.env.PATH },
    encoding: "utf8",
  });
  expect(help).toContain("crawl");
});

test("Docker reads the example throttle settings as numbers", () => {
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
    ],
    { encoding: "utf8", timeout: 120_000 },
  );
  expect(values.trim().split("\n")).toEqual([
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
    sql(`INSERT INTO models (brand_id, fipe_code, name)
         SELECT 1, i::text, 'Pending ' || i FROM generate_series(1, 22) i;`);
    const labels = "SELECT id, segment, segment_source FROM models ORDER BY id";
    const before = sql(labels);
    const output = preview("-n");
    expect(output.match(/Example Pending \d+/g)).toHaveLength(20);
    expect(output).toContain("and 2 more");
    expect(output).not.toContain("Labeled");
    expect(sql(labels)).toBe(before);
  } finally {
    postgres.stop();
  }
}, 180_000);
