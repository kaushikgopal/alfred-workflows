/** PDF assembly engine: lossless joins by default, per-page size-budget re-encoding on request. */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { renderPdfPagesAtNativeDpi } from "./pdf_renderer.ts";
import { runCommand } from "./process.ts";
import { atomicMoveNoClobber } from "./publication.ts";
import {
  computePdfImageBudgetBytes,
  formatBytes,
  formatDelta,
  type OperationConfig,
  type PlannedItem,
} from "./planner.ts";
import { mapPool, workerCount } from "./worker_pool.ts";
import type { AvailableTools } from "./tools.ts";
import {
  buildPdfFromImages,
  parseJpegHeader,
  pdfImageFromJpeg,
  pdfImageFromPng,
  type JpegHeader,
  type PdfImagePage,
} from "./pdf_writer.ts";

export {
  buildPdfFromImages,
  buildPdfFromJpegs,
  computePageDimensionsPt,
  parseJpegHeader,
  parseJpegInfo,
  pdfImageFromJpeg,
  pdfImageFromPng,
  type JpegHeader,
  type JpegPage,
  type PdfImagePage,
} from "./pdf_writer.ts";

export interface PdfPageResult {
  readonly plan: PlannedItem;
  readonly pageNumber: number | null;
  readonly status: "ok" | "error";
  readonly encodedBytes: number | null;
  readonly usedQuality: number | null;
  readonly resizedMaxDim: number | null;
  readonly message: string;
}

export interface PdfBatchResult {
  readonly status: "ok" | "error";
  readonly outputPath: string | null;
  readonly outputFilename: string;
  readonly outputBytes: number | null;
  readonly totalInputBytes: number;
  readonly pageCount: number;
  readonly perImageBudgetBytes: number | null;
  readonly pageResults: readonly PdfPageResult[];
  readonly message: string;
}

const MIN_PDF_JPEG_QUALITY = 30;
const MIN_RESIZE_DIMENSION = 128;

interface PdfPageInput {
  readonly sourcePath: string;
  readonly sourceFormat: string;
  readonly isAnimated: boolean;
  readonly quality: number | null;
}

async function encodeJpegVariant(
  page: PdfPageInput,
  dst: string,
  quality: number,
  maxDim: number | null,
  keepExif: boolean,
  tools: AvailableTools,
  stripForSize = false,
): Promise<readonly [boolean, string]> {
  const src = page.sourcePath;
  const srcFmt = page.sourceFormat;
  const isAnimated = page.isAnimated;

  if (tools.magick) {
    const inputSpec = isAnimated ? `${src}[0]` : src;
    const cmd = [
      tools.magick,
      ...(srcFmt === "svg" ? ["-background", "white"] : []),
      inputSpec,
      "-auto-orient",
      "-background",
      "white",
      "-alpha",
      "remove",
      "-alpha",
      "off",
      "-colorspace",
      "sRGB",
    ];
    if (maxDim !== null) {
      cmd.push("-resize", `${maxDim}x${maxDim}>`);
    }
    if (!keepExif || stripForSize) {
      cmd.push("-strip");
    }
    cmd.push("-sampling-factor", "4:2:0", "-quality", String(quality), dst);
    const [code, err] = await runCommand(cmd);
    if (code === 0 && fs.existsSync(dst)) {
      return [true, ""];
    }
    if (!keepExif || !tools.sips || srcFmt === "svg") {
      return [false, err || "magick JPEG encoding failed"];
    }
  }

  if (!keepExif) return [false, "Metadata removal requires ImageMagick for PDF encoding"];

  if (tools.sips) {
    const cmd = [tools.sips, "-s", "format", "jpeg", "-s", "formatOptions", String(quality)];
    if (maxDim !== null) {
      cmd.push("-Z", String(maxDim));
    }
    cmd.push(src, "--out", dst);
    const [code, err] = await runCommand(cmd);
    return [code === 0 && fs.existsSync(dst), err || "sips JPEG encoding failed"];
  }

  return [false, "Neither sips nor ImageMagick is available"];
}

interface EncodedPageCandidate {
  readonly jpegBytes: Buffer;
  readonly header: JpegHeader;
  readonly quality: number;
  readonly resizedMaxDim: number | null;
}

