/** Pure JPEG-to-PDF writer and per-image size-budget PDF assembly engine. */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { renderPdfPagesToPngs } from "./pdf_renderer.ts";
import { runCommand } from "./process.ts";
import { atomicMoveNoClobber } from "./publication.ts";
import {
  computePdfImageBudgetBytes,
  formatBytes,
  formatDelta,
  parseMaxSizeMb,
  type OperationConfig,
  type PlannedItem,
} from "./planner.ts";
import { mapPool } from "./probe.ts";
import type { AvailableTools } from "./tools.ts";

export interface JpegHeader {
  readonly width: number;
  readonly height: number;
  readonly bitsPerComponent: number;
  readonly components: number;
}

export interface JpegPage extends JpegHeader {
  readonly jpegBytes: Buffer;
}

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
const MAX_PAGE_PT = 792; // 11 inches at 72 DPI

const SOF_MARKERS = new Set([
  0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf,
]);

/** Extract dimensions and color channel info from a JPEG byte stream. */
export function parseJpegHeader(buf: Buffer): JpegHeader | null {
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) {
    return null;
  }

  let pos = 2;
  while (pos < buf.length) {
    if (buf[pos] !== 0xff) {
      return null;
    }
    while (pos < buf.length && buf[pos] === 0xff) {
      pos++;
    }
    if (pos >= buf.length) return null;

    const marker = buf[pos++];
    // Standalone markers with no length field
    if (marker === 0x00 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) {
      continue;
    }
    // End of image or start of scan
    if (marker === 0xd9 || marker === 0xda) {
      return null;
    }
    if (pos + 2 > buf.length) return null;
    const segLen = buf.readUInt16BE(pos);
    if (segLen < 2 || pos + segLen > buf.length) return null;

    if (SOF_MARKERS.has(marker)) {
      if (segLen < 8) return null;
      const bitsPerComponent = buf[pos + 2];
      const height = buf.readUInt16BE(pos + 3);
      const width = buf.readUInt16BE(pos + 5);
      const components = buf[pos + 7];
      if (width <= 0 || height <= 0) return null;
      return { width, height, bitsPerComponent, components };
    }

    pos += segLen;
  }

  return null;
}

/** Fit pixel dimensions into print-friendly PDF points without upscaling. */
export function computePageDimensionsPt(
  widthPx: number,
  heightPx: number,
  maxPagePt = MAX_PAGE_PT,
): { readonly widthPt: number; readonly heightPt: number } {
  const longest = Math.max(widthPx, heightPx);
  if (longest <= maxPagePt) {
    return { widthPt: widthPx, heightPt: heightPx };
  }
  const scale = maxPagePt / longest;
  return {
    widthPt: Math.round(widthPx * scale * 100) / 100,
    heightPt: Math.round(heightPx * scale * 100) / 100,
  };
}

function pdfColorSpace(components: number): string {
  if (components === 1) return "/DeviceGray";
  if (components === 4) return "/DeviceCMYK";
  return "/DeviceRGB";
}

