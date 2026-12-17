import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, test } from "vite-plus/test";

function check(files: Record<string, string>) {
  const cwd = mkdtempSync(join(tmpdir(), "fipe-comments-"));
  try {
    execFileSync("git", ["init", "--quiet"], { cwd });
    for (const [name, source] of Object.entries(files)) {
      writeFileSync(join(cwd, name), source);
    }
    return spawnSync("sh", [resolve("scripts/check-suppressions.sh")], { cwd, encoding: "utf8" });
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

test("accepts shebangs and directive text inside strings", () => {
  const result = check({
    "cli.js": '#!/usr/bin/env bun\nconsole.log("// eslint-disable-line");',
    "cli.ts": '#!/usr/bin/env bun\nexport const example = "@ts-ignore";',
  });
  expect(result.status, result.stderr).toBe(0);
});

test("rejects comments even when the linter skips the file or suppresses its own report", () => {
  const result = check({
    "bundle.min.js": "/* hidden */",
    "command.ts": "#!/usr/bin/env bun\nrun(); // oxlint-disable-line\n// @ts-ignore",
    "example.jsx": "export const element = <p>{/* hidden */}</p>;",
  });
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("bundle.min.js:1");
  expect(result.stderr).toContain("command.ts:2");
  expect(result.stderr).toContain("command.ts:3");
  expect(result.stderr).toContain("example.jsx:1");
});
