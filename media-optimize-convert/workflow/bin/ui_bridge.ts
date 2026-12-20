#!/usr/bin/env node
/** Alfred 6 UI bridge for 'Convert' (and advanced Optimize) on images and videos. */

import fs from "node:fs";
import path from "node:path";
import { runBatch } from "../lib/application.ts";
import {
  ALWAYS_LOSSLESS,
  DEFAULT_QUALITY,
  FORMAT_LABEL,
  LOSSLESS_CAPABLE,
  computePdfImageBudgetBytes,
  formatBytes,
  formatDelta,
  formatDuration,
  estimatePdfPageCount,
  parseMaxSizeMb,
  planBatch,
  qualityFromNumber,
  type OperationConfig,
  type PlannedItem,
  type Quality,
} from "../lib/planner.ts";
import { isFormatAllowedForSelection } from "../lib/format_policy.ts";
import { probeMediaBatch, type MediaInfo } from "../lib/probe.ts";
import { failureMessage } from "../lib/alfred_output.ts";
import { detectTools, isMainModule } from "../lib/tools.ts";
import {
  extractRequestedFormat,
  parseBool,
  parseFileArgs,
  parseFormat,
} from "./convert_args.ts";
export { extractRequestedFormat, parseBool, parseFileArgs, parseFormat };

export function parseQuality(val: string, fmt: string): Quality | null {
  const trimmed = String(val).trim();
  if (trimmed !== "") {
    const parsed = Number(trimmed);
    if (!Number.isNaN(parsed) && Number.isFinite(parsed)) {
      return qualityFromNumber(Math.max(1, Math.min(100, Math.trunc(parsed))));
    }
  }
  return qualityFromNumber(DEFAULT_QUALITY[fmt]);
}

function dimensionsStr(plan: PlannedItem): string {
  if (plan.source.mediaKind === "pdf" && plan.source.pageCount) {
    const p = plan.source.pageCount;
    return `${p} ${p === 1 ? "page" : "pages"}`;
  }
  if (plan.source.width && plan.source.height) {
    return `${plan.source.width}×${plan.source.height}`;
  }
  return "—";
}

interface UiRow {
  uid: string;
  "row_title.text": string;
  "row_detail.text": string;
  "row_detail.colour": string;
}

function rowFromPlan(
  plan: PlannedItem,
  statusOverride: string | null = null,
  statusColor: string | null = null,
  titleOverride: string | null = null,
): UiRow {
  const src = plan.source;
  const arrowLine =
    titleOverride ??
    (!plan.blockingError ? `${src.filename}  →  ${plan.outputFilename}` : src.filename);
  const metaParts = [
    src.formatName.toUpperCase() || "FILE",
    dimensionsStr(plan),
    formatBytes(src.sizeBytes),
    plan.modeLabel,
  ];
  if (src.mediaKind === "video") {
    if (src.durationSec !== null) metaParts.push(formatDuration(src.durationSec));
    if (src.hasAudio) metaParts.push("Audio");
  } else {
    if (src.hasAlpha) metaParts.push("Alpha");
    if (src.isAnimated) metaParts.push("Animated");
  }

  let detail: string;
  if (statusOverride !== null) {
    detail = statusOverride;
  } else if (plan.blockingError) {
    detail = `✗ ${plan.blockingError}`;
  } else if (plan.warnings.length > 0) {
    detail = `${metaParts.join(" · ")}  |  ⚠ ${plan.warnings[0]}`;
  } else {
    detail = metaParts.join(" · ");
  }

  let colour: string;
  if (statusColor) {
    colour = statusColor;
  } else if (plan.blockingError) {
    colour = "systemRedColor";
  } else if (plan.warnings.length > 0) {
    colour = "systemOrangeColor";
  } else {
    colour = "secondaryLabelColor";
  }

  return {
    uid: src.path,
    "row_title.text": arrowLine,
    "row_detail.text": detail,
    "row_detail.colour": colour,
  };
}

