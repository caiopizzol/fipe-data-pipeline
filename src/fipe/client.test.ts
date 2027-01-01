import { afterEach, expect, test, vi } from "vite-plus/test";
import { FipeClient } from "./client.js";

vi.mock("../config.js", () => ({
  env: { RATE_LIMIT_MS: 0, MAX_RETRIES: 1, MAX_THROTTLE_MS: 5000 },
}));
vi.mock("../output.js", () => ({ writeOutput: vi.fn() }));

const params = { referenceCode: 2, brandCode: "59", modelCode: "5940", year: "2020", fuelCode: 1 };

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

test("only an explicit missing price resolves as null", async () => {
  const missing = { codigo: "0", erro: "nadaencontrado" };
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(Response.json(missing))
    .mockResolvedValueOnce(Response.json(missing))
    .mockResolvedValueOnce(Response.json({ codigo: "0", erro: "outro" }))
    .mockResolvedValueOnce(Response.json(null));
  vi.stubGlobal("fetch", fetch);
  const client = new FipeClient();
  await expect(client.getPrice(params)).resolves.toBeNull();
  await expect(client.getYears(2, "59", "5940")).rejects.toThrow("nadaencontrado");
  await expect(client.getPrice(params)).rejects.toThrow("outro");
  await expect(client.getPrice(params)).rejects.toThrow();
});

test.each([
  ["3", 3000],
  ["Thu, 01 Jan 2026 00:00:04 GMT", 4000],
  ["bad date", 5000],
  ["3x", 5000],
])("respects Retry-After %s or falls back to backoff", async (value, wait) => {
  vi.useFakeTimers({ now: Date.UTC(2026, 0, 1) });
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(new Response(null, { status: 429, headers: { "Retry-After": value } }))
    .mockResolvedValueOnce(Response.json([]));
  vi.stubGlobal("fetch", fetch);
  const result = new FipeClient().getReferenceTables();
  await vi.advanceTimersByTimeAsync(wait - 1);
  expect(fetch).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(1);
  await expect(result).resolves.toEqual([]);
});

test.each([403, 429, 0])("signals a crawl stop after exhausting retries for %i", async (status) => {
  vi.useFakeTimers();
  const fetch = status
    ? vi.fn().mockResolvedValue(new Response(null, { status }))
    : vi.fn().mockRejectedValue(new Error("offline"));
  vi.stubGlobal("fetch", fetch);
  const rejection = expect(new FipeClient().getPrice(params)).rejects.toThrow("FIPE unavailable");
  await vi.runAllTimersAsync();
  await rejection;
  expect(fetch).toHaveBeenCalledTimes(2);
});