async function tryEncodeCandidate(
  page: PdfPageInput,
  tmpFile: string,
  quality: number,
  maxDim: number | null,
  keepExif: boolean,
  tools: AvailableTools,
  stripForSize = false,
): Promise<readonly [EncodedPageCandidate | null, string | null]> {
  const [ok, err] = await encodeJpegVariant(page, tmpFile, quality, maxDim, keepExif, tools, stripForSize);
  if (!ok) {
    return [null, err || "Failed to encode JPEG page"];
  }
  const jpegBytes = fs.readFileSync(tmpFile);
  const header = parseJpegHeader(jpegBytes);
  if (!header) {
    return [null, "Encoded JPEG header could not be parsed"];
  }
  return [{ jpegBytes, header, quality, resizedMaxDim: maxDim }, null];
}

async function binarySearchQuality(
  page: PdfPageInput,
  tmpFile: string,
  lowQ: number,
  highQ: number,
  maxDim: number | null,
  budgetBytes: number,
  initialBest: EncodedPageCandidate,
  keepExif: boolean,
  tools: AvailableTools,
  stripForSize: boolean,
  iterations = 5,
): Promise<EncodedPageCandidate> {
  let lo = lowQ;
  let hi = highQ;
  let best = initialBest;

  for (let i = 0; i < iterations && hi - lo > 2; i++) {
    const mid = Math.floor((lo + hi) / 2);
    const [cand] = await tryEncodeCandidate(page, tmpFile, mid, maxDim, keepExif, tools, stripForSize);
    if (!cand) break;
    if (cand.jpegBytes.length <= budgetBytes) {
      best = cand;
      lo = mid;
    } else {
      hi = mid;
    }
  }

  return best;
}

async function encodeImageToPdfPage(
  page: PdfPageInput,
  config: OperationConfig,
  tools: AvailableTools,
  perImageBudgetBytes: number | null,
  workDir: string,
  index: number,
): Promise<readonly [EncodedPageCandidate | null, string | null]> {
  const tmpFile = path.join(workDir, `page-${index}.jpg`);
  const maxQuality = page.quality ?? 85;
  const minQuality = Math.min(MIN_PDF_JPEG_QUALITY, maxQuality);
  // Only the user's choice requires guaranteed removal. A Max MB cap strips EXIF/XMP
  // when ImageMagick is available, but may fall back to sips without failing.
  const keepExif = config.keepExif ?? false;
  const stripForSize = perImageBudgetBytes !== null;

  // Step 1: Try requested/default quality at full resolution
  const [initial, initErr] = await tryEncodeCandidate(
    page,
    tmpFile,
    maxQuality,
    null,
    keepExif,
    tools,
    stripForSize,
  );
  if (!initial) {
    return [null, initErr];
  }
  if (perImageBudgetBytes === null || initial.jpegBytes.length <= perImageBudgetBytes) {
    return [initial, null];
  }

  // Step 2: Try minimum acceptable quality at full resolution
  let atMinQ: EncodedPageCandidate = initial;
  if (minQuality < maxQuality) {
    const [minCand] = await tryEncodeCandidate(
      page,
      tmpFile,
      minQuality,
      null,
      keepExif,
      tools,
      stripForSize,
    );
    if (!minCand) {
      return [initial, null];
    }
    atMinQ = minCand;

    if (atMinQ.jpegBytes.length <= perImageBudgetBytes) {
      const best = await binarySearchQuality(
        page,
        tmpFile,
        minQuality,
        maxQuality,
        null,
        perImageBudgetBytes,
        atMinQ,
        keepExif,
        tools,
        stripForSize,
        5,
      );
      return [best, null];
    }
  }

  // Step 3: Even min quality at full resolution exceeds budget -> downscale dimensions
  let currentMaxDim = Math.max(atMinQ.header.width, atMinQ.header.height);
  let smallest = atMinQ;

  for (let round = 0; round < 5 && currentMaxDim > MIN_RESIZE_DIMENSION; round++) {
    const ratio = Math.sqrt(perImageBudgetBytes / smallest.jpegBytes.length) * 0.92;
    const scale = Math.max(0.35, Math.min(0.85, ratio));
    const nextMaxDim = Math.max(MIN_RESIZE_DIMENSION, Math.round(currentMaxDim * scale));
    if (nextMaxDim >= currentMaxDim) {
      currentMaxDim = Math.max(MIN_RESIZE_DIMENSION, Math.round(currentMaxDim * 0.75));
    } else {
      currentMaxDim = nextMaxDim;
    }

    const targetStartQ = Math.min(75, maxQuality);
    const [resizedHi] = await tryEncodeCandidate(
      page,
      tmpFile,
      targetStartQ,
      currentMaxDim,
      keepExif,
      tools,
      stripForSize,
    );
    if (resizedHi && resizedHi.jpegBytes.length <= perImageBudgetBytes) {
      return [resizedHi, null];
    }

    const [resizedMin] =
      minQuality < targetStartQ
        ? await tryEncodeCandidate(
            page,
            tmpFile,
            minQuality,
            currentMaxDim,
            keepExif,
            tools,
            stripForSize,
          )
        : [resizedHi];
    if (!resizedMin) break;
    if (resizedMin.jpegBytes.length < smallest.jpegBytes.length) {
      smallest = resizedMin;
    }
    if (resizedMin.jpegBytes.length <= perImageBudgetBytes) {
      if (minQuality >= targetStartQ) {
        return [resizedMin, null];
      }
      const best = await binarySearchQuality(
        page,
        tmpFile,
        minQuality,
        targetStartQ,
        currentMaxDim,
        perImageBudgetBytes,
        resizedMin,
        keepExif,
        tools,
        stripForSize,
        4,
      );
      return [best, null];
    }
  }

  return [smallest, null];
}

