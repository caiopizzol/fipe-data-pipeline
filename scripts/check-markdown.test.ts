import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, test } from "vite-plus/test";

function check(files: Record<string, string>, limits = "1 README.md\n", git = true) {
  const cwd = mkdtempSync(join(tmpdir(), "markdown-"));
  const env = { PATH: process.env.PATH, GIT_CEILING_DIRECTORIES: tmpdir() };
  try {
    mkdirSync(join(cwd, "docs"));
    writeFileSync(join(cwd, "markdown-limits.txt"), limits);
    writeFileSync(join(cwd, "README.md"), "one\n");
    if (git) {
      execFileSync("git", ["init", "-q"], { cwd, env });
      execFileSync("git", ["add", "README.md"], { cwd, env });
    }
    for (const [file, text] of Object.entries(files)) writeFileSync(join(cwd, file), text);
    return spawnSync("sh", [resolve("scripts/check-markdown.sh")], { cwd, env, encoding: "utf8" });
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

test("allows listed Markdown at its limit, ignored files and the release changelog", () => {
  const result = check({
    ".gitignore": "docs/ignored.md\n",
    "docs/ignored.md": "ignored",
    "CHANGELOG.md": "release\nnotes\n",
  });
  expect(result.status, result.stderr).toBe(0);
});

test.each(["new.md", "docs/CHANGELOG.md", "notes.MDX", "notes.markdown", 'a"b.md', "a\nb.md"])(
  "rejects unlisted Markdown at %j",
  (path) => {
    const result = check({ [path]: "" });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("not in markdown-limits.txt");
  },
);

test("counts an unterminated last line in tracked files even if later ignored", () => {
  const result = check({ ".gitignore": "*.md\n", "README.md": "one\ntwo" });
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("README.md has 2 lines");
});

test.each([
  ["oops README.md", "expected '<line limit> <path>'"],
  ["1 README.md\n2 README.md", "more than once"],
  ["1 README.md\n1 missing.md", "missing.md"],
])("rejects invalid limits %j without a trailing newline", (limits, problem) => {
  const result = check({}, limits);
  expect(result.status).toBe(1);
  expect(result.stderr).toContain(problem);
});

test("fails if Git cannot enumerate paths", () => {
  expect(check({}, "", false).status).toBe(1);
});
