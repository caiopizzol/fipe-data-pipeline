#!/bin/sh
set -eu
paths=$(mktemp)
trap 'rm -f "$paths"' EXIT
pattern='//|/\*|(eslint|oxlint)-(disable|enable)|biome-ignore|deno-lint-ignore|@ts-(ignore|expect-error|nocheck)'
git grep --untracked -lzE "$pattern" -- '*.ts' '*.tsx' '*.mts' '*.cts' '*.js' '*.jsx' '*.mjs' '*.cjs' > "$paths" || [ "$?" -eq 1 ]
bun "$(dirname "$0")/check-comments.ts" < "$paths"