type PlanOutcome =
  | { readonly kind: "error"; readonly message: string }
  | {
      readonly kind: "original-pdf";
      readonly pageCount: number;
      readonly bytes: number;
      readonly message: string;
    }
  | {
      readonly kind: "pages";
      readonly pages: readonly PdfImagePage[];
      readonly bytes: number;
      readonly usedQuality: number | null;
      readonly resizedMaxDim: number | null;
      readonly message: (firstPage: number) => string;
    };

function pageStreamBytes(page: PdfImagePage): number {
  return page.image.data.length + (page.softMask?.data.length ?? 0);
}

function encodedPage(candidate: EncodedPageCandidate): PdfImagePage | null {
  return pdfImageFromJpeg(candidate.jpegBytes);
}

async function convertToPng(
  input: PdfPageInput,
  dst: string,
  tools: AvailableTools,
): Promise<readonly [PdfImagePage | null, string]> {
  const src = input.isAnimated ? `${input.sourcePath}[0]` : input.sourcePath;
  let lastErr = "";
  if (tools.magick) {
    for (const prefix of ["PNG:", "PNG32:"]) {
      fs.rmSync(dst, { force: true });
      const [code, err] = await runCommand([tools.magick, src, "-auto-orient", `${prefix}${dst}`]);
      if (code === 0 && fs.existsSync(dst)) {
        const page = pdfImageFromPng(fs.readFileSync(dst));
        if (page) return [page, ""];
        lastErr = "Converted PNG could not be embedded";
      } else {
        lastErr = err || "magick PNG conversion failed";
      }
    }
  }
  if (tools.sips && input.sourceFormat !== "svg") {
    fs.rmSync(dst, { force: true });
    const [code, err] = await runCommand([tools.sips, "-s", "format", "png", input.sourcePath, "--out", dst]);
    if (code === 0 && fs.existsSync(dst)) {
      const page = pdfImageFromPng(fs.readFileSync(dst));
      if (page) return [page, ""];
      lastErr = "Converted PNG could not be embedded";
    } else {
      lastErr = err || "sips PNG conversion failed";
    }
  }
  return [null, lastErr || "Neither sips nor ImageMagick is available"];
}

/** Embed an image at full resolution without lossy re-encoding (JPEG passthrough or lossless PNG). */
export async function losslessImagePage(
  input: PdfPageInput,
  tools: AvailableTools,
  workDir: string,
  index: number,
): Promise<readonly [PdfImagePage | null, string | null]> {
  if (!input.isAnimated && (input.sourceFormat === "jpeg" || input.sourceFormat === "png")) {
    let bytes: Buffer;
    try {
      bytes = fs.readFileSync(input.sourcePath);
    } catch (exc) {
      return [null, exc instanceof Error ? exc.message : String(exc)];
    }
    const direct = input.sourceFormat === "jpeg" ? pdfImageFromJpeg(bytes) : pdfImageFromPng(bytes);
    if (direct) return [direct, null];
  }
  const [page, err] = await convertToPng(input, path.join(workDir, `lossless-${index}.png`), tools);
  return page ? [page, null] : [null, err];
}

