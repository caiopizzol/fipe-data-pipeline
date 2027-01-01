import { expect, test } from "vite-plus/test";
import { refreshOptions } from "./refresh-options.js";

test("converts Commander flags to the first publication month", () => {
  expect(refreshOptions.parse({})).toEqual({});
  expect(refreshOptions.parse({ from: "2026-09", backup: true })).toEqual({
    backup: true,
    start: { year: 2026, month: 9 },
  });
  expect(refreshOptions.parse({ fullHistory: true })).toEqual({ start: "all" });
});

test.each(["", "2026", "2026-1", "2026-00", "2026-13", "01-2026", "2026-01-01"])(
  "rejects invalid start month %j",
  (from) => {
    expect(refreshOptions.safeParse({ from }).success).toBe(false);
  },
);
