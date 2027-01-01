import type { CrawlBacklog } from "../db/repository.js";
import type { ReferenceTable } from "../fipe/types.js";
import { parseReferenceMonth } from "./reference.js";
import { writeOutput, writeError } from "../output.js";

const REFRESH_LOCK_KEY = "fipe_refresh";

export interface ReferenceCursor {
  month: number;
  year: number;
}

export interface RefreshReference extends ReferenceCursor {
  code: number;
  label: string;
}

export interface RefreshValidationInput {
  backlog: CrawlBacklog;
  priceCount: number;
  previousPublishedPriceCount?: number;
}

export interface RefreshValidationDecision {
  valid: boolean;
  backlogTotal: number;
  minimumPriceCount?: number;
  priceFloorPassed: boolean;
}

export interface RefreshOptions {
  backup?: boolean;
  start?: ReferenceCursor | "all";
  log?: (message: string) => void;
  error?: (message: string) => void;
}

type RefreshExitCode = 0 | 1;
type RunBackup = () => Promise<void>;

interface RefreshLock {
  release: () => Promise<void>;
}

export interface PublicationSideEffectRepository {
  getPublishedReferencesPendingLatestPricesRefreshCount: () => Promise<number>;
  refreshLatestPrices: () => Promise<void>;
  markPublishedReferencesLatestPricesRefreshed: () => Promise<void>;
  getPublishedReferencesPendingBackupCount: () => Promise<number>;
  markPublishedReferencesBackedUp: () => Promise<void>;
}

export function toRefreshReference(reference: ReferenceTable): RefreshReference {
  const { month, year } = parseReferenceMonth(reference.Mes);
  return {
    code: reference.Codigo,
    label: reference.Mes.trim(),
    month,
    year,
  };
}

export function isReferenceNewerThan(
  reference: ReferenceCursor,
  latestPublished: ReferenceCursor,
): boolean {
  return (
    reference.year > latestPublished.year ||
    (reference.year === latestPublished.year && reference.month > latestPublished.month)
  );
}

export function selectTargetReferences(
  officialReferences: ReferenceTable[],
  latestPublished?: ReferenceCursor,
  start?: ReferenceCursor | "all",
): RefreshReference[] {
  const ordered = officialReferences
    .map(toRefreshReference)
    .sort((a, b) => a.year - b.year || a.month - b.month || a.code - b.code);
  if (latestPublished) return ordered.filter((ref) => isReferenceNewerThan(ref, latestPublished));
  if (start === "all") return ordered;
  if (start) {
    const targets = ordered.filter((ref) => !isReferenceNewerThan(start, ref));
    if (targets.length === 0) {
      const month = `${start.year}-${String(start.month).padStart(2, "0")}`;
      throw new Error(`FIPE has no reference from ${month} onward`);
    }
    return targets;
  }
  return ordered.slice(-1);
}

export function getBacklogTotal(backlog: CrawlBacklog): number {
  return backlog.uncrawledBrands + backlog.uncrawledModels + backlog.uncrawledModelYears;
}

export function getMinimumPriceCount(previousPublishedPriceCount: number): number {
  return Math.ceil(previousPublishedPriceCount * 0.9);
}