/** Concatenate PDFs without touching page content: qpdf, then pdfunite, then Ghostscript passthrough. */
export async function joinPdfsLossless(
  parts: readonly string[],
  dst: string,
  tools: AvailableTools,
): Promise<string | null> {
  if (parts.length === 1) {
    fs.copyFileSync(parts[0], dst);
    return null;
  }
  const errors: string[] = [];
  if (tools.qpdf) {
    const [code, err] = await runCommand([tools.qpdf, "--empty", "--pages", ...parts, "--", dst]);
    // qpdf exits 3 when it succeeds with warnings
    if ((code === 0 || code === 3) && fs.existsSync(dst)) return null;
    errors.push(err || "qpdf failed");
  }
  if (tools.pdfunite) {
    fs.rmSync(dst, { force: true });
    const [code, err] = await runCommand([tools.pdfunite, ...parts, dst]);
    if (code === 0 && fs.existsSync(dst)) return null;
    errors.push(err || "pdfunite failed");
  }
  if (tools.gs) {
    fs.rmSync(dst, { force: true });
    const [code, err] = await runCommand([
      tools.gs,
      "-sDEVICE=pdfwrite",
      "-dNOPAUSE",
      "-dBATCH",
      "-dSAFER",
      "-dQUIET",
      "-dPDFSETTINGS=/default",
      "-dPassThroughJPEGImages=true",
      "-dPassThroughJPXImages=true",
      "-dAutoFilterColorImages=false",
      "-dAutoFilterGrayImages=false",
      "-dColorImageFilter=/FlateEncode",
      "-dGrayImageFilter=/FlateEncode",
      "-dDownsampleColorImages=false",
      "-dDownsampleGrayImages=false",
      "-dDownsampleMonoImages=false",
      `-sOutputFile=${dst}`,
      ...parts,
    ]);
    if (code === 0 && fs.existsSync(dst)) return null;
    errors.push(err || "Ghostscript failed");
  }
  return errors[0] ?? "Combining PDFs requires poppler (pdfunite). Install with: brew install poppler";
}

function canJoinPdfs(tools: AvailableTools): boolean {
  return Boolean(tools.qpdf || tools.pdfunite || tools.gs);
}

const PDF_PAGE_OVERHEAD_BYTES = 1024;

async function planLossless(
  plan: PlannedItem,
  planIdx: number,
  tools: AvailableTools,
  workDir: string,
  keepExif: boolean,
): Promise<PlanOutcome> {
  if (!keepExif && (plan.source.mediaKind === "pdf" || plan.source.formatName === "jpeg")) {
    return { kind: "error", message: "Cannot remove metadata from lossless PDF or JPEG passthrough" };
  }
  if (plan.source.mediaKind === "pdf") {
    const pageCount = plan.source.pageCount ?? 1;
    const pWord = pageCount === 1 ? "page" : "pages";
    return {
      kind: "original-pdf",
      pageCount,
      bytes: plan.source.sizeBytes,
      message: `${pageCount} ${pWord}: kept original (lossless)`,
    };
  }
  const [page, err] = await losslessImagePage(pageInputFor(plan), tools, workDir, planIdx);
  if (!page) return { kind: "error", message: err ?? "Lossless embedding failed" };
  const bytes = pageStreamBytes(page);
  return {
    kind: "pages",
    pages: [page],
    bytes,
    usedQuality: null,
    resizedMaxDim: null,
    message: (firstPage) =>
      `Page ${firstPage}: ${formatBytes(plan.source.sizeBytes)} → ${formatBytes(bytes)} (lossless, ${page.width}×${page.height})`,
  };
}

function pageInputFor(plan: PlannedItem): PdfPageInput {
  return {
    sourcePath: plan.source.path,
    sourceFormat: plan.source.formatName,
    isAnimated: plan.source.isAnimated,
    quality: plan.quality,
  };
}

