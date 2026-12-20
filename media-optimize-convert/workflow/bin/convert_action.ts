#!/usr/bin/env node
/** Instant background 'Convert' runner invoked from the format picker Script Filter. */

import fs from "node:fs";
import path from "node:path";
import { runBatch } from "../lib/application.ts";
import {
  FORMAT_LABEL,
  formatBytes,
  formatDelta,
  parseMaxSizeMb,
  type OperationConfig,
} from "../lib/planner.ts";
import { emitAlfredOutput, failureMessage } from "../lib/alfred_output.ts";
import { detectTools, isMainModule } from "../lib/tools.ts";
import { parseBool, parseFileArgs, parseFormat } from "./convert_args.ts";

export async function main(argv: readonly string[]): Promise<number> {
  const targetRaw = argv[0] || process.env.target_format || "";
  const targetFmt = parseFormat(targetRaw);
  const rawFiles =
    argv.length > 1
      ? argv.slice(1)
      : process.env.selected_files
        ? [process.env.selected_files]
        : [];
  const paths = parseFileArgs(rawFiles);
  // Combining 2+ files into one PDF is a lossless join unless told otherwise.
  const lossless = parseBool(process.env.lossless, targetFmt === "pdf" && paths.length > 1);

  if (paths.length === 0) {
    emitAlfredOutput("Convert", "No media files were passed.");
    return 0;
  }

  const tools = detectTools();
  const isOptimize = targetFmt === "optimize";
  const maxSizeMb = targetFmt === "pdf" ? parseMaxSizeMb(process.env.max_size_mb) : null;
  const config: OperationConfig = {
    mode: isOptimize ? "optimize" : "convert",
    targetFormat: targetFmt,
    quality: null,
    lossless,
    keepExif: true,
    skipIfLarger: isOptimize,
    maxSizeMb,
  };
  const batch = await runBatch(paths, config, tools, false, fs.existsSync);

  if (batch.kind === "pdf") {
    const { result: pdfRes, plans } = batch;
    if (pdfRes.status === "ok" && pdfRes.outputPath) {
      const pageWord = pdfRes.pageCount === 1 ? "page" : "pages";
      const firstOkPlan = pdfRes.pageResults.find((r) => r.status === "ok")?.plan ?? plans[0];
      const isSinglePdfShrink =
        plans.length === 1 && firstOkPlan.source.mediaKind === "pdf" && !firstOkPlan.lossless;
      const title = isSinglePdfShrink
        ? `Created Smaller PDF (${pdfRes.pageCount} ${pageWord})`
        : pdfRes.pageCount === 1
          ? `Converted ${firstOkPlan.source.filename}`
          : `Created PDF (${pdfRes.pageCount} ${pageWord})`;
      const errCount = pdfRes.pageResults.filter((r) => r.status === "error").length;
      const errSuffix = errCount > 0 ? ` · ${errCount} skipped` : "";
      emitAlfredOutput(
        title,
        `Saved ${pdfRes.outputFilename} (${pdfRes.message})${errSuffix}`,
        pdfRes.outputPath,
      );
    } else {
      emitAlfredOutput("Failed: Create PDF", pdfRes.message);
    }
    return 0;
  }

  const results = batch.results;

  const okItems = results.filter((r) => r.kind === "saved" || r.kind === "saved-pages");
  const skippedItems = results.filter((r) => r.kind === "skipped");
  const errorItems = results.filter((r) => r.kind === "failed");

  const totalIn = okItems.reduce((acc, r) => acc + r.plan.source.sizeBytes, 0);
  const totalOut = okItems.reduce((acc, r) => acc + r.outputBytes, 0);
  const fmtLabel = FORMAT_LABEL[targetFmt] ?? targetFmt.toUpperCase();

  if (results.length === 1) {
    const r = results[0];
    const name = r.plan.source.filename;
    if (r.kind === "saved" || r.kind === "saved-pages") {
      const outputPaths = r.kind === "saved" ? [r.outputPath] : r.outputPaths;
      const outputPath = outputPaths[0] ?? "";
      const outName = path.basename(outputPath || r.plan.outputFilename);
      const savedDesc =
        outputPaths.length > 1
          ? `Saved ${outputPaths.length} files (${outName}… · ${r.message})`
          : `Saved ${outName} (${r.message})`;
      emitAlfredOutput(
        isOptimize ? `Optimized ${name}` : `Converted ${name}`,
        savedDesc,
        outputPath,
      );
    } else if (r.kind === "skipped") {
      emitAlfredOutput(`Skipped ${name}`, r.message);
    } else {
      emitAlfredOutput(`Failed: ${name}`, r.message);
    }
    return 0;
  }

  const parts: string[] = [];
  if (okItems.length > 0) {
    const delta = formatDelta(totalIn, totalOut);
    parts.push(`${okItems.length} saved (${formatBytes(totalIn)} → ${formatBytes(totalOut)}, ${delta})`);
  }
  if (skippedItems.length > 0) {
    parts.push(`${skippedItems.length} skipped`);
  }
  if (errorItems.length > 0) {
    const partialMessages = errorItems.filter((r) => r.savedPagePaths).map((r) => r.message);
    const details = partialMessages.length > 0 ? partialMessages : [errorItems[0].message];
    parts.push(`${errorItems.length} failed (${details.join(" · ")})`);
  }

  const baseTitle = isOptimize ? "Optimize" : `Convert to ${fmtLabel}`;
  const title = errorItems.length === 0 ? baseTitle : `${baseTitle} (with errors)`;
  emitAlfredOutput(title, parts.length > 0 ? parts.join(" · ") : "Nothing to do");
  return 0;
}

if (isMainModule(import.meta.url)) {
  try {
    process.exitCode = await main(process.argv.slice(2));
  } catch (error) {
    emitAlfredOutput("Convert failed", failureMessage(error));
  }
}
