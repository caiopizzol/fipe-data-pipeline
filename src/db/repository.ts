import { and, count, desc, eq, isNotNull, isNull, sql } from "drizzle-orm";
import { db } from "./connection.js";
import {
  type Segment,
  brands,
  modelYears,
  models,
  prices,
  referenceBrands,
  referenceModelYears,
  referenceModels,
  referenceTables,
} from "./schema.js";

export interface CrawlBacklog {
  uncrawledBrands: number;
  uncrawledModels: number;
  uncrawledModelYears: number;
}

function requireInserted<T>(row: T | undefined, table: string): T {
  if (!row) throw new Error(`Insert into ${table} returned no row`);
  return row;
}

export async function upsertReferenceTable(code: number, month: number, year: number) {
  const [existing] = await db.select().from(referenceTables).where(eq(referenceTables.code, code));

  if (existing) return existing;

  const [inserted] = await db.insert(referenceTables).values({ code, month, year }).returning();

  return requireInserted(inserted, "reference_tables");
}

export async function markReferenceCrawled(code: number) {
  await db
    .update(referenceTables)
    .set({ crawledAt: new Date() })
    .where(eq(referenceTables.code, code));
}

export async function markReferencePublished(code: number) {
  await db
    .update(referenceTables)
    .set({
      publishedAt: sql`NOW()`,
      latestPricesRefreshedAt: null,
      backupCompletedAt: null,
    })
    .where(eq(referenceTables.code, code));
}

export async function getReferenceByCode(code: number) {
  const [reference] = await db
    .select()
    .from(referenceTables)
    .where(eq(referenceTables.code, code))
    .limit(1);

  return reference;
}

export async function getLatestPublishedReference() {
  const [reference] = await db
    .select()
    .from(referenceTables)
    .where(isNotNull(referenceTables.publishedAt))
    .orderBy(desc(referenceTables.year), desc(referenceTables.month), desc(referenceTables.code))
    .limit(1);

  return reference;
}

export async function clearCrawlStatus(referenceId: number) {
  await db.delete(referenceModelYears).where(eq(referenceModelYears.referenceTableId, referenceId));
  await db.delete(referenceModels).where(eq(referenceModels.referenceTableId, referenceId));
  await db.delete(referenceBrands).where(eq(referenceBrands.referenceTableId, referenceId));
}

export async function upsertBrand(fipeCode: string, name: string) {
  const [existing] = await db.select().from(brands).where(eq(brands.fipeCode, fipeCode));

  if (existing) return existing;

  const [inserted] = await db.insert(brands).values({ fipeCode, name }).returning();

  return requireInserted(inserted, "brands");
}

export async function upsertModel(brandId: number, fipeCode: string, name: string) {
  const [existing] = await db
    .select()
    .from(models)
    .where(and(eq(models.brandId, brandId), eq(models.fipeCode, fipeCode)));

  if (existing) return { model: existing, isNew: false };

  const [inserted] = await db.insert(models).values({ brandId, fipeCode, name }).returning();

  return { model: requireInserted(inserted, "models"), isNew: true };
}

export async function upsertModelYear(
  modelId: number,
  year: number,
  fuelCode: number,
  fuelName: string,
) {
  const [existing] = await db
    .select()
    .from(modelYears)
    .where(
      and(
        eq(modelYears.modelId, modelId),
        eq(modelYears.year, year),
        eq(modelYears.fuelCode, fuelCode),
      ),
    );

  if (existing) return existing;

  const [inserted] = await db
    .insert(modelYears)
    .values({ modelId, year, fuelCode, fuelName })
    .returning();

  return requireInserted(inserted, "model_years");
}

export async function upsertPrice(
  modelYearId: number,
  referenceTableId: number,
  fipeCode: string,
  priceBrl: string,
) {
  const [existing] = await db
    .select()
    .from(prices)
    .where(and(eq(prices.modelYearId, modelYearId), eq(prices.referenceTableId, referenceTableId)));

  if (existing) {
    if (existing.priceBrl !== priceBrl) {
      await db
        .update(prices)
        .set({ priceBrl, crawledAt: new Date() })
        .where(eq(prices.id, existing.id));
    }
    return existing;
  }

  const [inserted] = await db
    .insert(prices)
    .values({ modelYearId, referenceTableId, fipeCode, priceBrl })
    .returning();

  return requireInserted(inserted, "prices");
}

export async function getStats() {
  const [brandsCount] = await db.select({ count: count() }).from(brands);
  const [modelsCount] = await db.select({ count: count() }).from(models);
  const [pricesCount] = await db.select({ count: count() }).from(prices);
  const [refsCount] = await db.select({ count: count() }).from(referenceTables);

  return {
    brands: brandsCount?.count ?? 0,
    models: modelsCount?.count ?? 0,
    prices: pricesCount?.count ?? 0,
    references: refsCount?.count ?? 0,
  };
}

