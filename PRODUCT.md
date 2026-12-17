# FIPE Data Pipeline

This pipeline supplies historical car prices to [fipe.chat](https://fipe.chat). It serves the
people who maintain or build on that PostgreSQL data. FIPE supplies the prices for cars
(vehicle type 1). The optional AI segment labels are our own. The website, public API and
scheduler live outside this repository.

## Which data to use

Read `latest_prices` for the latest published price of each model-year. A standalone `crawl`
can leave unfinished work in the raw tables. Only `refresh` publishes a month. It requires
all checkpoints to be complete. After the first publication, each month must also have at least
90% as many prices as the previous published month. These checks cannot guarantee full coverage.

See the [schema](initial.sql), [migrations](migrations/) and [operator guide](README.md).

## Checking changes

Run `bun run check` with Docker running. The [PostgreSQL integration tests](src/crawler/refresh.integration.test.ts)
exercise crawl retries with simulated FIPE responses and check the publication price floor.
The [refresh tests](src/crawler/refresh.test.ts) check that the view is updated before backup
and that failed work remains pending. The [SQL tests](src/db/latest-prices.test.ts) check the
published-only view after both a fresh setup and a migration.

Live FIPE requests, lock contention, classification accuracy and backup storage need separate
verification. Use the [classification preview](FEATURE_MAP.md) to check which models would be sent.
