import { readFileSync } from "node:fs";
import { afterAll, beforeAll, beforeEach, expect, test, vi } from "vite-plus/test";
import { crawlOptions } from "../crawl-options.js";
import { TestPostgres } from "../test/postgres.js";
import { crawl } from "./processor.js";
import { runRefresh } from "./refresh.js";

vi.mock("../fipe/client.js", () => ({
  fipeClient: {
    getReferenceTables: async () => [
      { Codigo: 1, Mes: "janeiro/2026" },
      { Codigo: 2, Mes: "fevereiro/2026" },
    ],
    getBrands: async () => [{ Value: "59", Label: "Brand" }],
    getModels: async () => ({ Modelos: [{ Value: 5940, Label: "Model" }] }),
    getYears: async () => [{ Value: "2020-1", Label: "Gasolina" }],
    getPrice: async () => ({ CodigoFipe: "123456-7", Valor: "R$ 100,00" }),
  },
}));

vi.mock("./processor.js", () => ({ crawl: vi.fn(async () => {}) }));

const postgres = new TestPostgres();
let connection: typeof import("../db/connection.js") | undefined;

beforeAll(async () => {
  await postgres.start(true);
  postgres.sql("postgres", readFileSync(new URL("../../initial.sql", import.meta.url), "utf8"));

  vi.stubEnv("DATABASE_URL", postgres.url("postgres"));
  for (const name of [
    "HC_REFRESH_URL",
    "FIPE_PROXY",
    "R2_ENDPOINT",
    "RATE_LIMIT_MS",
    "MAX_THROTTLE_MS",
    "MAX_RETRIES",
  ]) {
    vi.stubEnv(name, undefined);
  }
  vi.resetModules();
  connection = await import("../db/connection.js");
}, 180_000);

afterAll(async () => {
  try {
    await connection?.closeConnection();
  } finally {
    vi.unstubAllEnvs();
    vi.clearAllMocks();
    vi.doUnmock("../fipe/client.js");
    vi.doUnmock("./processor.js");
    vi.resetModules();
    postgres.stop();
  }
}, 140_000);

beforeEach(() => {
  vi.clearAllMocks();
  postgres.sql(
    "postgres",
    `TRUNCATE reference_tables, brands RESTART IDENTITY CASCADE;
     INSERT INTO reference_tables
       (code, month, year, published_at, latest_prices_refreshed_at, backup_completed_at)
       VALUES (1, 1, 2026, '2026-01-01', '2026-01-01', '2026-01-01'),
              (2, 2, 2026, NULL, NULL, NULL);
     INSERT INTO brands (fipe_code, name) VALUES ('test', 'Test Brand');
     INSERT INTO models (brand_id, fipe_code, name) VALUES (1, 'test', 'Test Model');
     INSERT INTO model_years (model_id, year, fuel_code)
       SELECT 1, year, 1 FROM generate_series(2016, 2025) AS year;
     INSERT INTO prices (model_year_id, reference_table_id, fipe_code, price_brl)
       SELECT id, 1, 'test', 100 FROM model_years;
     REFRESH MATERIALIZED VIEW latest_prices;`,
  );
});

test("a malformed FIPE year is reported and the model is retried on the next crawl", async () => {
  const processor = await vi.importActual<typeof import("./processor.js")>("./processor.js");
  const { fipeClient } = await import("../fipe/client.js");
  const { getCrawlBacklog } = await import("../db/repository.js");
  const options = { referenceCode: 2, onProgress: vi.fn() };
  const stderr = vi.spyOn(process.stderr, "write").mockReturnValue(true);
  const years = vi.spyOn(fipeClient, "getYears");
  try {
    years.mockResolvedValueOnce([{ Value: "2020-diesel", Label: "Diesel" }]);
    await processor.crawl(options);
    expect(stderr).toHaveBeenCalledWith(expect.stringMatching(/5940.*reference 2.*2020-diesel/));
    expect((await getCrawlBacklog(2)).uncrawledModels).toBe(1);

    await processor.crawl(options);
    expect(years).toHaveBeenCalledTimes(2);
    expect(await getCrawlBacklog(2)).toEqual({
      uncrawledBrands: 0,
      uncrawledModels: 0,
      uncrawledModelYears: 0,
    });
  } finally {
    years.mockRestore();
    stderr.mockRestore();
  }
});