export function validateRefreshCandidate(input: RefreshValidationInput): RefreshValidationDecision {
  const backlogTotal = getBacklogTotal(input.backlog);
  const minimumPriceCount =
    input.previousPublishedPriceCount === undefined
      ? undefined
      : getMinimumPriceCount(input.previousPublishedPriceCount);
  const priceFloorPassed =
    input.priceCount > 0 &&
    (minimumPriceCount === undefined || input.priceCount >= minimumPriceCount);

  return {
    valid: backlogTotal === 0 && priceFloorPassed,
    backlogTotal,
    minimumPriceCount,
    priceFloorPassed,
  };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function pingHealthcheck(
  healthcheckUrl: string | undefined,
  event: "start" | "success" | "fail",
): Promise<void> {
  if (!healthcheckUrl) return;

  const url =
    event === "start"
      ? `${healthcheckUrl}/start`
      : event === "fail"
        ? `${healthcheckUrl}/fail`
        : healthcheckUrl;

  try {
    await fetch(url);
  } catch {}
}

async function acquireRefreshLock(): Promise<RefreshLock | undefined> {
  const { postgresClient } = await import("../db/connection.js");
  const reservedSql = await postgresClient.reserve();

  try {
    const [lock] = await reservedSql<{ acquired: boolean }[]>`
      SELECT pg_try_advisory_lock(hashtext(${REFRESH_LOCK_KEY})) AS acquired
    `;

    if (lock?.acquired !== true) {
      reservedSql.release();
      return undefined;
    }

    return {
      release: async () => {
        try {
          await reservedSql`
            SELECT pg_advisory_unlock(hashtext(${REFRESH_LOCK_KEY}))
          `;
        } finally {
          reservedSql.release();
        }
      },
    };
  } catch (error) {
    reservedSql.release();
    throw error;
  }
}

function logValidationFailure(
  target: RefreshReference,
  backlog: CrawlBacklog,
  priceCount: number,
  decision: RefreshValidationDecision,
  previousPublishedPriceCount: number | undefined,
  errorLog: (message: string) => void,
): void {
  errorLog(`[refresh] validation failed for reference ${target.code} (${target.label})`);
  errorLog(
    `[refresh] backlog: brands=${backlog.uncrawledBrands} ` +
      `models=${backlog.uncrawledModels} model-years=${backlog.uncrawledModelYears}`,
  );

  if (decision.minimumPriceCount === undefined) {
    errorLog(`[refresh] price count: current=${priceCount}; no previous published reference`);
    return;
  }

  errorLog(
    `[refresh] price count: current=${priceCount} ` +
      `previous=${previousPublishedPriceCount} minimum=${decision.minimumPriceCount}`,
  );
}

async function completePendingLatestPricesRefresh(
  repo: PublicationSideEffectRepository,
  log: (message: string) => void,
): Promise<void> {
  const pendingCount = await repo.getPublishedReferencesPendingLatestPricesRefreshCount();
  if (pendingCount === 0) return;

  log(`[refresh] refreshing latest_prices for ${pendingCount} published reference(s)`);
  await repo.refreshLatestPrices();
  await repo.markPublishedReferencesLatestPricesRefreshed();
}

export async function completePendingPublicationSideEffects(
  repo: PublicationSideEffectRepository,
  backup: boolean,
  runBackup: RunBackup,
  log: (message: string) => void,
): Promise<void> {
  await completePendingLatestPricesRefresh(repo, log);

  if (!backup) return;

  const pendingBackupCount = await repo.getPublishedReferencesPendingBackupCount();
  if (pendingBackupCount === 0) return;

  log(`[refresh] running backup for ${pendingBackupCount} published reference(s)`);
  await runBackup();
  await repo.markPublishedReferencesBackedUp();
}

export async function runRefresh(options: RefreshOptions = {}): Promise<RefreshExitCode> {
  const log = options.log ?? writeOutput;
  const errorLog = options.error ?? writeError;
  let healthcheckUrl: string | undefined;
  let lock: RefreshLock | undefined;
  let exitCode: RefreshExitCode = 1;

  try {
    const { env } = await import("../config.js");
    healthcheckUrl = env.HC_REFRESH_URL;

    lock = await acquireRefreshLock();
    if (!lock) {
      log("[refresh] refresh is already running");
      exitCode = 0;
      return exitCode;
    }

    await pingHealthcheck(healthcheckUrl, "start");

    const [{ fipeClient }, repo, { crawl }] = await Promise.all([
      import("../fipe/client.js"),
      import("../db/repository.js"),
      import("./processor.js"),
    ]);

    log("[refresh] fetching official reference tables");
    const officialReferences = await fipeClient.getReferenceTables();
    const latestPublished = await repo.getLatestPublishedReference();
    const targets = selectTargetReferences(officialReferences, latestPublished, options.start);
    if (latestPublished && options.start) {
      log("[refresh] ignoring the start option: a month is already published");
    }
    const runBackup: RunBackup = async () => {
      const backupModule = await import("../backup.js");
      await backupModule.runBackup();
    };

    await completePendingPublicationSideEffects(repo, options.backup === true, runBackup, log);

    if (targets.length === 0) {
      log("[refresh] nothing new");
      exitCode = 0;
      return exitCode;
    }

    log(`[refresh] found ${targets.length} target reference(s)`);

    let previousPublishedPriceCount =
      latestPublished === undefined
        ? undefined
        : await repo.getReferencePriceCount(latestPublished.id);

    for (const target of targets) {
      log(`[refresh] crawling reference ${target.code} (${target.label})`);

      try {
        const existing = await repo.getReferenceByCode(target.code);
        if (existing && !existing.publishedAt) await repo.reopenEmptyListings(existing.id);
        const emptyListings = new Set<string>();
        const crawlOptions = { referenceCode: target.code, onProgress: log, emptyListings };
        await crawl(crawlOptions);
        const hasPendingListings = async () => {
          const crawled = await repo.getReferenceByCode(target.code);
          const pending = crawled && (await repo.getCrawlBacklog(crawled.id));
          return pending !== undefined && pending.uncrawledBrands + pending.uncrawledModels > 0;
        };
        let knownEmpty = -1;
        while (emptyListings.size > knownEmpty && (await hasPendingListings())) {
          knownEmpty = emptyListings.size;
          log(`[refresh] rechecking pending listings for reference ${target.code}`);
          await crawl(crawlOptions);
        }
      } catch (error) {
        errorLog(`[refresh] crawl failed for reference ${target.code}: ${errorMessage(error)}`);
        exitCode = 1;
        return exitCode;
      }

      const reference = await repo.getReferenceByCode(target.code);
      if (!reference) {
        throw new Error(`reference ${target.code} was not found after crawl`);
      }

      const [backlog, priceCount, missing] = await Promise.all([
        repo.getCrawlBacklog(reference.id),
        repo.getReferencePriceCount(reference.id),
        repo.getMissingPriceCount(reference.id),
      ]);
      log(`[refresh] reference ${target.code}: ${missing} model-year(s) without a price`);
      const decision = validateRefreshCandidate({
        backlog,
        priceCount,
        previousPublishedPriceCount,
      });

      if (!decision.valid) {
        if (!decision.priceFloorPassed && missing > 0) await repo.reopenMissingPrices(reference.id);
        logValidationFailure(
          target,
          backlog,
          priceCount,
          decision,
          previousPublishedPriceCount,
          errorLog,
        );
        exitCode = 1;
        return exitCode;
      }

      await repo.markReferencePublished(target.code);
      await completePendingLatestPricesRefresh(repo, log);
      previousPublishedPriceCount = priceCount;
      log(`[refresh] published reference ${target.code}`);
    }

    await completePendingPublicationSideEffects(repo, options.backup === true, runBackup, log);

    exitCode = 0;
    return exitCode;
  } catch (error) {
    errorLog(`[refresh] failed: ${errorMessage(error)}`);
    exitCode = 1;
    return exitCode;
  } finally {
    if (lock) {
      try {
        await lock.release();
      } catch (error) {
        errorLog(`[refresh] failed to release advisory lock: ${errorMessage(error)}`);
      }
    }
    if (lock || exitCode !== 0) {
      await pingHealthcheck(healthcheckUrl, exitCode === 0 ? "success" : "fail");
    }
  }
}