interface ReencodeUnit {
  readonly planIdx: number;
  readonly input: PdfPageInput;
}

async function planReencoded(
  plans: readonly PlannedItem[],
  config: OperationConfig,
  tools: AvailableTools,
  workDir: string,
): Promise<{ outcomes: PlanOutcome[]; perImageBudgetBytes: number | null }> {
  const maxSizeMb = config.maxSizeMb ?? null;
  const outcomes: Array<PlanOutcome | null> = plans.map((plan) =>
    plan.blockingError ? { kind: "error", message: plan.blockingError } : null,
  );

  // Expand PDF inputs into per-page PNGs rendered at their native image resolution so
  // re-encoding never upsamples scans (150 DPI renders of 72 PPI scans quadruple the pixels).
  const units: ReencodeUnit[] = [];
  for (let planIdx = 0; planIdx < plans.length; planIdx++) {
    const plan = plans[planIdx];
    if (plan.blockingError) continue;
    const input = pageInputFor(plan);
    if (plan.source.mediaKind !== "pdf") {
      units.push({ planIdx, input });
      continue;
    }
    const renderDir = path.join(workDir, `render-${planIdx}`);
    const [pngs, renderErr] = await renderPdfPagesAtNativeDpi(
      plan.source.path,
      renderDir,
      tools,
      plan.source.pageCount ?? null,
    );
    if (renderErr || pngs.length === 0) {
      outcomes[planIdx] = { kind: "error", message: renderErr || "No pages could be rendered from PDF" };
      continue;
    }
    for (const png of pngs) {
      units.push({ planIdx, input: { ...input, sourcePath: png, sourceFormat: "png", isAnimated: false } });
    }
  }

  const perImageBudgetBytes =
    maxSizeMb !== null && units.length > 0 ? computePdfImageBudgetBytes(maxSizeMb, units.length) : null;

  const encoded = await mapPool(units, workerCount(units.length), async (unit, unitIdx) => {
    const [candidate, error] = await encodeImageToPdfPage(
      unit.input,
      config,
      tools,
      perImageBudgetBytes,
      workDir,
      unitIdx,
    );
    return { unit, unitIdx, candidate, error };
  });

  const byPlan = new Map<number, typeof encoded>();
  for (const entry of encoded) {
    const list = byPlan.get(entry.unit.planIdx) ?? [];
    list.push(entry);
    byPlan.set(entry.unit.planIdx, list);
  }

  const joinable = canJoinPdfs(tools);
  for (const [planIdx, entries] of byPlan) {
    const plan = plans[planIdx];
    const failed = entries.find((entry) => !entry.candidate || entry.error);
    const pages = entries.map((entry) => (entry.candidate ? encodedPage(entry.candidate) : null));
    if (failed || pages.some((page) => page === null)) {
      outcomes[planIdx] = { kind: "error", message: failed?.error || "Encoded JPEG header could not be parsed" };
      continue;
    }
    const candidates = entries.map((entry) => entry.candidate as EncodedPageCandidate);
    const reencodedPages = pages as PdfImagePage[];
    const reencodedBytes = candidates.reduce((sum, c) => sum + c.jpegBytes.length, 0);
    const qualities = candidates.map((c) => c.quality);
    const minQ = Math.min(...qualities);
    const maxQ = Math.max(...qualities);
    const qLabel = minQ === maxQ ? `q=${minQ}` : `q=${minQ}–${maxQ}`;
    const resized = candidates
      .map((c) => c.resizedMaxDim)
      .filter((dim): dim is number => dim !== null);
    const maxResizedDim = resized.length > 0 ? Math.max(...resized) : null;
    const srcBytes = plan.source.sizeBytes;

    if (plan.source.mediaKind === "pdf") {
      const pCount = reencodedPages.length;
      const pWord = pCount === 1 ? "page" : "pages";
      // Never let re-encoding inflate a PDF: keep the original when it is already smaller.
      if (config.keepExif !== false && joinable && srcBytes <= reencodedBytes + pCount * PDF_PAGE_OVERHEAD_BYTES) {
        outcomes[planIdx] = {
          kind: "original-pdf",
          pageCount: pCount,
          bytes: srcBytes,
          message: `${pCount} ${pWord}: kept original ${formatBytes(srcBytes)} (re-encoding was ${formatBytes(reencodedBytes)} at ${qLabel})`,
        };
        continue;
      }
      const scaleNote = maxResizedDim !== null ? ` · ≤${maxResizedDim}px` : "";
      outcomes[planIdx] = {
        kind: "pages",
        pages: reencodedPages,
        bytes: reencodedBytes,
        usedQuality: minQ,
        resizedMaxDim: maxResizedDim,
        message: () =>
          `${pCount} ${pWord}: ${formatBytes(srcBytes)} → ${formatBytes(reencodedBytes)} (${formatDelta(srcBytes, reencodedBytes)}, ${qLabel}${scaleNote})`,
      };
      continue;
    }

    const candidate = candidates[0];
    const reencoded = reencodedPages[0];
    // Keep the full-quality image when the lossless embedding is no larger than the re-encode.
    if (config.keepExif !== false && reencodedBytes >= srcBytes) {
      const [lossless] = await losslessImagePage(pageInputFor(plan), tools, workDir, 10_000 + planIdx);
      if (lossless && pageStreamBytes(lossless) <= reencodedBytes) {
        const bytes = pageStreamBytes(lossless);
        outcomes[planIdx] = {
          kind: "pages",
          pages: [lossless],
          bytes,
          usedQuality: null,
          resizedMaxDim: null,
          message: (firstPage) =>
            `Page ${firstPage}: ${formatBytes(srcBytes)} → ${formatBytes(bytes)} (kept original quality; re-encoding was ${formatBytes(reencodedBytes)})`,
        };
        continue;
      }
    }
    const scaleNote = candidate.resizedMaxDim ? ` · ${candidate.header.width}×${candidate.header.height}` : "";
    outcomes[planIdx] = {
      kind: "pages",
      pages: [reencoded],
      bytes: reencodedBytes,
      usedQuality: candidate.quality,
      resizedMaxDim: candidate.resizedMaxDim,
      message: (firstPage) =>
        `Page ${firstPage}: ${formatBytes(srcBytes)} → ${formatBytes(reencodedBytes)} (${formatDelta(srcBytes, reencodedBytes)}, ${qLabel}${scaleNote})`,
    };
  }

  return {
    outcomes: outcomes.map((outcome) => outcome ?? { kind: "error", message: "Encoding failed" }),
    perImageBudgetBytes,
  };
}