function collectWarnings(plans: readonly PlannedItem[]): string {
  const seen: string[] = [];
  for (const p of plans) {
    if (p.blockingError && !seen.includes(p.blockingError)) {
      seen.push(p.blockingError);
    }
    for (const w of p.warnings) {
      if (!seen.includes(w)) seen.push(w);
    }
  }
  if (seen.length === 0) return "";
  return `⚠ ${seen.slice(0, 2).join("  •  ")}`;
}

function controlsUpdate(
  targetFmt: string,
  qualityVal: number | null,
  lossless: boolean,
  itemCount: number,
  singlePdfSource = false,
  hasVideo = false,
): Record<string, Record<string, unknown>> {
  const isOptimize = targetFmt === "optimize";
  const isPdf = targetFmt === "pdf";
  const losslessAllowed = !hasVideo && (LOSSLESS_CAPABLE.has(targetFmt) || isOptimize || isPdf);
  const alwaysLossless = !hasVideo && ALWAYS_LOSSLESS.has(targetFmt);

  const effectiveLossless = alwaysLossless ? true : losslessAllowed ? lossless : false;
  const qualityEnabled = !effectiveLossless && !alwaysLossless;

  const btnLabel = isOptimize
    ? "Optimize"
    : isPdf && singlePdfSource && !effectiveLossless
      ? "Create Smaller PDF"
      : isPdf && itemCount > 1
        ? "Create PDF"
        : `Convert to ${FORMAT_LABEL[targetFmt] ?? targetFmt.toUpperCase()}`;

  const qualityField: Record<string, unknown> = { enabled: qualityEnabled };
  if (qualityVal !== null) {
    qualityField.text = String(qualityVal);
  }

  return {
    lossless_check: {
      enabled: losslessAllowed,
      checked: effectiveLossless,
    },
    quality_field: qualityField,
    max_size_label: {
      hidden: !isPdf,
    },
    max_size_field: {
      hidden: !isPdf,
      enabled: isPdf && !effectiveLossless,
    },
    convert_btn: {
      text: btnLabel,
    },
  };
}

function resolveInitFormat(requestedFmt: string, items: readonly MediaInfo[]): string {
  const validItems = items.filter((item) => !item.error);
  if (validItems.length === 0) return requestedFmt;

  const mediaKinds = new Set(validItems.map((item) => item.mediaKind));
  const hasVideo = mediaKinds.has("video");
  const hasImage = mediaKinds.has("image");
  const hasPdf = mediaKinds.has("pdf");
  if (isFormatAllowedForSelection(requestedFmt, mediaKinds)) return requestedFmt;

  if (hasPdf && !hasVideo) return "pdf";
  if (hasVideo && !hasImage && !hasPdf) return "webm";
  if (hasImage && !hasVideo && !hasPdf) return "webp";
  return "optimize";
}

