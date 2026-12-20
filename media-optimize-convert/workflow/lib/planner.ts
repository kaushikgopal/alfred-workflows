/** Pure planning rules: format metadata, defaults, collision-safe paths, and warnings. */

import path from "node:path";
import type { MediaInfo, MediaKind } from "./media_model.ts";
import { checkToolRequirement, missingHint, type AvailableTools } from "./tools.ts";
export { checkToolRequirement } from "./tools.ts";
import { FORMAT_EXT, IMAGE_TARGET_FORMATS, PDF_TARGET_FORMATS, VIDEO_TARGET_FORMATS } from "./format_policy.ts";
export { FORMAT_EXT, IMAGE_TARGET_FORMATS, PDF_TARGET_FORMATS, VIDEO_TARGET_FORMATS } from "./format_policy.ts";

export const DEFAULT_QUALITY: Readonly<Record<string, number>> = {
  webp: 86,
  jpeg: 85,
  avif: 82,
  heic: 82,
  pdf: 85,
  mp4: 80,
  webm: 80,
  mov: 80,
  mkv: 80,
};


export const FORMAT_LABEL: Readonly<Record<string, string>> = {
  webp: "WebP",
  jpeg: "JPEG",
  png: "PNG",
  avif: "AVIF",
  heic: "HEIC",
  tiff: "TIFF",
  gif: "GIF",
  pdf: "PDF",
  webm: "WebM",
  mp4: "MP4",
  mov: "MOV",
  mkv: "MKV",
  optimize: "Optimize (Same Format)",
};


export const LOSSLESS_CAPABLE: ReadonlySet<string> = new Set([
  "webp",
  "avif",
  "heic",
  "webm",
  "mp4",
  "mov",
  "mkv",
]);
export const ALWAYS_LOSSLESS: ReadonlySet<string> = new Set(["png", "tiff", "gif"]);
export const QUALITY_FORMATS: ReadonlySet<string> = new Set([
  "webp",
  "jpeg",
  "avif",
  "heic",
  "pdf",
  "mp4",
  "webm",
  "mov",
  "mkv",
]);
export const ALPHA_CAPABLE: ReadonlySet<string> = new Set([
  "webp",
  "png",
  "avif",
  "heic",
  "tiff",
  "gif",
]);
export const ANIMATION_CAPABLE: ReadonlySet<string> = new Set(["webp", "gif"]);
export const AUDIO_CAPABLE: ReadonlySet<string> = new Set(["mp4", "webm", "mov", "mkv"]);

declare const qualityBrand: unique symbol;
export type Quality = number & { readonly [qualityBrand]: "Quality" };

export function qualityFromNumber(value: number | null | undefined): Quality | null {
  if (
    value === null ||
    value === undefined ||
    !Number.isInteger(value) ||
    value < 1 ||
    value > 100
  ) {
    return null;
  }
  // These checks prove the integer 1–100 invariant represented by Quality.
  return value as Quality;
}

declare const maxSizeMbBrand: unique symbol;
export type MaxSizeMb = number & { readonly [maxSizeMbBrand]: "MaxSizeMb" };

export interface OperationConfig {
  readonly mode: "convert" | "optimize";
  readonly targetFormat: string;
  readonly quality?: Quality | null;
  readonly lossless?: boolean;
  readonly keepExif?: boolean;
  readonly skipIfLarger?: boolean;
  readonly maxSizeMb?: MaxSizeMb | null;
}

export const PDF_MIN_IMAGE_BUDGET_BYTES = 8 * 1024;
const PDF_BASE_OVERHEAD_BYTES = 1024;
const PDF_PER_PAGE_OVERHEAD_BYTES = 1024;

// Finite-positive checks prove the invariant represented by MaxSizeMb.
export function parseMaxSizeMb(val: string | number | null | undefined): MaxSizeMb | null {
  if (val === null || val === undefined) return null;
  if (typeof val === "number") {
    if (!Number.isFinite(val) || val <= 0) return null;
    return val as MaxSizeMb;
  }
  const cleaned = val.trim().replace(/\s*mb$/i, "");
  if (!cleaned) return null;
  const parsed = Number(cleaned);
  if (!Number.isFinite(parsed) || parsed <= 0) return null;
  return parsed as MaxSizeMb;
}

