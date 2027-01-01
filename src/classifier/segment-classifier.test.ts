import { expect, test, vi } from "vite-plus/test";
import { classifyModels, classifySingleModel } from "./segment-classifier.js";

const create = vi.hoisted(() => vi.fn(async (): Promise<unknown> => ({ content: [] })));

vi.mock("../config.js", () => ({ env: { ANTHROPIC_API_KEY: "test" } }));
vi.mock("@anthropic-ai/sdk", () => ({
  default: class {
    messages = { create };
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

const cars = [
  { id: 24, brandName: "Jeep", modelName: "Compass" },
  { id: 90, brandName: "Fiat", modelName: "Uno" },
];
const compass = { id: 24, segment: "SUV" };
const uno = { id: 90, segment: "Hatch" };

function reply(text: string) {
  create.mockResolvedValueOnce({
    stop_reason: "end_turn",
    content: [{ type: "thinking" }, { type: "text", text }],
  });
}

test("maps a reordered batch by database ID and accepts a leading thinking block", async () => {
  reply(JSON.stringify({ labels: [uno, compass] }));
  expect(await classifyModels(cars)).toEqual([compass, uno]);
  expect(create.mock.lastCall).toMatchObject([
    {
      model: "claude-sonnet-5-6",
      output_config: { format: { type: "json_schema" } },
      messages: [{ content: JSON.stringify(cars) }],
    },
  ]);
});

test("classifies a single model by ID", async () => {
  reply(JSON.stringify({ labels: [uno] }));
  expect(await classifySingleModel("Fiat", "Uno", uno.id)).toBe("Hatch");
});

test.each([
  ["introductory line", "Here are the results:\n1. SUV\n2. Hatch"],
  ["missing ID", JSON.stringify({ labels: [compass] })],
  ["unknown ID", JSON.stringify({ labels: [compass, { ...uno, id: 91 }] })],
  ["duplicate ID", JSON.stringify({ labels: [compass, compass] })],
  ["extra ID", JSON.stringify({ labels: [compass, uno, { ...uno, id: 91 }] })],
  ["invalid segment", JSON.stringify({ labels: [compass, { ...uno, segment: "Truck" }] })],
])("rejects the whole batch on %s", async (_, text) => {
  const stderr = vi.spyOn(process.stderr, "write").mockReturnValue(true);
  try {
    create.mockResolvedValueOnce({ stop_reason: "end_turn", content: [{ type: "text", text }] });
    expect(await classifyModels(cars)).toEqual(cars.map(({ id }) => ({ id, segment: null })));
    expect(stderr).toHaveBeenCalled();
  } finally {
    stderr.mockRestore();
  }
});

test.each(["max_tokens", "refusal", "schema_enforcement_failed"])(
  "discards a parseable reply that stopped with %s",
  async (stopReason) => {
    const stderr = vi.spyOn(process.stderr, "write").mockReturnValue(true);
    try {
      create.mockResolvedValueOnce({
        stop_reason: stopReason,
        content: [{ type: "text", text: JSON.stringify({ labels: [compass, uno] }) }],
      });
      expect(await classifyModels(cars)).toEqual(cars.map(({ id }) => ({ id, segment: null })));
      expect(stderr).toHaveBeenCalledWith(expect.stringContaining(stopReason));
    } finally {
      stderr.mockRestore();
    }
  },
);