/** Whether this batch joins inputs losslessly instead of re-encoding pages. */
export function isLosslessPdfBatch(plans: readonly PlannedItem[]): boolean {
  const valid = plans.filter((plan) => !plan.blockingError);
  return valid.length > 0 && valid.every((plan) => plan.lossless);
}

export async function executePdfBatch(
  plans: readonly PlannedItem[],
  config: OperationConfig,
  tools: AvailableTools,
  dryRunMeasure = false,
): Promise<PdfBatchResult> {
  const validPlans = plans.filter((p) => !p.blockingError);
  const firstValid = validPlans[0] ?? null;
  const fallbackFilename = firstValid?.outputFilename ?? "output.pdf";

  const errorResult = (
    message: string,
    pageResults: readonly PdfPageResult[],
    perImageBudgetBytes: number | null,
  ): PdfBatchResult => ({
    status: "error",
    outputPath: null,
    outputFilename: fallbackFilename,
    outputBytes: null,
    totalInputBytes: 0,
    pageCount: 0,
    perImageBudgetBytes,
    pageResults,
    message,
  });

  if (!firstValid) {
    const firstErr = plans.find((p) => p.blockingError)?.blockingError ?? "No valid images or PDFs to combine into PDF";
    return errorResult(
      firstErr,
      plans.map((plan) => ({
        plan,
        pageNumber: null,
        status: "error",
        encodedBytes: null,
        usedQuality: null,
        resizedMaxDim: null,
        message: plan.blockingError ?? "Skipped",
      })),
      null,
    );
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "alfred-imgpdf-"));
  try {
    let outcomes: PlanOutcome[];
    let perImageBudgetBytes: number | null = null;
    if (isLosslessPdfBatch(plans)) {
      outcomes = await mapPool([...plans], workerCount(plans.length), (plan, idx) =>
        plan.blockingError
          ? Promise.resolve<PlanOutcome>({ kind: "error", message: plan.blockingError })
          : planLossless(plan, idx, tools, tmpDir, config.keepExif !== false),
      );
    } else {
      ({ outcomes, perImageBudgetBytes } = await planReencoded(plans, config, tools, tmpDir));
    }

    // Group consecutive image pages into one generated PDF part; keep source PDFs as parts.
    const pageResults: PdfPageResult[] = [];
    const parts: Array<{ kind: "pages"; pages: PdfImagePage[] } | { kind: "pdf"; path: string }> = [];
    let pageCount = 0;
    let totalInputBytes = 0;
    outcomes.forEach((outcome, idx) => {
      const plan = plans[idx];
      if (outcome.kind === "error") {
        pageResults.push({
          plan,
          pageNumber: null,
          status: "error",
          encodedBytes: null,
          usedQuality: null,
          resizedMaxDim: null,
          message: outcome.message,
        });
        return;
      }
      const firstPage = pageCount + 1;
      totalInputBytes += plan.source.sizeBytes;
      if (outcome.kind === "original-pdf") {
        parts.push({ kind: "pdf", path: plan.source.path });
        pageCount += outcome.pageCount;
        pageResults.push({
          plan,
          pageNumber: firstPage,
          status: "ok",
          encodedBytes: outcome.bytes,
          usedQuality: null,
          resizedMaxDim: null,
          message: outcome.message,
        });
        return;
      }
      const last = parts[parts.length - 1];
      if (last?.kind === "pages") {
        last.pages.push(...outcome.pages);
      } else {
        parts.push({ kind: "pages", pages: [...outcome.pages] });
      }
      pageCount += outcome.pages.length;
      pageResults.push({
        plan,
        pageNumber: firstPage,
        status: "ok",
        encodedBytes: outcome.bytes,
        usedQuality: outcome.usedQuality,
        resizedMaxDim: outcome.resizedMaxDim,
        message: outcome.message(firstPage),
      });
    });

    if (parts.length === 0) {
      const firstErr = pageResults.find((r) => r.status === "error")?.message ?? "PDF creation failed";
      return errorResult(firstErr, pageResults, perImageBudgetBytes);
    }

    const tmpPdfPath = path.join(tmpDir, "combined.pdf");
    const onlyPart = parts.length === 1 ? parts[0] : null;
    if (onlyPart?.kind === "pages") {
      fs.writeFileSync(tmpPdfPath, buildPdfFromImages(onlyPart.pages));
    } else {
      const partPaths = parts.map((part, idx) => {
        if (part.kind === "pdf") return part.path;
        const partPath = path.join(tmpDir, `part-${idx}.pdf`);
        fs.writeFileSync(partPath, buildPdfFromImages(part.pages));
        return partPath;
      });
      const joinErr = await joinPdfsLossless(partPaths, tmpPdfPath, tools);
      if (joinErr) {
        return errorResult(`Could not combine PDFs: ${joinErr}`, pageResults, perImageBudgetBytes);
      }
    }

    const outBytes = fs.statSync(tmpPdfPath).size;
    const delta = formatDelta(totalInputBytes, outBytes);

    if (dryRunMeasure) {
      return {
        status: "ok",
        outputPath: null,
        outputFilename: firstValid.outputFilename,
        outputBytes: outBytes,
        totalInputBytes,
        pageCount,
        perImageBudgetBytes,
        pageResults,
        message: `Measured PDF: ${formatBytes(totalInputBytes)} → ${formatBytes(outBytes)} (${delta})`,
      };
    }

    try {
      const finalPath = atomicMoveNoClobber(tmpPdfPath, firstValid.outputPath);
      return {
        status: "ok",
        outputPath: finalPath,
        outputFilename: path.basename(finalPath),
        outputBytes: outBytes,
        totalInputBytes,
        pageCount,
        perImageBudgetBytes,
        pageResults,
        message: `${formatBytes(totalInputBytes)} → ${formatBytes(outBytes)} (${delta})`,
      };
    } catch (exc) {
      return {
        status: "error",
        outputPath: null,
        outputFilename: firstValid.outputFilename,
        outputBytes: null,
        totalInputBytes,
        pageCount,
        perImageBudgetBytes,
        pageResults,
        message: `Could not save PDF: ${exc instanceof Error ? exc.message : String(exc)}`,
      };
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}
