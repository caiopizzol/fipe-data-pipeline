import { expect, test } from "vite-plus/test";
import { parseYearValue } from "./schemas.js";

test("reads model year and fuel code including the new vehicle code", () => {
  expect(parseYearValue("2020-1")).toEqual({ year: 2020, fuelCode: 1 });
  expect(parseYearValue("32000-3")).toEqual({ year: 32000, fuelCode: 3 });
});

test.each(["2020", "2020-", "2020-diesel", "2020-1-2"])(
  "rejects invalid year and fuel code %s",
  (value) => {
    expect(() => parseYearValue(value)).toThrow("Invalid FIPE model year and fuel code");
  },
);
