# Preview models waiting for classification

Run `bun src/index.ts classify --dry-run` (or `-n`) to see up to 20 unlabeled models and a count
of the rest. The preview needs no AI key. It returns before calling AI or saving labels.
Use the CLI flags for automation. Output wording may change.

## Try it with a disposable database

Run this block from the repository root in Bash or Zsh with Bun and Docker available.
It uses a temporary PostgreSQL 17 container and stops it when the subshell exits.

```sh
(
  set -eu
  bun install --frozen-lockfile
  container=$(docker run --rm -d -e POSTGRES_PASSWORD=preview \
    -p 127.0.0.1::5432 postgres:17-alpine)
  trap 'docker stop "$container" >/dev/null' EXIT
  for attempt in {1..30}; do
    docker exec "$container" pg_isready -h 127.0.0.1 -U postgres && break
    sleep 1
  done
  address=$(docker port "$container" 5432/tcp)
  export DATABASE_URL="postgres://postgres:preview@$address/postgres"
  docker exec -i "$container" psql -U postgres -v ON_ERROR_STOP=1 < initial.sql
  docker exec -i "$container" psql -U postgres -v ON_ERROR_STOP=1 <<'SQL'
INSERT INTO brands (fipe_code, name) VALUES ('preview', 'Preview Brand');
INSERT INTO models (brand_id, fipe_code, name, segment)
VALUES (1, 'pending', 'Pending Model', NULL), (1, 'done', 'Labeled Model', 'SUV');
SQL
  bun --no-env-file src/index.ts classify --dry-run
  docker exec "$container" psql -U postgres -v ON_ERROR_STOP=1 -c \
    "SELECT name, segment FROM models ORDER BY name;"
)
```

The preview should list only `Preview Brand Pending Model`. The SQL result should still show
`SUV` for `Labeled Model` and a blank segment for `Pending Model`.

The [CLI test](src/cli.integration.test.ts) checks the empty list, the 20-model limit and
unchanged labels. It does not evaluate AI accuracy.