export async function getCrawlBacklog(referenceTableId: number): Promise<CrawlBacklog> {
  const [brandsBacklog, modelsBacklog, modelYearsBacklog] = await Promise.all([
    db
      .select({ count: count() })
      .from(referenceBrands)
      .where(
        and(
          eq(referenceBrands.referenceTableId, referenceTableId),
          isNull(referenceBrands.modelsCrawledAt),
        ),
      ),
    db
      .select({ count: count() })
      .from(referenceModels)
      .where(
        and(
          eq(referenceModels.referenceTableId, referenceTableId),
          isNull(referenceModels.yearsCrawledAt),
        ),
      ),
    db
      .select({ count: count() })
      .from(referenceModelYears)
      .where(
        and(
          eq(referenceModelYears.referenceTableId, referenceTableId),
          isNull(referenceModelYears.priceCrawledAt),
        ),
      ),
  ]);

  return {
    uncrawledBrands: brandsBacklog[0]?.count ?? 0,
    uncrawledModels: modelsBacklog[0]?.count ?? 0,
    uncrawledModelYears: modelYearsBacklog[0]?.count ?? 0,
  };
}

export async function reopenEmptyListings(referenceId: number) {
  await db.execute(sql`
    UPDATE reference_brands b SET models_crawled_at = NULL
    WHERE b.reference_table_id = ${referenceId} AND b.models_crawled_at IS NOT NULL
      AND NOT EXISTS (
        SELECT 1 FROM reference_models rm JOIN models m ON m.id = rm.model_id
        WHERE rm.reference_table_id = b.reference_table_id AND m.brand_id = b.brand_id
      )
  `);
  await db.execute(sql`
    UPDATE reference_models m SET years_crawled_at = NULL
    WHERE m.reference_table_id = ${referenceId} AND m.years_crawled_at IS NOT NULL
      AND NOT EXISTS (
        SELECT 1 FROM reference_model_years ry JOIN model_years y ON y.id = ry.model_year_id
        WHERE ry.reference_table_id = m.reference_table_id AND y.model_id = m.model_id
      )
  `);
}

function missingPriceCondition(referenceId: number) {
  return and(
    eq(referenceModelYears.referenceTableId, referenceId),
    isNotNull(referenceModelYears.priceCrawledAt),
    sql`NOT EXISTS (
      SELECT 1 FROM prices p
      WHERE p.reference_table_id = ${referenceModelYears.referenceTableId}
        AND p.model_year_id = ${referenceModelYears.modelYearId}
    )`,
  );
}

export async function getMissingPriceCount(referenceId: number) {
  const [result] = await db
    .select({ count: count() })
    .from(referenceModelYears)
    .where(missingPriceCondition(referenceId));
  return result?.count ?? 0;
}

export async function reopenMissingPrices(referenceId: number) {
  await db
    .update(referenceModelYears)
    .set({ priceCrawledAt: null })
    .where(missingPriceCondition(referenceId));
}

export async function getReferencePriceCount(referenceTableId: number): Promise<number> {
  const [result] = await db
    .select({ count: count() })
    .from(prices)
    .where(eq(prices.referenceTableId, referenceTableId));

  return result?.count ?? 0;
}

export async function getPublishedReferencesPendingLatestPricesRefreshCount(): Promise<number> {
  const [result] = await db
    .select({ count: count() })
    .from(referenceTables)
    .where(
      and(isNotNull(referenceTables.publishedAt), isNull(referenceTables.latestPricesRefreshedAt)),
    );

  return result?.count ?? 0;
}

export async function markPublishedReferencesLatestPricesRefreshed() {
  await db
    .update(referenceTables)
    .set({ latestPricesRefreshedAt: sql`NOW()` })
    .where(
      and(isNotNull(referenceTables.publishedAt), isNull(referenceTables.latestPricesRefreshedAt)),
    );
}

export async function getPublishedReferencesPendingBackupCount(): Promise<number> {
  const [result] = await db
    .select({ count: count() })
    .from(referenceTables)
    .where(and(isNotNull(referenceTables.publishedAt), isNull(referenceTables.backupCompletedAt)));

  return result?.count ?? 0;
}

export async function markPublishedReferencesBackedUp() {
  await db
    .update(referenceTables)
    .set({ backupCompletedAt: sql`NOW()` })
    .where(and(isNotNull(referenceTables.publishedAt), isNull(referenceTables.backupCompletedAt)));
}

export async function getModelsWithoutSegment() {
  return db
    .select({
      id: models.id,
      brandName: brands.name,
      modelName: models.name,
    })
    .from(models)
    .innerJoin(brands, eq(models.brandId, brands.id))
    .where(isNull(models.segment));
}

export async function updateModelSegment(
  modelId: number,
  segment: Segment,
  source: "ai" | "manual",
) {
  await db.update(models).set({ segment, segmentSource: source }).where(eq(models.id, modelId));
}