export async function buildResponse(
  action: string,
  targetFmtInput: string,
  qualityRaw: string,
  losslessRaw: string,
  keepExifRaw: string,
  fileArgs: readonly string[],
  maxSizeMbRaw = "",
): Promise<Record<string, unknown>> {
  const requestedFmt = action === "init" ? extractRequestedFormat(fileArgs) : null;
  const files = parseFileArgs(fileArgs);
  const tools = detectTools();
  const isExecutionAction = action === "measure" || action === "convert";
  const previewItems = isExecutionAction ? null : await probeMediaBatch(files, tools);

  const initBaseFmt = requestedFmt ?? targetFmtInput;
  const targetFmt =
    action === "init" ? resolveInitFormat(initBaseFmt, previewItems ?? []) : targetFmtInput;
  const effectiveQualityRaw =
    action === "init" && targetFmt !== targetFmtInput && targetFmt in DEFAULT_QUALITY
      ? String(DEFAULT_QUALITY[targetFmt])
      : qualityRaw;

  // ⌥↩ on "Combine into PDF" opens advanced mode to tune quality/max MB, so start lossy there.
  const requestedLossless = action === "init" && requestedFmt === "pdf" ? false : parseBool(losslessRaw, false);
  const hasVideo = previewItems?.some((item) => !item.error && item.mediaKind === "video") ?? false;
  const lossless = !isExecutionAction && (hasVideo || !(LOSSLESS_CAPABLE.has(targetFmt) || targetFmt === "optimize" || targetFmt === "pdf"))
    ? false
    : requestedLossless;
  const keepExif = parseBool(keepExifRaw, true);
  const isOptimize = targetFmt === "optimize";
  const isPdf = targetFmt === "pdf";
  const maxSizeMb = isPdf && !lossless ? parseMaxSizeMb(maxSizeMbRaw) : null;

  const quality = !isOptimize
    ? parseQuality(effectiveQualityRaw, targetFmt)
    : effectiveQualityRaw.trim()
      ? parseQuality(effectiveQualityRaw, "webp")
      : null;

  const config: OperationConfig = {
    mode: isOptimize ? "optimize" : "convert",
    targetFormat: targetFmt,
    quality,
    lossless,
    keepExif,
    skipIfLarger: isOptimize,
    maxSizeMb,
  };
  const batchRun = isExecutionAction
    ? await runBatch(files, config, tools, action === "measure", fs.existsSync)
    : null;
  const items = batchRun?.items ?? previewItems ?? [];
  const plans = batchRun?.plans ?? planBatch(items, config, tools, fs.existsSync);

  const totalIn = items.reduce((acc, item) => acc + item.sizeBytes, 0);
  const count = items.length;
  const noun = count === 1 ? "file" : "files";
  const validPdfPlans = isPdf ? plans.filter((p) => !p.blockingError) : [];
  const totalPdfPages = isPdf ? estimatePdfPageCount(plans) : 0;
  const singlePdfSource = count === 1 && items[0]?.mediaKind === "pdf";

  let summary: string;
  if (isPdf && validPdfPlans.length > 0) {
    const pdfName = validPdfPlans[0].outputFilename;
    const pageWord = totalPdfPages === 1 ? "page" : "pages";
    const unitLabel = validPdfPlans.some((p) => p.source.mediaKind === "pdf") ? "page" : "image";
    if (validPdfPlans.every((p) => p.lossless)) {
      summary = `${count} ${noun} → ${pdfName} (${totalPdfPages} ${pageWord}) · Lossless join · ${formatBytes(totalIn)} total`;
    } else if (maxSizeMb !== null) {
      const budget = computePdfImageBudgetBytes(maxSizeMb, totalPdfPages);
      summary = `${count} ${noun} → ${pdfName} (${totalPdfPages} ${pageWord}) · Max ${maxSizeMb} MB (~${formatBytes(budget)}/${unitLabel})`;
    } else {
      summary = `${count} ${noun} → ${pdfName} (${totalPdfPages} ${pageWord}) · ${formatBytes(totalIn)} total`;
    }
  } else {
    summary = `${count} ${noun} selected · ${formatBytes(totalIn)} total · Copies saved beside originals`;
  }

  let banner = collectWarnings(plans);
  if (isPdf && !lossless && maxSizeMbRaw.trim() !== "" && maxSizeMb === null) {
    const sizeWarn = "Max MB must be a positive number (e.g. 1 or 2.5)";
    banner = banner ? `${banner}  •  ${sizeWarn}` : `⚠ ${sizeWarn}`;
  }

  const idsUpdate: Record<string, unknown> = controlsUpdate(
    targetFmt,
    quality,
    lossless,
    count,
    singlePdfSource,
    items.some((item) => !item.error && item.mediaKind === "video"),
  );
  idsUpdate.summary_label = { text: summary };
  idsUpdate.warning_label = { text: banner, hidden: !banner };

  if (action === "init") {
    idsUpdate.format_picker = { selected: targetFmt };
    idsUpdate.exif_check = { checked: keepExif };
    if (maxSizeMbRaw.trim()) {
      (idsUpdate.max_size_field as Record<string, unknown>).text = maxSizeMbRaw.trim();
    }
  }

  if (action === "init" || action === "refresh") {
    let pageCounter = 0;
    const rows = plans.map((p) => {
      if (isPdf && !p.blockingError && validPdfPlans.length > 1) {
        pageCounter++;
        return rowFromPlan(p, null, null, `${p.source.filename}  →  Page ${pageCounter} of ${p.outputFilename}`);
      }
      return rowFromPlan(p);
    });
    idsUpdate.file_list = { data: { type: "basic", src: rows } };
    idsUpdate.status_label = {
      text: isPdf
        ? "Press ↩︎ to create PDF · ⌘P to measure actual PDF size"
        : "Press ↩︎ to convert · ⌘P to measure actual output size",
      colour: "secondaryLabelColor",
    };
    idsUpdate.run_progress = { hidden: true, progress: 0.0 };
    return {
      variables: {
        target_format: targetFmt,
        quality: quality !== null ? String(quality) : "",
        lossless: lossless ? "1" : "0",
        keep_exif: keepExif ? "1" : "0",
        max_size_mb: maxSizeMb !== null ? String(maxSizeMb) : "",
      },
      update: { relayout: true, ids: idsUpdate },
    };
  }

  if (batchRun?.kind === "pdf") {
    const isMeasure = action === "measure";
    const pdfRes = batchRun.result;
    const pageWord = pdfRes.pageCount === 1 ? "page" : "pages";
    const rows: UiRow[] = pdfRes.pageResults.map((r) => {
      const title =
        r.status === "ok" && r.pageNumber !== null && pdfRes.pageCount > 1
          ? `${r.plan.source.filename}  →  Page ${r.pageNumber} of ${pdfRes.outputFilename}`
          : r.status === "ok"
            ? `${r.plan.source.filename}  →  ${pdfRes.outputFilename}`
            : r.plan.source.filename;
      if (r.status === "ok") {
        const detail = isMeasure ? r.message : `✓ ${r.message}`;
        return rowFromPlan(r.plan, detail, isMeasure ? "systemBlueColor" : "systemGreenColor", title);
      }
      return rowFromPlan(r.plan, `✗ ${r.message}`, "systemRedColor", title);
    });

    let statusText: string;
    let statusColor: string;
    if (pdfRes.status === "ok" && pdfRes.outputBytes !== null) {
      const delta = formatDelta(pdfRes.totalInputBytes, pdfRes.outputBytes);
      if (isMeasure) {
        statusText = `Measured PDF (${pdfRes.pageCount} ${pageWord}): ${formatBytes(pdfRes.totalInputBytes)} → ${formatBytes(pdfRes.outputBytes)} (${delta}) · Not saved yet`;
        statusColor = "systemBlueColor";
      } else {
        const failedCount = pdfRes.pageResults.filter((r) => r.status === "error").length;
        const savedSummary = `✓ Saved ${pdfRes.outputFilename} (${formatBytes(pdfRes.totalInputBytes)} → ${formatBytes(pdfRes.outputBytes)}, ${delta}) · ${pdfRes.pageCount} ${pageWord}`;
        statusText = failedCount > 0 ? `${savedSummary} · ${failedCount} failed` : savedSummary;
        statusColor = failedCount > 0 ? "systemRedColor" : "systemGreenColor";
      }
    } else {
      statusText = `✗ ${pdfRes.message}`;
      statusColor = "systemRedColor";
    }

    idsUpdate.file_list = { data: { type: "basic", src: rows } };
    idsUpdate.status_label = { text: statusText, colour: statusColor };
    idsUpdate.run_progress = { hidden: true, progress: 1.0 };
    return { update: { relayout: true, ids: idsUpdate } };
  }

  if (action === "measure" && batchRun?.kind === "items") {
    const results = batchRun.results;
    const rows: UiRow[] = [];
    let measuredIn = 0;
    let measuredOut = 0;
    for (const r of results) {
      if (r.kind === "measured") {
        measuredIn += r.plan.source.sizeBytes;
        measuredOut += r.outputBytes;
        rows.push(rowFromPlan(r.plan, r.message, "systemBlueColor"));
      } else if (r.kind === "skipped") {
        rows.push(rowFromPlan(r.plan, `↷ ${r.message}`, "systemOrangeColor"));
      } else {
        rows.push(rowFromPlan(r.plan, `✗ ${r.message}`, "systemRedColor"));
      }
    }

    const delta = measuredIn > 0 ? formatDelta(measuredIn, measuredOut) : "";
    const statusText =
      measuredIn > 0
        ? `Measured total: ${formatBytes(measuredIn)} → ${formatBytes(measuredOut)} (${delta}) · Not saved yet`
        : "Measurement finished (see rows above)";
    idsUpdate.file_list = { data: { type: "basic", src: rows } };
    idsUpdate.status_label = { text: statusText, colour: "systemBlueColor" };
    idsUpdate.run_progress = { hidden: true, progress: 1.0 };
    return { update: { relayout: true, ids: idsUpdate } };
  }

  if (action === "convert" && batchRun?.kind === "items") {
    const results = batchRun.results;
    const rows: UiRow[] = [];
    let okCount = 0;
    let skipCount = 0;
    let errCount = 0;
    let okIn = 0;
    let okOut = 0;

    for (const r of results) {
      if (r.kind === "saved" || r.kind === "saved-pages") {
        okCount++;
        okIn += r.plan.source.sizeBytes;
        okOut += r.outputBytes;
        const outputPaths = r.kind === "saved" ? [r.outputPath] : r.outputPaths;
        const savedName = path.basename(outputPaths[0] ?? r.plan.outputFilename);
        const savedLabel =
          outputPaths.length > 1
            ? `${outputPaths.length} files (${savedName}…)`
            : savedName;
        const row = rowFromPlan(
          r.plan,
          `✓ Saved ${savedLabel} · ${r.message}`,
          "systemGreenColor",
        );
        row["row_title.text"] = `${r.plan.source.filename}  →  ${savedLabel}`;
        rows.push(row);
      } else if (r.kind === "skipped") {
        skipCount++;
        rows.push(rowFromPlan(r.plan, `↷ Skipped: ${r.message}`, "systemOrangeColor"));
      } else {
        errCount++;
        rows.push(rowFromPlan(r.plan, `✗ Error: ${r.message}`, "systemRedColor"));
      }
    }

    const parts: string[] = [];
    if (okCount > 0) {
      parts.push(
        `✓ ${okCount} saved (${formatBytes(okIn)} → ${formatBytes(okOut)}, ${formatDelta(okIn, okOut)})`,
      );
    }
    if (skipCount > 0) parts.push(`${skipCount} skipped`);
    if (errCount > 0) parts.push(`${errCount} failed`);

    const statusColor =
      errCount > 0 ? "systemRedColor" : okCount === 0 ? "systemOrangeColor" : "systemGreenColor";
    idsUpdate.file_list = { data: { type: "basic", src: rows } };
    idsUpdate.status_label = { text: parts.join(" · ") || "Done", colour: statusColor };
    idsUpdate.run_progress = { hidden: true, progress: 1.0 };
    return { update: { relayout: true, ids: idsUpdate } };
  }

  return {};
}

