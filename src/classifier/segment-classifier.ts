import Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import { env } from "../config.js";
import { SEGMENTS, type Segment } from "../db/schema.js";
import { writeError } from "../output.js";

const SYSTEM_PROMPT = `You are a Brazilian vehicle classification expert. Your task is to classify car models into segments based on their brand and model name.

Available segments (use EXACTLY these values):
${SEGMENTS.map((s) => `- ${s}`).join("\n")}

Rules:
- Return exactly one label per input vehicle with its original numeric id
- If uncertain, make your best guess based on the model name
- "Perua" is the Brazilian term for station wagon
- "Caminhão Leve" is for light commercial trucks/vans with cargo bed
- "Van/Utilitário" is for passenger vans and utility vehicles`;

type ModelInput = {
  id: number;
  brandName: string;
  modelName: string;
};

type ClassificationResult = {
  id: number;
  segment: Segment | null;
};

const labelsSchema = z.strictObject({
  labels: z.array(z.strictObject({ id: z.number(), segment: z.enum(SEGMENTS) })),
});

const output = {
  output_config: {
    effort: "low",
    format: {
      type: "json_schema",
      schema: z.toJSONSchema(labelsSchema, { target: "openapi-3.0" }),
    },
  },
};

async function classifyBatch(client: Anthropic, batch: ModelInput[]) {
  const response = await client.messages.create({
    model: "claude-sonnet-5-6",
    max_tokens: 2048,
    system: SYSTEM_PROMPT,
    messages: [{ role: "user", content: JSON.stringify(batch) }],
    ...output,
  });
  const blocks = response.content.filter((block) => block.type === "text");
  const content = blocks[0];
  if (!content || blocks.length !== 1 || response.stop_reason !== "end_turn") {
    throw new Error("Unexpected response type");
  }
  const { labels } = labelsSchema.parse(JSON.parse(content.text));
  const byId = new Map(labels.map(({ id, segment }) => [id, segment]));
  if (labels.length !== batch.length || byId.size !== batch.length) {
    throw new Error("Expected one label per model ID");
  }
  return batch.map(({ id }) => {
    const segment = byId.get(id);
    if (!segment) throw new Error(`Missing label for model ID ${id}`);
    return { id, segment };
  });
}

export async function classifyModels(models: ModelInput[]): Promise<ClassificationResult[]> {
  if (!env.ANTHROPIC_API_KEY) {
    writeError("ANTHROPIC_API_KEY not set, skipping classification");
    return models.map((m) => ({ id: m.id, segment: null }));
  }

  const client = new Anthropic({ apiKey: env.ANTHROPIC_API_KEY });
  const results: ClassificationResult[] = [];

  const BATCH_SIZE = 20;

  for (let i = 0; i < models.length; i += BATCH_SIZE) {
    const batch = models.slice(i, i + BATCH_SIZE);

    try {
      results.push(...(await classifyBatch(client, batch)));

      if (i + BATCH_SIZE < models.length) {
        await new Promise((r) => setTimeout(r, 500));
      }
    } catch (error) {
      writeError(`Error classifying batch starting at ${i}:`, error);
      for (const model of batch) {
        results.push({ id: model.id, segment: null });
      }
    }
  }

  return results;
}

export async function classifySingleModel(
  brandName: string,
  modelName: string,
  id = 0,
): Promise<Segment | null> {
  if (!env.ANTHROPIC_API_KEY) {
    writeError("ANTHROPIC_API_KEY not set, skipping classification");
    return null;
  }

  const client = new Anthropic({ apiKey: env.ANTHROPIC_API_KEY });

  try {
    const [result] = await classifyBatch(client, [{ id, brandName, modelName }]);
    return result?.segment ?? null;
  } catch (error) {
    writeError(`Error classifying ${brandName} ${modelName}:`, error);
    return null;
  }
}
