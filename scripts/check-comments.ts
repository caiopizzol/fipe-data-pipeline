import { readFileSync } from "node:fs";
import { parseSync } from "vite-plus";

for (const path of readFileSync(0, "utf8").split("\0")) {
  if (!path) continue;

  const source = readFileSync(path, "utf8");
  const { comments, errors } = parseSync(path, source, {
    astType: "ts",
    lang: path.endsWith(".js") ? "jsx" : undefined,
  });
  const firstError = errors[0];
  if (firstError) {
    process.stderr.write(`${path}: ${firstError.message}\n`);
    process.exitCode = 1;
  }
  let line = 1;
  let offset = 0;
  for (const comment of comments) {
    line += source.slice(offset, comment.start).split(/\r\n?|\n|\u2028|\u2029/).length - 1;
    offset = comment.start;
    process.stderr.write(
      `${path}:${line}: Remove this comment. Fix any suppressed errors in the code.\n`,
    );
    process.exitCode = 1;
  }
}
