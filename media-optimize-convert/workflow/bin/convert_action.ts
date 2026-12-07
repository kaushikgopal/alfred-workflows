#!/usr/bin/env node
/** Instant background 'Convert' runner invoked from the format picker Script Filter. */

import fs from "node:fs";
import path from "node:path";
import { executeBatch } from "../lib/engine.ts";
import { executePdfBatch } from "../lib/pdf.ts";
import {
  FORMAT_LABEL,
  formatBytes,
  formatDelta,
  parseMaxSizeMb,
  planBatch,
  type OperationConfig,
} from "../lib/planner.ts";
import { probeMediaBatch } from "../lib/probe.ts";
import { detectTools, isMainModule } from "../lib/tools.ts";
import { parseBool, parseFileArgs, parseFormat } from "./convert_args.ts";

function emitAlfredOutput(title: string, text: string, arg = ""): void {
  const payload = {
    alfredworkflow: {
      arg,
      variables: {
        notif_title: title,
        notif_text: text,
      },
    },
  };
  process.stdout.write(JSON.stringify(payload));
}

export async function main(argv: readonly string[]): Promise<number> {
  const targetRaw = argv[0] || process.env.target_format || "";
  const targetFmt = parseFormat(targetRaw);
  const lossless = parseBool(process.env.lossless, false);
  const rawFiles =
    argv.length > 1
      ? argv.slice(1)
      : process.env.selected_files
        ? [process.env.selected_files]
        : [];
  const paths = parseFileArgs(rawFiles);

  if (paths.length === 0) {
    emitAlfredOutput("Convert", "No media files were passed.");
    return 0;
  }

  const tools = detectTools();
  const items = await probeMediaBatch(paths, tools);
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
  const plans = planBatch(items, config, tools, fs.existsSync);

  if (targetFmt === "pdf") {
    const pdfRes = await executePdfBatch(plans, config, tools, false);
    if (pdfRes.status === "ok" && pdfRes.outputPath) {
      const pageWord = pdfRes.pageCount === 1 ? "page" : "pages";
      const firstOkPlan = pdfRes.pageResults.find((r) => r.status === "ok")?.plan ?? plans[0];
      const isSinglePdfShrink =
        plans.length === 1 && firstOkPlan.source.mediaKind === "pdf";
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

  const results = await executeBatch(plans, config, tools, false);

  const okItems = results.filter((r) => r.status === "ok");
  const skippedItems = results.filter((r) => r.status === "skipped");
  const errorItems = results.filter((r) => r.status === "error");

  const totalIn = okItems.reduce((acc, r) => acc + r.plan.source.sizeBytes, 0);
  const totalOut = okItems.reduce((acc, r) => acc + (r.outputBytes ?? 0), 0);
  const fmtLabel = FORMAT_LABEL[targetFmt] ?? targetFmt.toUpperCase();

  if (results.length === 1) {
    const r = results[0];
    const name = r.plan.source.filename;
    if (r.status === "ok") {
      const outName = path.basename(r.outputPath ?? r.plan.outputFilename);
      const savedDesc =
        r.outputPaths && r.outputPaths.length > 1
          ? `Saved ${r.outputPaths.length} files (${outName}… · ${r.message})`
          : `Saved ${outName} (${r.message})`;
      emitAlfredOutput(
        isOptimize ? `Optimized ${name}` : `Converted ${name}`,
        savedDesc,
        r.outputPath ?? "",
      );
    } else if (r.status === "skipped") {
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
    parts.push(`${errorItems.length} failed (${errorItems[0].message})`);
  }

  const baseTitle = isOptimize ? "Optimize" : `Convert to ${fmtLabel}`;
  const title = errorItems.length === 0 ? baseTitle : `${baseTitle} (with errors)`;
  emitAlfredOutput(title, parts.length > 0 ? parts.join(" · ") : "Nothing to do");
  return 0;
}

if (isMainModule(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2));
}
