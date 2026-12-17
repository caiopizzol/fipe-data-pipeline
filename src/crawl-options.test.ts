import { expect, test } from "vite-plus/test";
import { crawlOptions } from "./crawl-options.js";

test("converts Commander flags to crawl filters", () => {
  expect(
    crawlOptions.parse({
      reference: "328",
      year: "2023, 2020-2021, 2021",
      month: "1 - 2,12",
      brand: "59, 60,59",
      model: "5940",
      classify: true,
      force: true,
    }),
  ).toEqual({
    referenceCode: 328,
    years: [2020, 2021, 2023],
    months: [1, 2, 12],
    brandCodes: ["59", "60"],
    modelCodes: ["5940"],
    classify: true,
    force: true,
  });
});

test.each([
  { year: "2020-" },
  { year: "2022-2020" },
  { year: "1-9999999999" },
  { month: "13" },
  { month: "1,,2" },
  { reference: "abc" },
  { force: "false" },
])("rejects invalid filters %j", (options) => {
  expect(crawlOptions.safeParse(options).success).toBe(false);
});