/** Assemble a valid PDF 1.4 document embedding JPEG streams verbatim via /DCTDecode. */
export function buildPdfFromJpegs(pages: readonly JpegPage[]): Buffer {
  if (pages.length === 0) {
    throw new Error("Cannot build PDF with zero pages");
  }

  const chunks: Buffer[] = [];
  let offset = 0;
  const pushBytes = (data: Buffer | string): void => {
    const buf = typeof data === "string" ? Buffer.from(data, "latin1") : data;
    chunks.push(buf);
    offset += buf.length;
  };

  // Header with binary comment bytes per PDF 1.4 spec
  pushBytes(Buffer.from([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34, 0x0a, 0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a]));

  const totalObjects = 2 + pages.length * 3;
  const offsets: number[] = new Array<number>(totalObjects + 1).fill(0);

  // 1: Catalog
  offsets[1] = offset;
  pushBytes("1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n");

  // 2: Pages
  const kids = pages.map((_, i) => `${3 + i * 3} 0 R`).join(" ");
  offsets[2] = offset;
  pushBytes(`2 0 obj\n<< /Type /Pages /Kids [${kids}] /Count ${pages.length} >>\nendobj\n`);

  // Per-page objects: Page, Content stream, Image XObject
  for (let i = 0; i < pages.length; i++) {
    const page = pages[i];
    const pageObjId = 3 + i * 3;
    const contentObjId = 4 + i * 3;
    const imgObjId = 5 + i * 3;
    const { widthPt, heightPt } = computePageDimensionsPt(page.width, page.height);

    offsets[pageObjId] = offset;
    pushBytes(
      `${pageObjId} 0 obj\n` +
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${widthPt} ${heightPt}] ` +
        `/Resources << /XObject << /Im0 ${imgObjId} 0 R >> >> ` +
        `/Contents ${contentObjId} 0 R >>\n` +
        `endobj\n`,
    );

    const contentStream = `q ${widthPt} 0 0 ${heightPt} 0 0 cm /Im0 Do Q\n`;
    offsets[contentObjId] = offset;
    pushBytes(
      `${contentObjId} 0 obj\n` +
        `<< /Length ${Buffer.byteLength(contentStream, "latin1")} >>\n` +
        `stream\n${contentStream}endstream\nendobj\n`,
    );

    const decode = page.components === 4 ? " /Decode [1 0 1 0 1 0 1 0]" : "";
    offsets[imgObjId] = offset;
    pushBytes(
      `${imgObjId} 0 obj\n` +
        `<< /Type /XObject /Subtype /Image /Width ${page.width} /Height ${page.height} ` +
        `/ColorSpace ${pdfColorSpace(page.components)} /BitsPerComponent ${page.bitsPerComponent} ` +
        `/Filter /DCTDecode /Length ${page.jpegBytes.length}${decode} >>\n` +
        `stream\n`,
    );
    pushBytes(page.jpegBytes);
    pushBytes("\nendstream\nendobj\n");
  }

  const xrefOffset = offset;
  pushBytes(`xref\n0 ${totalObjects + 1}\n`);
  pushBytes("0000000000 65535 f \n");
  for (let id = 1; id <= totalObjects; id++) {
    pushBytes(`${String(offsets[id]).padStart(10, "0")} 00000 n \n`);
  }

  pushBytes(
    `trailer\n<< /Size ${totalObjects + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`,
  );

  return Buffer.concat(chunks);
}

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
    if (!keepExif) {
      cmd.push("-strip");
    }
    cmd.push("-sampling-factor", "4:2:0", "-quality", String(quality), dst);
    const [code, err] = await runCommand(cmd);
    if (code === 0 && fs.existsSync(dst)) {
      return [true, ""];
    }
    if (!tools.sips || srcFmt === "svg") {
      return [false, err || "magick JPEG encoding failed"];
    }
  }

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
): Promise<readonly [EncodedPageCandidate | null, string | null]> {
  const [ok, err] = await encodeJpegVariant(page, tmpFile, quality, maxDim, keepExif, tools);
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
  iterations = 5,
): Promise<EncodedPageCandidate> {
  let lo = lowQ;
  let hi = highQ;
  let best = initialBest;

  for (let i = 0; i < iterations && hi - lo > 2; i++) {
    const mid = Math.floor((lo + hi) / 2);
    const [cand] = await tryEncodeCandidate(page, tmpFile, mid, maxDim, keepExif, tools);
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
  // Strip EXIF/XMP bloat when fitting a strict MB cap so camera thumbnails don't eat the budget.
  const keepExif = perImageBudgetBytes !== null ? false : (config.keepExif ?? false);

  // Step 1: Try requested/default quality at full resolution
  const [initial, initErr] = await tryEncodeCandidate(
    page,
    tmpFile,
    maxQuality,
    null,
    keepExif,
    tools,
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
        4,
      );
      return [best, null];
    }
  }

  return [smallest, null];
}

interface PdfPageUnit {
  readonly planIdx: number;
  readonly input: PdfPageInput;
}

export async function executePdfBatch(
  plans: readonly PlannedItem[],
  config: OperationConfig,
  tools: AvailableTools,
  dryRunMeasure = false,
  maxWorkers?: number,
): Promise<PdfBatchResult> {
  const validPlans = plans.filter((p) => !p.blockingError);
  const firstValid = validPlans[0] ?? null;
  const fallbackFilename = firstValid?.outputFilename ?? "output.pdf";
  const maxSizeMb = parseMaxSizeMb(config.maxSizeMb);

  if (validPlans.length === 0) {
    const firstErr = plans.find((p) => p.blockingError)?.blockingError ?? "No valid images or PDFs to combine into PDF";
    return {
      status: "error",
      outputPath: null,
      outputFilename: fallbackFilename,
      outputBytes: null,
      totalInputBytes: 0,
      pageCount: 0,
      perImageBudgetBytes: null,
      pageResults: plans.map((plan) => ({
        plan,
        pageNumber: null,
        status: "error",
        encodedBytes: null,
        usedQuality: null,
        resizedMaxDim: null,
        message: plan.blockingError ?? "Skipped",
      })),
      message: firstErr,
    };
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "alfred-imgpdf-"));
  try {
    // Expand any PDF inputs into per-page PNGs so they go through the exact same size-budget algorithm.
    const planErrors = new Map<number, string>();
    const pageUnits: PdfPageUnit[] = [];

    for (let planIdx = 0; planIdx < plans.length; planIdx++) {
      const plan = plans[planIdx];
      if (plan.blockingError) {
        planErrors.set(planIdx, plan.blockingError);
        continue;
      }
      const pageInput: PdfPageInput = {
        sourcePath: plan.source.path,
        sourceFormat: plan.source.formatName,
        isAnimated: plan.source.isAnimated,
        quality: plan.quality,
      };
      if (plan.source.mediaKind === "pdf") {
        const renderDir = path.join(tmpDir, `render-${planIdx}`);
        const [renderedPngs, renderErr] = await renderPdfPagesToPngs(plan.source.path, renderDir, tools);
        if (renderErr || renderedPngs.length === 0) {
          planErrors.set(planIdx, renderErr || "No pages could be rendered from PDF");
          continue;
        }
        for (const pngPath of renderedPngs) {
          pageUnits.push({
            planIdx,
            input: {
              ...pageInput,
              sourcePath: pngPath,
              sourceFormat: "png",
              isAnimated: false,
            },
          });
        }
      } else {
        pageUnits.push({ planIdx, input: pageInput });
      }
    }

    const perImageBudgetBytes =
      maxSizeMb !== null && pageUnits.length > 0
        ? computePdfImageBudgetBytes(maxSizeMb, pageUnits.length)
        : null;

    const workers = maxWorkers ?? Math.min(pageUnits.length || 1, os.availableParallelism() || 4, 8);
    const encodedUnits = await mapPool(pageUnits, workers, async (unit, unitIdx) => {
      const [candidate, error] = await encodeImageToPdfPage(
        unit.input,
        config,
        tools,
        perImageBudgetBytes,
        tmpDir,
        unitIdx,
      );
      return { planIdx: unit.planIdx, candidate, error };
    });

    const unitsByPlan = new Map<
      number,
      Array<{ candidate: EncodedPageCandidate | null; error: string | null }>
    >();
    for (const encoded of encodedUnits) {
      const list = unitsByPlan.get(encoded.planIdx) ?? [];
      list.push({ candidate: encoded.candidate, error: encoded.error });
      unitsByPlan.set(encoded.planIdx, list);
    }

    const pages: JpegPage[] = [];
    const pageResults: PdfPageResult[] = [];
    let totalInputBytes = 0;

    for (let i = 0; i < plans.length; i++) {
      const plan = plans[i];
      const planErr = planErrors.get(i);
      if (planErr) {
        pageResults.push({
          plan,
          pageNumber: null,
          status: "error",
          encodedBytes: null,
          usedQuality: null,
          resizedMaxDim: null,
          message: planErr,
        });
        continue;
      }

      const entries = unitsByPlan.get(i) ?? [];
      const firstFailed = entries.find((e) => !e.candidate || e.error);
      if (entries.length === 0 || firstFailed) {
        pageResults.push({
          plan,
          pageNumber: null,
          status: "error",
          encodedBytes: null,
          usedQuality: null,
          resizedMaxDim: null,
          message: firstFailed?.error || "Encoding failed",
        });
        continue;
      }

      const firstPageNumber = pages.length + 1;
      let planEncodedBytes = 0;
      let minQuality = Number.POSITIVE_INFINITY;
      let maxQuality = 0;
      let maxResizedDim: number | null = null;
      let lastCandidate: EncodedPageCandidate | null = null;

      for (const entry of entries) {
        const candidate = entry.candidate as EncodedPageCandidate;
        lastCandidate = candidate;
        pages.push({
          jpegBytes: candidate.jpegBytes,
          width: candidate.header.width,
          height: candidate.header.height,
          bitsPerComponent: candidate.header.bitsPerComponent,
          components: candidate.header.components,
        });
        planEncodedBytes += candidate.jpegBytes.length;
        if (candidate.quality < minQuality) minQuality = candidate.quality;
        if (candidate.quality > maxQuality) maxQuality = candidate.quality;
        if (candidate.resizedMaxDim !== null) {
          maxResizedDim =
            maxResizedDim === null ? candidate.resizedMaxDim : Math.max(maxResizedDim, candidate.resizedMaxDim);
        }
      }

      totalInputBytes += plan.source.sizeBytes;
      const delta = formatDelta(plan.source.sizeBytes, planEncodedBytes);
      const qLabel = minQuality === maxQuality ? `q=${minQuality}` : `q=${minQuality}–${maxQuality}`;

      if (plan.source.mediaKind === "pdf") {
        const pCount = entries.length;
        const pWord = pCount === 1 ? "page" : "pages";
        const scaleNote = maxResizedDim !== null ? ` · ≤${maxResizedDim}px` : "";
        pageResults.push({
          plan,
          pageNumber: firstPageNumber,
          status: "ok",
          encodedBytes: planEncodedBytes,
          usedQuality: minQuality,
          resizedMaxDim: maxResizedDim,
          message: `${pCount} ${pWord}: ${formatBytes(plan.source.sizeBytes)} → ${formatBytes(planEncodedBytes)} (${delta}, ${qLabel}${scaleNote})`,
        });
      } else {
        const cand = lastCandidate as EncodedPageCandidate;
        const scaleNote = cand.resizedMaxDim
          ? ` · ${cand.header.width}×${cand.header.height}`
          : "";
        pageResults.push({
          plan,
          pageNumber: firstPageNumber,
          status: "ok",
          encodedBytes: planEncodedBytes,
          usedQuality: cand.quality,
          resizedMaxDim: cand.resizedMaxDim,
          message: `Page ${firstPageNumber}: ${formatBytes(plan.source.sizeBytes)} → ${formatBytes(planEncodedBytes)} (${delta}, ${qLabel}${scaleNote})`,
        });
      }
    }

    if (pages.length === 0) {
      const firstErr = pageResults.find((r) => r.status === "error")?.message ?? "PDF creation failed";
      return {
        status: "error",
        outputPath: null,
        outputFilename: fallbackFilename,
        outputBytes: null,
        totalInputBytes: 0,
        pageCount: 0,
        perImageBudgetBytes,
        pageResults,
        message: firstErr,
      };
    }

    const pdfBytes = buildPdfFromJpegs(pages);
    const outBytes = pdfBytes.length;
    const delta = formatDelta(totalInputBytes, outBytes);

    if (dryRunMeasure) {
      return {
        status: "ok",
        outputPath: null,
        outputFilename: firstValid.outputFilename,
        outputBytes: outBytes,
        totalInputBytes,
        pageCount: pages.length,
        perImageBudgetBytes,
        pageResults,
        message: `Measured PDF: ${formatBytes(totalInputBytes)} → ${formatBytes(outBytes)} (${delta})`,
      };
    }

    const tmpPdfPath = path.join(tmpDir, "combined.pdf");
    fs.writeFileSync(tmpPdfPath, pdfBytes);

    try {
      const finalPath = atomicMoveNoClobber(tmpPdfPath, firstValid.outputPath);
      return {
        status: "ok",
        outputPath: finalPath,
        outputFilename: path.basename(finalPath),
        outputBytes: outBytes,
        totalInputBytes,
        pageCount: pages.length,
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
        pageCount: pages.length,
        perImageBudgetBytes,
        pageResults,
        message: `Could not save PDF: ${exc instanceof Error ? exc.message : String(exc)}`,
      };
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}