export function computePdfImageBudgetBytes(maxSizeMb: MaxSizeMb, imageCount: number): number {
  const count = Math.max(1, Math.trunc(imageCount));
  const targetBytes = Math.round(maxSizeMb * 1024 * 1024);
  const overheadBytes = PDF_BASE_OVERHEAD_BYTES + count * PDF_PER_PAGE_OVERHEAD_BYTES;
  const availableBytes = Math.max(count * PDF_MIN_IMAGE_BUDGET_BYTES, targetBytes - overheadBytes);
  return Math.floor(availableBytes / count);
}

export interface PlannedItem {
  readonly source: MediaInfo;
  readonly effectiveFormat: string;
  readonly outputPath: string;
  readonly outputFilename: string;
  readonly quality: number | null;
  readonly lossless: boolean;
  readonly modeLabel: string;
  readonly warnings: readonly string[];
  readonly blockingError: string | null;
}

export function estimatePdfPageCount(plans: readonly PlannedItem[]): number {
  return plans
    .filter((plan) => !plan.blockingError)
    .reduce(
      (pages, plan) =>
        pages + (plan.source.mediaKind === "pdf" ? (plan.source.pageCount ?? 1) : 1),
      0,
    );
}

export function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "";
  if (seconds < 60) return `${seconds.toFixed(1)}s`;
  const mins = Math.floor(seconds / 60);
  const secs = Math.round(seconds % 60);
  return `${mins}:${secs < 10 ? "0" : ""}${secs}`;
}

export function clampQuality(value: Quality | null | undefined, fmt: string): number | null {
  if (!QUALITY_FORMATS.has(fmt)) return null;
  return value ?? DEFAULT_QUALITY[fmt] ?? 85;
}

