#!/bin/sh
list=markdown-limits.txt
[ -f "$list" ] || { echo "$list is missing. List each Markdown file as '<line limit> <path>'." >&2; exit 1; }

paths=$(git -c core.quotePath=false ls-files --cached --others --exclude-standard -- \
  ':(icase)*.md' ':(icase)*.mdx' ':(icase)*.markdown') || exit 1

problems() {
  printf '%s\n' "$paths" | while IFS= read -r file; do
    case $file in
      '') continue ;;
      \"*) echo "$file is not in $list. Use a path that Git can print without quoting."; continue ;;
    esac
    [ "$file" = CHANGELOG.md ] && continue
    if [ -L "$file" ]; then
      echo "$file must be a regular file."
      continue
    fi
    [ -f "$file" ] || continue
    limit=$(awk -v f="$file" '/^[0-9]+ / && substr($0, index($0, " ") + 1) == f { print $1 }' "$list")
    if [ -z "$limit" ]; then
      echo "$file is not in $list."
    elif [ "$(printf '%s\n' "$limit" | wc -l)" -gt 1 ]; then
      echo "$file is in $list more than once."
    else
      lines=$(awk 'END { print NR }' < "$file") || { echo "Cannot read $file."; continue; }
      if [ "$lines" -gt "$limit" ]; then
        echo "$file has $lines lines; the limit is $limit."
      fi
    fi
  done
  while read -r limit file || [ -n "$limit$file" ]; do
    case $limit in
      '' | *[!0-9]*) echo "$list: expected '<line limit> <path>', got '$limit $file'." ;;
      *)
        if [ ! -f "$file" ] || ! printf '%s\n' "$paths" | grep -Fxq -- "$file"; then
          echo "$file is in $list but has no matching Markdown file."
        fi
        ;;
    esac
  done < "$list"
}

found=$(problems)
[ -z "$found" ] && exit 0
printf '%s\n' "$found" >&2
echo "Markdown is guarded. Put rules in types, lint rules or tests, and keep docs to what a reader needs. Add a file or raise a limit in $list only when a person asked for that text. Changelogs that release-please writes are exempt." >&2
exit 1
