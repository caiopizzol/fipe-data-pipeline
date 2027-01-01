import cliProgress from "cli-progress";
import { classifySingleModel } from "../classifier/segment-classifier.js";
import * as repo from "../db/repository.js";
import { FipeUnavailableError } from "../fipe/errors.js";
import { fipeClient } from "../fipe/client.js";
import { parseYearValue } from "../fipe/schemas.js";
import { parseReferenceMonth } from "./reference.js";
import { writeError, writeOutput } from "../output.js";

export { parseReferenceMonth } from "./reference.js";

function parsePrice(valor: string): string {
  return valor.replace("R$ ", "").replace(/\./g, "").replace(",", ".");
}

interface CrawlOptions {
  referenceCode?: number;
  years?: number[];
  months?: number[];
  brandCodes?: string[];
  modelCodes?: string[];
  classify?: boolean;
  force?: boolean;
  emptyListings?: Set<string>;
  onProgress?: (message: string) => void;
}

export async function crawl(options: CrawlOptions = {}): Promise<void> {
  const log = options.onProgress ?? writeOutput;

  async function readListing<T>(fetchList: () => Promise<T[]>, description: string): Promise<T[]> {
    const items = await fetchList();
    if (items.length > 0) return items;
    if (!options.emptyListings?.has(description)) {
      options.emptyListings?.add(description);
      throw new Error(`Empty listing: ${description}`);
    }
    log(`    Empty listing for ${description}, retrying once`);
    const confirmed = await fetchList();
    if (confirmed.length === 0) log(`    Confirmed empty listing for ${description}`);
    return confirmed;
  }

  log("Fetching reference tables...");
  const allRefs = await fipeClient.getReferenceTables();

  const currentYear = new Date().getFullYear();
  const years = options.years ?? [currentYear];

  const refs = options.referenceCode
    ? allRefs.filter((r) => r.Codigo === options.referenceCode)
    : allRefs.filter((r) => {
        const { year, month } = parseReferenceMonth(r.Mes);
        const yearMatch = years.includes(year);
        const monthMatch = !options.months || options.months.includes(month);
        return yearMatch && monthMatch;
      });

  if (refs.length === 0) {
    log("No reference tables found to process");
    return;
  }

  log(`Found ${refs.length} reference tables to process`);

  let totalPrices = 0;
  let classificationAttempts = 0;
  let classified = 0;
  const startTime = Date.now();

  for (const ref of refs) {
    const { month, year } = parseReferenceMonth(ref.Mes);
    const refRecord = await repo.upsertReferenceTable(ref.Codigo, month, year);

    log(`\nProcessing reference ${ref.Codigo} (${ref.Mes.trim()})...`);

    if (options.force) {
      log("  Force mode: clearing crawl status...");
      await repo.clearCrawlStatus(refRecord.id);
    }

    log("  Phase 1: Crawling brands...");
    const apiBrands = await fipeClient.getBrands(ref.Codigo);
    if (apiBrands.length === 0) throw new Error(`Empty brand list for reference ${ref.Codigo}`);
    const filteredBrands = options.brandCodes
      ? apiBrands.filter((b) => options.brandCodes?.includes(b.Value))
      : apiBrands;

    for (const b of filteredBrands) {
      const brand = await repo.upsertBrand(b.Value, b.Label);
      await repo.upsertReferenceBrand(refRecord.id, brand.id);
    }
    log(`    Crawled ${filteredBrands.length} brands`);

    const uncrawledBrands = await repo.getUncrawledReferenceBrands(refRecord.id);
    if (uncrawledBrands.length > 0) {
      log(`  Phase 2: Crawling models for ${uncrawledBrands.length} brands...`);

      for (const brand of uncrawledBrands) {
        try {
          const models = await readListing(
            async () => (await fipeClient.getModels(ref.Codigo, brand.fipeCode)).Modelos,
            `models of ${brand.name} (brand ${brand.fipeCode}, reference ${ref.Codigo})`,
          );
          const filteredModels = options.modelCodes
            ? models.filter((m) => options.modelCodes?.includes(String(m.Value)))
            : models;

          for (const m of filteredModels) {
            const { model: modelRecord, isNew } = await repo.upsertModel(
              brand.brandId,
              String(m.Value),
              m.Label,
            );
            await repo.upsertReferenceModel(refRecord.id, modelRecord.id);

            if (isNew && options.classify) {
              classificationAttempts++;
              const segment = await classifySingleModel(brand.name, m.Label, modelRecord.id);
              if (segment) {
                await repo.updateModelSegment(modelRecord.id, segment, "ai");
                classified++;
                log(`      Classified ${m.Label} as ${segment}`);
              }
            }
          }

          if (!options.modelCodes) {
            await repo.markReferenceBrandModelsCrawled(brand.id);
          }
        } catch (error) {
          writeError(`Error crawling models for ${brand.name} (reference ${ref.Codigo}):`, error);
          if (error instanceof FipeUnavailableError) throw error;
        }
      }
    } else {
      log("  Phase 2: Models already crawled");
    }

    const uncrawledModels = await repo.getUncrawledReferenceModels(refRecord.id);
    if (uncrawledModels.length > 0) {
      log(`  Phase 3: Crawling years for ${uncrawledModels.length} models...`);

      const bar = new cliProgress.SingleBar({
        format: "    [{bar}] {value}/{total} | {model}",
        barCompleteChar: "█",
        barIncompleteChar: "░",
        hideCursor: true,
      });
      bar.start(uncrawledModels.length, 0, { model: "" });

      for (const model of uncrawledModels) {
        bar.update({ model: model.name.slice(0, 30) });

        try {
          const yearsResponse = await readListing(
            () => fipeClient.getYears(ref.Codigo, model.brandFipeCode, model.fipeCode),
            `years of ${model.brandName} ${model.name} (model ${model.fipeCode}, reference ${ref.Codigo})`,
          );
          for (const y of yearsResponse) {
            const { year: modelYear, fuelCode } = parseYearValue(y.Value);
            const yearRecord = await repo.upsertModelYear(
              model.modelId,
              modelYear,
              fuelCode,
              y.Label,
            );
            await repo.upsertReferenceModelYear(refRecord.id, yearRecord.id);
          }

          await repo.markReferenceModelYearsCrawled(model.id);
        } catch (error) {
          writeError(
            `Error crawling years for ${model.brandName} ${model.name} (model ${model.fipeCode}, reference ${ref.Codigo}):`,
            error,
          );
          if (error instanceof FipeUnavailableError) {
            bar.stop();
            throw error;
          }
        }

        bar.increment();
      }

      bar.stop();
    } else {
      log("  Phase 3: Model-years already crawled");
    }

    const uncrawledModelYears = await repo.getUncrawledReferenceModelYears(refRecord.id);
    if (uncrawledModelYears.length > 0) {
      log(`  Phase 4: Fetching ${uncrawledModelYears.length} prices...`);

      const bar = new cliProgress.SingleBar({
        format: "    [{bar}] {value}/{total} prices",
        barCompleteChar: "█",
        barIncompleteChar: "░",
        hideCursor: true,
      });
      bar.start(uncrawledModelYears.length, 0);

      let refPrices = 0;
      let missing = 0;
      for (const my of uncrawledModelYears) {
        const vehicle = `${my.brandName} ${my.modelName} ${my.year} (fuel ${my.fuelCode}, reference ${ref.Codigo})`;
        try {
          const price = await fipeClient.getPrice({
            referenceCode: ref.Codigo,
            brandCode: my.brandFipeCode,
            modelCode: my.modelFipeCode,
            year: String(my.year),
            fuelCode: my.fuelCode,
          });

          if (price === null) {
            log(`    No price for ${vehicle}: nadaencontrado`);
            missing++;
          } else {
            await repo.upsertPrice(
              my.modelYearId,
              refRecord.id,
              price.CodigoFipe,
              parsePrice(price.Valor),
            );
            totalPrices++;
            refPrices++;
          }
          await repo.markReferenceModelYearPriceCrawled(my.id);
        } catch (error) {
          writeError(`Error fetching price for ${vehicle}:`, error);
          if (error instanceof FipeUnavailableError) {
            bar.stop();
            throw error;
          }
        }

        bar.increment();
      }

      bar.stop();
      log(`    Fetched ${refPrices} prices, ${missing} unavailable`);
    } else {
      log("  Phase 4: All prices already crawled");
    }

    const backlog = await repo.getCrawlBacklog(refRecord.id);
    if (
      backlog.uncrawledBrands === 0 &&
      backlog.uncrawledModels === 0 &&
      backlog.uncrawledModelYears === 0
    ) {
      await repo.markReferenceCrawled(ref.Codigo);
      log(`  Completed reference ${ref.Codigo}`);
    } else {
      log(
        `  Reference ${ref.Codigo} still has backlog: ` +
          `${backlog.uncrawledBrands} brands, ` +
          `${backlog.uncrawledModels} models, ` +
          `${backlog.uncrawledModelYears} model-years`,
      );
    }
  }

  if (totalPrices > 0) {
    log("\nRefreshing latest prices view...");
    await repo.refreshLatestPrices();
  }

  if (classificationAttempts > 0 && classified === 0) {
    throw new Error("All classifications failed. Retry with bun run classify.");
  }

  const duration = Math.round((Date.now() - startTime) / 1000);
  log(`\nCrawl complete: ${totalPrices} prices in ${duration}s`);
}

export async function status(): Promise<void> {
  const stats = await repo.getStats();
  writeOutput("\nDatabase status:");
  writeOutput(`  References: ${stats.references}`);
  writeOutput(`  Brands: ${stats.brands}`);
  writeOutput(`  Models: ${stats.models}`);
  writeOutput(`  Prices: ${stats.prices}`);
}