export function formatBytes(numBytes: number): string {
  if (numBytes < 1024) return `${numBytes} B`;
  if (numBytes < 1024 * 1024) return `${(numBytes / 1024).toFixed(1)} KB`;
  return `${(numBytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function formatDelta(oldBytes: number, newBytes: number): string {
  if (oldBytes <= 0) return "";
  const pct = ((newBytes - oldBytes) / oldBytes) * 100.0;
  const sign = pct > 0 ? "+" : "";
  return `${sign}${pct.toFixed(0)}%`;
}

function normalizeTargetExtension(targetExt: string): string {
  return targetExt.replace(/^\.+/, "").toLowerCase();
}

export function planUniquePath(
  sourcePath: string,
  targetExt: string,
  suffix: string,
  reserved: Set<string>,
  existsFn: (p: string) => boolean,
): string {
  const directory = path.dirname(sourcePath);
  const parsed = path.parse(sourcePath);
  const ext = normalizeTargetExtension(targetExt);

  const base = `${parsed.name}${suffix}`;
  let candidate = path.join(directory, `${base}.${ext}`);
  if (!reserved.has(candidate) && !existsFn(candidate)) {
    reserved.add(candidate);
    return candidate;
  }

  let counter = 2;
  while (true) {
    candidate = path.join(directory, `${base}-${counter}.${ext}`);
    if (!reserved.has(candidate) && !existsFn(candidate)) {
      reserved.add(candidate);
      return candidate;
    }
    counter++;
  }
}

export function formatPdfPagesFilename(
  sourcePath: string,
  pageCount: number | null,
  targetExt: string,
): string {
  const stem = path.parse(sourcePath).name;
  const ext = normalizeTargetExtension(targetExt);
  if (pageCount === 1) {
    return `${stem}.${ext}`;
  }
  if (pageCount !== null && pageCount > 1) {
    const padWidth = Math.max(2, String(pageCount).length);
    const first = "1".padStart(padWidth, "0");
    const last = String(pageCount).padStart(padWidth, "0");
    return `${stem}-page-${first}..${last}.${ext}`;
  }
  return `${stem}-page-*.${ext}`;
}

export function planPdfPageOutputPath(
  sourcePath: string,
  pageNumber: number,
  totalPages: number,
  targetExt: string,
  reserved: Set<string>,
  existsFn: (p: string) => boolean,
): string {
  if (totalPages <= 1) {
    return planUniquePath(sourcePath, targetExt, "", reserved, existsFn);
  }
  const padWidth = Math.max(2, String(totalPages).length);
  const suffix = `-page-${String(pageNumber).padStart(padWidth, "0")}`;
  return planUniquePath(sourcePath, targetExt, suffix, reserved, existsFn);
}

export function planBatch(
  items: readonly MediaInfo[],
  config: OperationConfig,
  tools: AvailableTools,
  existsFn: (p: string) => boolean,
): PlannedItem[] {
  const reserved = new Set<string>();
  const plans: PlannedItem[] = [];
  const isPdfBatch = config.mode !== "optimize" && config.targetFormat === "pdf";
  const validPdfInputs = isPdfBatch
    ? items.filter((item) => !item.error && (item.mediaKind === "image" || item.mediaKind === "pdf"))
    : [];
  const sharedPdfPath =
    isPdfBatch && validPdfInputs.length > 0
      ? validPdfInputs.length === 1
        ? planUniquePath(
            validPdfInputs[0].path,
            "pdf",
            validPdfInputs[0].mediaKind === "pdf" ? "-smaller" : "",
            reserved,
            existsFn,
          )
        : planUniquePath(
            path.join(
              path.dirname(validPdfInputs[0].path),
              `combined-${validPdfInputs.length}.pdf`,
            ),
            "pdf",
            "",
            reserved,
            existsFn,
          )
      : null;
  const pdfMaxSizeMb = isPdfBatch ? (config.maxSizeMb ?? null) : null;
  const totalPdfPages = validPdfInputs.reduce(
    (sum, item) => sum + (item.mediaKind === "pdf" ? (item.pageCount ?? 1) : 1),
    0,
  );
  const pdfPerImageBudget =
    pdfMaxSizeMb !== null && totalPdfPages > 0
      ? computePdfImageBudgetBytes(pdfMaxSizeMb, totalPdfPages)
      : null;
  // A max-size target always means re-encoding; otherwise PDF output honors the lossless flag.
  const pdfLossless = isPdfBatch && Boolean(config.lossless) && pdfMaxSizeMb === null;
  const needsPdfJoin =
    isPdfBatch && validPdfInputs.length > 1 && validPdfInputs.some((item) => item.mediaKind === "pdf");

  for (const media of items) {
    if (media.error) {
      plans.push({
        source: media,
        effectiveFormat: "",
        outputPath: "",
        outputFilename: "—",
        quality: null,
        lossless: false,
        modeLabel: "Error",
        warnings: [],
        blockingError: media.error,
      });
      continue;
    }

    const isOptimize = config.mode === "optimize" || config.targetFormat === "optimize";
    const effectiveFmt = isOptimize ? media.formatName : config.targetFormat;

    if (!isOptimize && media.mediaKind === "video" && !VIDEO_TARGET_FORMATS.has(effectiveFmt)) {
      const label = FORMAT_LABEL[effectiveFmt] ?? effectiveFmt.toUpperCase();
      plans.push({
        source: media,
        effectiveFormat: effectiveFmt,
        outputPath: "",
        outputFilename: "—",
        quality: null,
        lossless: false,
        modeLabel: "Incompatible",
        warnings: [],
        blockingError: `Cannot convert video to ${label} — choose WebM, MP4, MOV, GIF, WebP, or Optimize`,
      });
      continue;
    }

    if (!isOptimize && media.mediaKind === "image" && !IMAGE_TARGET_FORMATS.has(effectiveFmt)) {
      const label = FORMAT_LABEL[effectiveFmt] ?? effectiveFmt.toUpperCase();
      plans.push({
        source: media,
        effectiveFormat: effectiveFmt,
        outputPath: "",
        outputFilename: "—",
        quality: null,
        lossless: false,
        modeLabel: "Incompatible",
        warnings: [],
        blockingError: `Cannot convert image to ${label} — choose an image format or Optimize`,
      });
      continue;
    }

    if (!isOptimize && media.mediaKind === "pdf" && !PDF_TARGET_FORMATS.has(effectiveFmt)) {
      const label = FORMAT_LABEL[effectiveFmt] ?? effectiveFmt.toUpperCase();
      plans.push({
        source: media,
        effectiveFormat: effectiveFmt,
        outputPath: "",
        outputFilename: "—",
        quality: null,
        lossless: false,
        modeLabel: "Incompatible",
        warnings: [],
        blockingError: `Cannot convert PDF to ${label} — choose PDF, PNG, JPEG, WebP, AVIF, HEIC, TIFF, or Optimize`,
      });
      continue;
    }

    if (!(effectiveFmt in FORMAT_EXT)) {
      plans.push({
        source: media,
        effectiveFormat: effectiveFmt,
        outputPath: "",
        outputFilename: "—",
        quality: null,
        lossless: false,
        modeLabel: "Unsupported",
        warnings: [],
        blockingError: `Unsupported format: .${media.ext || "unknown"}`,
      });
      continue;
    }

    let lossless: boolean;
    let quality: number | null;
    if (media.mediaKind === "video") {
      lossless = false;
      quality = clampQuality(config.quality, effectiveFmt);
    } else if (isPdfBatch && pdfLossless) {
      lossless = true;
      quality = null;
    } else if (ALWAYS_LOSSLESS.has(effectiveFmt)) {
      lossless = true;
      quality = null;
    } else if (
      (LOSSLESS_CAPABLE.has(effectiveFmt) || (isOptimize && media.mediaKind === "pdf")) &&
      Boolean(config.lossless)
    ) {
      lossless = true;
      quality = null;
    } else {
      lossless = false;
      quality = clampQuality(config.quality, effectiveFmt);
    }

    const modeLabel =
      isOptimize && media.mediaKind === "pdf"
        ? lossless
          ? "PDF · Lossless"
          : "PDF · Best-effort"
        : effectiveFmt === "pdf"
          ? lossless
            ? "PDF · Lossless"
            : pdfPerImageBudget !== null
            ? `PDF · ≤${formatBytes(pdfPerImageBudget)}/${media.mediaKind === "pdf" ? "page" : "img"}`
            : `PDF · q=${quality}`
          : lossless
            ? "Lossless"
            : quality === null ? "Lossy" : `Lossy q=${quality}`;
    const targetExt = isOptimize && media.ext ? media.ext : FORMAT_EXT[effectiveFmt];
    const suffix = isOptimize || effectiveFmt === media.formatName ? "-optimized" : "";
    const isPdfToImages = media.mediaKind === "pdf" && !isOptimize && effectiveFmt !== "pdf";
    const outPath =
      isPdfBatch && sharedPdfPath
        ? sharedPdfPath
        : planUniquePath(media.path, targetExt, suffix, reserved, existsFn);
    const outFilename = isPdfToImages
      ? media.pageCount === 1
        ? path.basename(outPath)
        : formatPdfPagesFilename(media.path, media.pageCount ?? null, targetExt)
      : path.basename(outPath);

    const warnings: string[] = [];
    const [blockingErr, toolWarn] = checkToolRequirement(
      media.mediaKind,
      media.formatName,
      effectiveFmt,
      media.isAnimated,
      tools,
      isOptimize,
    );
    let blockingError = media.mediaKind === "video" && config.lossless
      ? "Lossless video conversion is not supported; encoding can change pixels or audio."
      : blockingErr;
    if (isPdfBatch && media.mediaKind === "pdf") {
      if (lossless) {
        // Lossless joins copy PDF pages as-is, so page renderers are not required.
        blockingError = null;
      } else if (toolWarn) {
        warnings.push(toolWarn);
      }
      if (!blockingError && needsPdfJoin && !tools.qpdf && !tools.pdfunite && !tools.gs) {
        blockingError = `Combining PDFs requires poppler. ${missingHint("pdfunite")}`;
      }
    } else if (toolWarn) {
      warnings.push(toolWarn);
    }
    if (media.mediaKind === "image") {
      if (media.hasAlpha && !ALPHA_CAPABLE.has(effectiveFmt)) {
        const targetLabel = FORMAT_LABEL[effectiveFmt] ?? effectiveFmt.toUpperCase();
        warnings.push(`Has transparency — ${targetLabel} flattens alpha onto white`);
      }
      if (media.isAnimated && !ANIMATION_CAPABLE.has(effectiveFmt)) {
        warnings.push(
          `Animated ${media.formatName.toUpperCase()} — ${effectiveFmt.toUpperCase()} keeps only frame 1`,
        );
      }
    } else if (media.mediaKind === "video" && media.hasAudio && !AUDIO_CAPABLE.has(effectiveFmt)) {
      warnings.push(`${FORMAT_LABEL[effectiveFmt] ?? effectiveFmt.toUpperCase()} drops audio track`);
    }

    plans.push({
      source: media,
      effectiveFormat: effectiveFmt,
      outputPath: outPath,
      outputFilename: outFilename,
      quality,
      lossless,
      modeLabel,
      warnings,
      blockingError,
    });
  }

  return plans;
}
