import { describe, expect, test } from "vite-plus/test";
import { parseReferenceMonth } from "./reference.js";

describe("parseReferenceMonth", () => {
  test("parses FIPE reference month labels", () => {
    expect(parseReferenceMonth("dezembro/2025 ")).toEqual({ month: 12, year: 2025 });
    expect(parseReferenceMonth("Março/2024")).toEqual({ month: 3, year: 2024 });
  });
});

test.each(["março", "março/20xx", "unknown/2024", "janeiro/2025/01"])(
  "rejects invalid FIPE month %s",
  (value) => {
    expect(() => parseReferenceMonth(value)).toThrow("Invalid FIPE reference month");
  },
);