export async function main(argv: readonly string[]): Promise<number> {
  if (argv.length < 5) {
    process.stdout.write(JSON.stringify({}));
    return 0;
  }
  let action = argv[0];
  const targetFmt = parseFormat(argv[1]);
  let qualityRaw = argv[2];
  const losslessRaw = argv[3];
  const keepExifRaw = argv[4];
  let maxSizeMbRaw = process.env.max_size_mb ?? "";
  let fileArgs = argv.slice(5);
  if (argv[5]?.startsWith("max_size_mb=")) {
    maxSizeMbRaw = argv[5].slice("max_size_mb=".length);
    fileArgs = argv.slice(6);
  }

  if (action === "format_changed") {
    action = "refresh";
    if (targetFmt in DEFAULT_QUALITY) {
      qualityRaw = String(DEFAULT_QUALITY[targetFmt]);
    }
  }

  const resp = await buildResponse(
    action,
    targetFmt,
    qualityRaw,
    losslessRaw,
    keepExifRaw,
    fileArgs,
    maxSizeMbRaw,
  );
  process.stdout.write(JSON.stringify(resp));
  return 0;
}

if (isMainModule(import.meta.url)) {
  try {
    process.exitCode = await main(process.argv.slice(2));
  } catch (error) {
    const text = `✗ ${failureMessage(error)}`;
    process.stdout.write(JSON.stringify({ update: { ids: {
      status_label: { text, colour: "systemRedColor" },
      run_progress: { hidden: true, progress: 0.0 },
    } } }));
  }
}
