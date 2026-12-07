#!/usr/bin/env node
/** Alfred 6 UI bridge for 'Convert' (and advanced Optimize) on images and videos. */

import path from "node:path";
import { executeBatch, type ExecutionResult } from "../lib/engine.ts";
import { executePdfBatch } from "../lib/pdf.ts";
import {
  ALWAYS_LOSSLESS,
  DEFAULT_QUALITY,
  FORMAT_LABEL,
  IMAGE_TARGET_FORMATS,
  LOSSLESS_CAPABLE,
  PDF_TARGET_FORMATS,
  VIDEO_TARGET_FORMATS,
  computePdfImageBudgetBytes,
  formatBytes,
  formatDelta,
  formatDuration,
  parseMaxSizeMb,
  planBatch,
  qualityFromNumber,
  type OperationConfig,
  type PlannedItem,
  type Quality,
} from "../lib/planner.ts";
import { probeMediaBatch, type MediaInfo } from "../lib/probe.ts";
import { detectTools, isMainModule } from "../lib/tools.ts";

const FORMAT_TOKEN_RE = /^format:([a-z0-9_-]+)$/i;

function splitRawArgs(rawArgs: readonly string[]): string[] {
  const out: string[] = [];
  for (const item of rawArgs) {
    if (!item) continue;
    const stripped = item.trim();
    if (stripped.startsWith("[") && stripped.endsWith("]")) {
      try {
        const parsed: unknown = JSON.parse(stripped);
        if (Array.isArray(parsed)) {
          for (const p of parsed) {
            if (typeof p === "string" && p.trim()) {
              out.push(p.trim());
            }
          }
          continue;
        }
      } catch {
        // fall through to raw parsing
      }
    }
    if (item.includes("\t")) {
      for (const part of item.split("\t")) {
        if (part.trim()) out.push(part.trim());
      }
    } else {
      out.push(item);
    }
  }
  return out;
}

export function extractRequestedFormat(rawArgs: readonly string[]): string | null {
  for (const token of splitRawArgs(rawArgs)) {
    const match = FORMAT_TOKEN_RE.exec(token);
    if (match) return match[1].toLowerCase();
  }
  return null;
}

export function parseFileArgs(rawArgs: readonly string[]): string[] {
  const out = splitRawArgs(rawArgs).filter((p) => !FORMAT_TOKEN_RE.test(p));

  const seen = new Set<string>();
  const unique: string[] = [];
  for (const p of out) {
    if (!seen.has(p)) {
      seen.add(p);
      unique.push(p);
    }
  }
  return unique;
}

export function parseBool(val: string | null | undefined, defaultVal = false): boolean {
  if (val === null || val === undefined || val === "") return defaultVal;
  const s = String(val).trim().toLowerCase();
  return s === "1" || s === "true" || s === "yes" || s === "on";
}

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

export function parseFormat(val: string): string {
  if (!val) return "webp";
  const s = val.trim();
  if (s.startsWith("{") && s.endsWith("}")) {
    try {
      const obj: unknown = JSON.parse(s);
      if (obj && typeof obj === "object" && "value" in obj && (obj as { value?: unknown }).value) {
        return String((obj as { value: unknown }).value).toLowerCase();
      }
    } catch {
      // fall through
    }
  }
  return s.toLowerCase();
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
): Record<string, Record<string, unknown>> {
  const isOptimize = targetFmt === "optimize";
  const isPdf = targetFmt === "pdf";
  const losslessAllowed = LOSSLESS_CAPABLE.has(targetFmt) || isOptimize;
  const alwaysLossless = ALWAYS_LOSSLESS.has(targetFmt);

  const effectiveLossless = alwaysLossless ? true : losslessAllowed ? lossless : false;
  const qualityEnabled = !effectiveLossless && !alwaysLossless;

  const btnLabel = isOptimize
    ? "Optimize"
    : isPdf && singlePdfSource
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
      enabled: isPdf,
    },
    convert_btn: {
      text: btnLabel,
    },
  };
}

