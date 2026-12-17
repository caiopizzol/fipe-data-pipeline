import { expect, test, vi } from "vite-plus/test";
import { classifySingleModel } from "./segment-classifier.js";

vi.mock("../config.js", () => ({ env: { ANTHROPIC_API_KEY: "test" } }));
vi.mock("@anthropic-ai/sdk", () => ({
  default: class {
    messages = { create: async () => ({ content: [] }) };
  },
}));

test("an empty response logs the literal model name and the error and returns null", async () => {
  const stderr = vi.spyOn(process.stderr, "write").mockReturnValue(true);
  try {
    expect(await classifySingleModel("Brand", "Model %d %s")).toBeNull();
    expect(stderr).toHaveBeenCalledWith(
      expect.stringContaining(
        "Error classifying Brand Model %d %s: Error: Unexpected response type",
      ),
    );
  } finally {
    stderr.mockRestore();
  }
});