export async function getModelById(modelId: number) {
  const [model] = await db
    .select({
      id: models.id,
      segment: models.segment,
      brandName: brands.name,
      modelName: models.name,
    })
    .from(models)
    .innerJoin(brands, eq(models.brandId, brands.id))
    .where(eq(models.id, modelId));

  return model;
}

export async function upsertReferenceBrand(referenceTableId: number, brandId: number) {
  const [existing] = await db
    .select()
    .from(referenceBrands)
    .where(
      and(
        eq(referenceBrands.referenceTableId, referenceTableId),
        eq(referenceBrands.brandId, brandId),
      ),
    );

  if (existing) return existing;

  const [inserted] = await db
    .insert(referenceBrands)
    .values({ referenceTableId, brandId })
    .returning();

  return requireInserted(inserted, "reference_brands");
}

export async function getUncrawledReferenceBrands(referenceTableId: number) {
  return db
    .select({
      id: referenceBrands.id,
      brandId: referenceBrands.brandId,
      fipeCode: brands.fipeCode,
      name: brands.name,
    })
    .from(referenceBrands)
    .innerJoin(brands, eq(referenceBrands.brandId, brands.id))
    .where(
      and(
        eq(referenceBrands.referenceTableId, referenceTableId),
        isNull(referenceBrands.modelsCrawledAt),
      ),
    );
}

export async function markReferenceBrandModelsCrawled(referenceBrandId: number) {
  await db
    .update(referenceBrands)
    .set({ modelsCrawledAt: new Date() })
    .where(eq(referenceBrands.id, referenceBrandId));
}

export async function upsertReferenceModel(referenceTableId: number, modelId: number) {
  const [existing] = await db
    .select()
    .from(referenceModels)
    .where(
      and(
        eq(referenceModels.referenceTableId, referenceTableId),
        eq(referenceModels.modelId, modelId),
      ),
    );

  if (existing) return existing;

  const [inserted] = await db
    .insert(referenceModels)
    .values({ referenceTableId, modelId })
    .returning();

  return requireInserted(inserted, "reference_models");
}

export async function getUncrawledReferenceModels(referenceTableId: number) {
  return db
    .select({
      id: referenceModels.id,
      modelId: referenceModels.modelId,
      brandId: models.brandId,
      fipeCode: models.fipeCode,
      name: models.name,
      brandFipeCode: brands.fipeCode,
      brandName: brands.name,
    })
    .from(referenceModels)
    .innerJoin(models, eq(referenceModels.modelId, models.id))
    .innerJoin(brands, eq(models.brandId, brands.id))
    .where(
      and(
        eq(referenceModels.referenceTableId, referenceTableId),
        isNull(referenceModels.yearsCrawledAt),
      ),
    );
}

export async function markReferenceModelYearsCrawled(referenceModelId: number) {
  await db
    .update(referenceModels)
    .set({ yearsCrawledAt: new Date() })
    .where(eq(referenceModels.id, referenceModelId));
}

export async function upsertReferenceModelYear(referenceTableId: number, modelYearId: number) {
  const [existing] = await db
    .select()
    .from(referenceModelYears)
    .where(
      and(
        eq(referenceModelYears.referenceTableId, referenceTableId),
        eq(referenceModelYears.modelYearId, modelYearId),
      ),
    );

  if (existing) return existing;

  const [inserted] = await db
    .insert(referenceModelYears)
    .values({ referenceTableId, modelYearId })
    .returning();

  return requireInserted(inserted, "reference_model_years");
}

export async function getUncrawledReferenceModelYears(referenceTableId: number) {
  return db
    .select({
      id: referenceModelYears.id,
      modelYearId: referenceModelYears.modelYearId,
      year: modelYears.year,
      fuelCode: modelYears.fuelCode,
      modelId: modelYears.modelId,
      modelFipeCode: models.fipeCode,
      modelName: models.name,
      brandName: brands.name,
      brandFipeCode: brands.fipeCode,
    })
    .from(referenceModelYears)
    .innerJoin(modelYears, eq(referenceModelYears.modelYearId, modelYears.id))
    .innerJoin(models, eq(modelYears.modelId, models.id))
    .innerJoin(brands, eq(models.brandId, brands.id))
    .where(
      and(
        eq(referenceModelYears.referenceTableId, referenceTableId),
        isNull(referenceModelYears.priceCrawledAt),
      ),
    );
}

export async function markReferenceModelYearPriceCrawled(referenceModelYearId: number) {
  await db
    .update(referenceModelYears)
    .set({ priceCrawledAt: new Date() })
    .where(eq(referenceModelYears.id, referenceModelYearId));
}

export async function refreshLatestPrices() {
  await db.execute(sql`REFRESH MATERIALIZED VIEW CONCURRENTLY latest_prices`);
}