function resolveInitFormat(requestedFmt: string, items: readonly MediaInfo[]): string {
  const validItems = items.filter((item) => !item.error);
  if (validItems.length === 0 || requestedFmt === "optimize") return requestedFmt;

  const hasVideo = validItems.some((item) => item.mediaKind === "video");
  const hasImage = validItems.some((item) => item.mediaKind === "image");
  const hasPdf = validItems.some((item) => item.mediaKind === "pdf");

  if (hasPdf && !hasImage && !hasVideo && !PDF_TARGET_FORMATS.has(requestedFmt)) {
    return "pdf";
  }
  if (hasPdf && hasImage && !hasVideo && !PDF_TARGET_FORMATS.has(requestedFmt)) {
    return "pdf";
  }
  if (hasVideo && !hasImage && !hasPdf && !VIDEO_TARGET_FORMATS.has(requestedFmt)) {
    return "webm";
  }
  if (hasImage && !hasVideo && !hasPdf && !IMAGE_TARGET_FORMATS.has(requestedFmt)) {
    return "webp";
  }
  if (hasVideo && hasPdf && requestedFmt !== "webp") {
    return "optimize";
  }
  if (
    hasImage &&
    hasVideo &&
    !(IMAGE_TARGET_FORMATS.has(requestedFmt) && VIDEO_TARGET_FORMATS.has(requestedFmt))
  ) {
    return "optimize";
  }
  return requestedFmt;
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
  const items = await probeMediaBatch(files, tools);

  const initBaseFmt = requestedFmt ?? targetFmtInput;
  const targetFmt =
    action === "init" ? resolveInitFormat(initBaseFmt, items) : targetFmtInput;
  const effectiveQualityRaw =
    action === "init" && targetFmt !== targetFmtInput && targetFmt in DEFAULT_QUALITY
      ? String(DEFAULT_QUALITY[targetFmt])
      : qualityRaw;

  const lossless = parseBool(losslessRaw, false);
  const keepExif = parseBool(keepExifRaw, true);
  const isOptimize = targetFmt === "optimize";
  const isPdf = targetFmt === "pdf";
  const maxSizeMb = isPdf ? parseMaxSizeMb(maxSizeMbRaw) : null;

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
  const plans = planBatch(items, config, tools);

  const totalIn = items.reduce((acc, item) => acc + item.sizeBytes, 0);
  const count = items.length;
  const noun = count === 1 ? "file" : "files";
  const validPdfPlans = isPdf ? plans.filter((p) => !p.blockingError) : [];
  const totalPdfPages = validPdfPlans.reduce(
    (sum, p) => sum + (p.source.mediaKind === "pdf" ? (p.source.pageCount ?? 1) : 1),
    0,
  );
  const singlePdfSource = count === 1 && items[0]?.mediaKind === "pdf";

  let summary: string;
  if (isPdf && validPdfPlans.length > 0) {
    const pdfName = validPdfPlans[0].outputFilename;
    const pageWord = totalPdfPages === 1 ? "page" : "pages";
    const unitLabel = validPdfPlans.some((p) => p.source.mediaKind === "pdf") ? "page" : "image";
    if (maxSizeMb !== null) {
      const budget = computePdfImageBudgetBytes(maxSizeMb, totalPdfPages);
      summary = `${count} ${noun} → ${pdfName} (${totalPdfPages} ${pageWord}) · Max ${maxSizeMb} MB (~${formatBytes(budget)}/${unitLabel})`;
    } else {
      summary = `${count} ${noun} → ${pdfName} (${totalPdfPages} ${pageWord}) · ${formatBytes(totalIn)} total`;
    }
  } else {
    summary = `${count} ${noun} selected · ${formatBytes(totalIn)} total · Copies saved beside originals`;
  }

  let banner = collectWarnings(plans);
  if (isPdf && maxSizeMbRaw.trim() !== "" && maxSizeMb === null) {
    const sizeWarn = "Max MB must be a positive number (e.g. 1 or 2.5)";
    banner = banner ? `${banner}  •  ${sizeWarn}` : `⚠ ${sizeWarn}`;
  }

  const idsUpdate: Record<string, unknown> = controlsUpdate(
    targetFmt,
    quality,
    lossless,
    count,
    singlePdfSource,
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

  if (isPdf && (action === "measure" || action === "convert")) {
    const isMeasure = action === "measure";
    const pdfRes = await executePdfBatch(plans, config, tools, isMeasure);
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

  if (action === "measure") {
    const results: ExecutionResult[] = await executeBatch(plans, config, tools, true);
    const rows: UiRow[] = [];
    let measuredIn = 0;
    let measuredOut = 0;
    for (const r of results) {
      if (r.status === "ok") {
        measuredIn += r.plan.source.sizeBytes;
        measuredOut += r.outputBytes ?? 0;
        rows.push(rowFromPlan(r.plan, r.message, "systemBlueColor"));
      } else if (r.status === "skipped") {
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

  if (action === "convert") {
    const results = await executeBatch(plans, config, tools, false);
    const rows: UiRow[] = [];
    let okCount = 0;
    let skipCount = 0;
    let errCount = 0;
    let okIn = 0;
    let okOut = 0;

    for (const r of results) {
      if (r.status === "ok") {
        okCount++;
        okIn += r.plan.source.sizeBytes;
        okOut += r.outputBytes ?? 0;
        const savedName = path.basename(r.outputPath ?? r.plan.outputFilename);
        const savedLabel =
          r.outputPaths && r.outputPaths.length > 1
            ? `${r.outputPaths.length} files (${savedName}…)`
            : savedName;
        const row = rowFromPlan(
          r.plan,
          `✓ Saved ${savedLabel} · ${r.message}`,
          "systemGreenColor",
        );
        row["row_title.text"] = `${r.plan.source.filename}  →  ${savedLabel}`;
        rows.push(row);
      } else if (r.status === "skipped") {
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
  process.exitCode = await main(process.argv.slice(2));
}