test("a model-only filter searches across brands and leaves their checkpoints open", async () => {
  const processor = await vi.importActual<typeof import("./processor.js")>("./processor.js");
  const { fipeClient } = await import("../fipe/client.js");
  const { getCrawlBacklog } = await import("../db/repository.js");
  const brands = vi.spyOn(fipeClient, "getBrands");
  const models = vi.spyOn(fipeClient, "getModels");
  try {
    brands.mockResolvedValueOnce([
      { Value: "59", Label: "First" },
      { Value: "60", Label: "Second" },
    ]);
    models.mockResolvedValue({
      Modelos: [
        { Value: 5940, Label: "Match" },
        { Value: 5941, Label: "Other" },
      ],
    });
    await processor.crawl({
      ...crawlOptions.parse({ reference: "2", model: "5940" }),
      onProgress: vi.fn(),
    });
    expect(models).toHaveBeenCalledWith(2, "59");
    expect(models).toHaveBeenCalledWith(2, "60");
    expect(
      postgres.sql("postgres", "SELECT name FROM models WHERE brand_id <> 1 ORDER BY id"),
    ).toBe("Match\nMatch");
    expect((await getCrawlBacklog(2)).uncrawledBrands).toBe(2);
  } finally {
    models.mockRestore();
    brands.mockRestore();
  }
});

test.each([
  { priceCount: 8, exitCode: 1, published: false },
  { priceCount: 9, exitCode: 0, published: true },
])(
  "runRefresh with $priceCount of 10 previous prices: published=$published",
  async ({ priceCount, exitCode, published }) => {
    postgres.sql(
      "postgres",
      `INSERT INTO prices (model_year_id, reference_table_id, fipe_code, price_brl)
         SELECT id, 2, 'test', 200 FROM model_years WHERE id <= ${priceCount};`,
    );
    if (!connection) throw new Error("Test database was not initialized");
    const sql = connection.postgresClient;
    const before = await sql`SELECT code, published_at FROM reference_tables ORDER BY code`;
    const error = vi.fn();

    expect(await runRefresh({ log: vi.fn(), error })).toBe(exitCode);

    const after = await sql`SELECT code, published_at FROM reference_tables ORDER BY code`;
    expect(after).toHaveLength(2);
    expect(after[0]).toEqual(before[0]);
    const timestamp: unknown = expect.any(String);
    const progressHandler: unknown = expect.any(Function);
    expect(after[1]).toEqual({ code: 2, published_at: published ? timestamp : null });
    expect(crawl).toHaveBeenCalledExactlyOnceWith({
      referenceCode: 2,
      onProgress: progressHandler,
    });
    if (published) {
      expect(error).not.toHaveBeenCalled();
    } else {
      expect(error).toHaveBeenCalledWith("[refresh] price count: current=8 previous=10 minimum=9");
    }
  },
  30_000,
);

test.each([
  { name: "the latest month by default", start: undefined, codes: [2] },
  { name: "the requested month", start: { year: 2026, month: 1 }, codes: [1, 2] },
])(
  "a new database publishes from $name",
  async ({ start, codes }) => {
    postgres.sql("postgres", "UPDATE reference_tables SET published_at = NULL;");
    postgres.sql(
      "postgres",
      `INSERT INTO prices (model_year_id, reference_table_id, fipe_code, price_brl)
       SELECT id, 2, 'test', 200 FROM model_years;`,
    );

    expect(await runRefresh({ start, log: vi.fn(), error: vi.fn() })).toBe(0);

    expect(vi.mocked(crawl).mock.calls.map(([options]) => options?.referenceCode)).toEqual(codes);
    expect(
      postgres.sql(
        "postgres",
        "SELECT code FROM reference_tables WHERE published_at IS NOT NULL ORDER BY code",
      ),
    ).toBe(codes.join("\n"));
  },
  30_000,
);

test("crawl --classify reports total classification failure after saving prices", async () => {
  const processor = await vi.importActual<typeof import("./processor.js")>("./processor.js");
  const classifier = await import("../classifier/segment-classifier.js");
  const classify = vi.spyOn(classifier, "classifySingleModel").mockResolvedValue(null);
  try {
    await expect(
      processor.crawl({ referenceCode: 2, classify: true, onProgress: vi.fn() }),
    ).rejects.toThrow("All classifications failed");
    expect(classify).toHaveBeenCalledWith("Brand", "Model", 2);
    expect(
      postgres.sql("postgres", "SELECT count(*) FROM prices WHERE reference_table_id = 2"),
    ).toBe("1");
  } finally {
    classify.mockRestore();
  }
});
