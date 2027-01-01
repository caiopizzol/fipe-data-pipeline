#!/usr/bin/env node
import { Command, Option } from "commander";
import { z } from "zod";
import { crawlOptions } from "./crawl-options.js";
import { runBackup, runRestoreDrill } from "./backup.js";
import { classifyModels } from "./classifier/segment-classifier.js";
import { crawl, status } from "./crawler/processor.js";
import { runRefresh } from "./crawler/refresh.js";
import { closeConnection } from "./db/connection.js";
import { getModelsWithoutSegment, updateModelSegment } from "./db/repository.js";
import { writeOutput, writeError } from "./output.js";

const program = new Command();

function markCommandFailed(): void {
  process.exitCode = 1;
}

program
  .command("crawl")
  .description("Crawl FIPE data and store in database")
  .option("-r, --reference <code>", "Specific reference table code")
  .option("-y, --year <year>", "Year(s) to crawl (e.g., 2023, 2020-2023, or 2020,2022,2023)")
  .option("-M, --month <month>", "Month(s) to crawl (e.g., 6, 1-6, or 1,3,6)")
  .option("-b, --brand <codes>", "Brand code(s), comma-separated")
  .option(
    "-m, --model <codes>",
    "Model codes, comma-separated. Without --brand, all brands are eligible.",
  )
  .option("-c, --classify", "Classify new models by segment using AI")
  .option(
    "-f, --force",
    "Clear all checkpoints for each selected reference before filtering brands and models",
  )
  .action(async (options: unknown) => {
    try {
      await crawl(crawlOptions.parse(options));
    } catch (err) {
      writeError("Crawl failed:", err);
      markCommandFailed();
    }
  });

program
  .command("status")
  .description("Show database statistics")
  .action(async () => {
    try {
      await status();
    } catch (err) {
      writeError("Status failed:", err);
      markCommandFailed();
    }
  });

program
  .command("classify")
  .description("Classify models by segment using AI")
  .option("-n, --dry-run", "Show what would be classified without making changes")
  .action(async (options: unknown) => {
    try {
      const { dryRun } = z.object({ dryRun: z.boolean().optional() }).parse(options);
      const modelsToClassify = await getModelsWithoutSegment();

      if (modelsToClassify.length === 0) {
        writeOutput("All models are already classified.");
        return;
      }

      writeOutput(`Found ${modelsToClassify.length} models without segment.`);

      if (dryRun) {
        writeOutput("\nDry run - would classify:");
        for (const model of modelsToClassify.slice(0, 20)) {
          writeOutput(`  - ${model.brandName} ${model.modelName}`);
        }
        if (modelsToClassify.length > 20) {
          writeOutput(`  ... and ${modelsToClassify.length - 20} more`);
        }
        return;
      }

      writeOutput("\nClassifying models...");
      const results = await classifyModels(modelsToClassify);

      let classified = 0;
      let failed = 0;

      for (const result of results) {
        if (result.segment) {
          await updateModelSegment(result.id, result.segment, "ai");
          classified++;
        } else {
          failed++;
        }
      }

      writeOutput(`\nDone! Classified: ${classified}, Failed: ${failed}`);
    } catch (err) {
      writeError("Classification failed:", err);
      markCommandFailed();
    }
  });

program
  .command("refresh")
  .description("Crawl and publish new complete FIPE reference tables")
  .addOption(
    new Option(
      "--from <YYYY-MM>",
      "First publication only: start at this month instead of the latest",
    ).conflicts("fullHistory"),
  )
  .option("--full-history", "First publication only: start at the oldest month")
  .option("--backup", "Back up newly published references and retry pending backups")
  .action(async (options: unknown) => {
    const { backup, from, fullHistory } = z
      .object({
        backup: z.boolean().optional(),
        fullHistory: z.boolean().optional(),
        from: z
          .string()
          .regex(/^[1-9]\d{3}-(0[1-9]|1[0-2])$/, "Expected --from YYYY-MM")
          .optional(),
      })
      .parse(options);
    const start = from
      ? { year: Number(from.slice(0, 4)), month: Number(from.slice(5)) }
      : undefined;
    const exitCode = await runRefresh({ backup, start: fullHistory ? "all" : start });
    if (exitCode !== 0) {
      process.exitCode = exitCode;
    }
  });

program
  .command("backup")
  .description("pg_dump the database and upload to R2 with retention")
  .action(async () => {
    try {
      await runBackup();
    } catch (err) {
      writeError("Backup failed:", err);
      markCommandFailed();
    }
  });

program
  .command("restore-drill")
  .description("Download the latest R2 backup and verify it restores into a scratch database")
  .action(async () => {
    try {
      await runRestoreDrill();
    } catch (err) {
      writeError("Restore drill failed:", err);
      markCommandFailed();
    }
  });

async function main() {
  try {
    await program.parseAsync();
  } finally {
    await closeConnection();
  }
}

main().catch((err) => {
  writeError("Command failed:", err);
  markCommandFailed();
});
