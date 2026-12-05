/** Image and video conversion/optimization execution engine with atomic, non-clobbering writes. */

import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  FORMAT_EXT,
  formatBytes,
  formatDelta,
  planPdfPageOutputPath,
  type OperationConfig,
  type PlannedItem,
} from "./planner.ts";
import { mapPool } from "./probe.ts";
import type { AvailableTools } from "./tools.ts";

export interface ExecutionResult {
  readonly plan: PlannedItem;
  readonly status: "ok" | "skipped" | "error";
  readonly outputPath: string | null;
  readonly outputPaths?: readonly string[];
  readonly pageCount?: number;
  readonly outputBytes: number | null;
  readonly message: string;
}

const PDF_RENDER_DPI = 150;

export function buildGsOptimizeArgs(
  src: string,
  dst: string,
  quality: number | null,
  lossless: boolean,
): string[] {
  const args = [
    "-sDEVICE=pdfwrite",
    "-dCompatibilityLevel=1.4",
    "-dNOPAUSE",
    "-dQUIET",
    "-dBATCH",
    "-dSAFER",
    "-dDetectDuplicateImages=true",
    "-dCompressFonts=true",
    "-dSubsetFonts=true",
  ];
  if (lossless) {
    args.push(
      "-dPDFSETTINGS=/default",
      "-dDownsampleColorImages=false",
      "-dDownsampleGrayImages=false",
      "-dDownsampleMonoImages=false",
    );
  } else {
    const preset =
      quality !== null && quality >= 90
        ? "/printer"
        : quality !== null && quality < 70
          ? "/screen"
          : "/ebook";
    args.push(`-dPDFSETTINGS=${preset}`);
  }
  args.push(`-sOutputFile=${dst}`, src);
  return args;
}

function extractPageIndex(filename: string): number {
  const match = /(\d+)\.png$/i.exec(filename);
  return match ? Number.parseInt(match[1], 10) : Number.MAX_SAFE_INTEGER;
}

function collectRenderedPngs(dir: string): string[] {
  return fs
    .readdirSync(dir)
    .filter((f) => f.endsWith(".png"))
    .sort((a, b) => extractPageIndex(a) - extractPageIndex(b))
    .map((f) => path.join(dir, f));
}

function clearPngs(dir: string): void {
  for (const f of fs.readdirSync(dir)) {
    if (f.endsWith(".png")) {
      fs.rmSync(path.join(dir, f), { force: true });
    }
  }
}

export async function renderPdfPagesToPngs(
  pdfPath: string,
  outDir: string,
  tools: AvailableTools,
  dpi = PDF_RENDER_DPI,
): Promise<readonly [string[], string | null]> {
  fs.mkdirSync(outDir, { recursive: true });
  const prefix = path.join(outDir, "page");

  let errMsg = "";
  if (tools.pdftoppm) {
    const [code, err] = await runCommand([
      tools.pdftoppm,
      "-png",
      "-r",
      String(dpi),
      pdfPath,
      prefix,
    ]);
    if (code === 0) {
      const files = collectRenderedPngs(outDir);
      if (files.length > 0) return [files, null];
    }
    errMsg = err || "pdftoppm failed to render PDF";
    clearPngs(outDir);
  }

  if (tools.gs) {
    const outPattern = path.join(outDir, "page-%04d.png");
    const [code, err] = await runCommand([
      tools.gs,
      "-q",
      "-dNOPAUSE",
      "-dBATCH",
      "-dSAFER",
      "-sDEVICE=png16m",
      `-r${dpi}`,
      `-sOutputFile=${outPattern}`,
      pdfPath,
    ]);
    if (code === 0) {
      const files = collectRenderedPngs(outDir);
      if (files.length > 0) return [files, null];
    }
    errMsg = err || errMsg || "Ghostscript failed to render PDF";
    clearPngs(outDir);
  }

  if (tools.magick) {
    const outPattern = path.join(outDir, "page-%04d.png");
    const [code, err] = await runCommand([
      tools.magick,
      "-density",
      String(dpi),
      pdfPath,
      "-background",
      "white",
      "-alpha",
      "remove",
      "-alpha",
      "off",
      outPattern,
    ]);
    if (code === 0) {
      const files = collectRenderedPngs(outDir);
      if (files.length > 0) return [files, null];
    }
    errMsg = err || errMsg || "ImageMagick failed to render PDF";
    clearPngs(outDir);
  }

  return [[], errMsg || "No PDF renderer available (brew install poppler)"];
}

function h264Crf(quality: number): number {
  const clamped = Math.max(1, Math.min(100, quality));
  return Math.round(51 - (clamped / 100) * 35);
}

function vp9Crf(quality: number): number {
  const clamped = Math.max(1, Math.min(100, quality));
  return Math.round(63 - (clamped / 100) * 41);
}

export function buildFfmpegArgs(
  src: string,
  dst: string,
  dstFmt: string,
  quality: number | null,
  lossless: boolean,
  keepMetadata: boolean,
): string[] {
  const metaArgs = ["-map_metadata", keepMetadata ? "0" : "-1"];

  if (dstFmt === "gif") {
    return [
      "-y",
      "-i",
      src,
      "-vf",
      "fps=15,scale='min(800,iw)':-1:flags=lanczos,split[s0][s1];[s0]palettegen=stats_mode=diff[p];[s1][p]paletteuse=dither=bayer:bayer_scale=5",
      "-loop",
      "0",
      dst,
    ];
  }

  if (dstFmt === "webp") {
    const args = [
      "-y",
      "-i",
      src,
      "-vf",
      "fps=15,scale='min(800,iw)':-1:flags=lanczos",
      "-c:v",
      "libwebp",
      "-lossless",
      lossless ? "1" : "0",
    ];
    if (!lossless) {
      args.push("-q:v", String(quality ?? 86));
    }
    args.push("-loop", "0", "-an", dst);
    return args;
  }

  if (dstFmt === "webm") {
    const args = ["-y", "-i", src, "-c:v", "libvpx-vp9"];
    if (lossless) {
      args.push("-lossless", "1");
    } else {
      args.push("-crf", String(vp9Crf(quality ?? 80)), "-b:v", "0");
    }
    args.push(
      "-row-mt",
      "1",
      "-deadline",
      "good",
      "-cpu-used",
      "2",
      "-pix_fmt",
      "yuv420p",
      "-c:a",
      "libopus",
      "-b:a",
      "128k",
      ...metaArgs,
      dst,
    );
    return args;
  }

  // mp4, mov, mkv (H.264 + AAC)
  const args = [
    "-y",
    "-i",
    src,
    "-vf",
    "scale=trunc(iw/2)*2:trunc(ih/2)*2",
    "-c:v",
    "libx264",
    "-crf",
    lossless ? "0" : String(h264Crf(quality ?? 80)),
    "-preset",
    "medium",
    "-pix_fmt",
    "yuv420p",
  ];
  if (dstFmt === "mp4" || dstFmt === "mov") {
    args.push("-movflags", "+faststart");
  }
  args.push("-c:a", "aac", "-b:a", "128k", ...metaArgs, dst);
  return args;
}

export function runCommand(cmd: readonly string[]): Promise<readonly [number, string]> {
  const [bin, ...args] = cmd;
  return new Promise((resolve) => {
    execFile(bin, args, { encoding: "utf8", maxBuffer: 10 * 1024 * 1024 }, (err, stdout, stderr) => {
      const code = err ? (typeof err.code === "number" ? err.code : 1) : 0;
      const msg = (stderr || stdout || (err ? err.message : "")).trim();
      resolve([code, msg]);
    });
  });
}

async function sipsConvert(
  sipsBin: string,
  src: string,
  dst: string,
  targetFmt: string,
  quality: number | null,
  lossless: boolean,
): Promise<readonly [boolean, string]> {
  const cmd = [sipsBin, "-s", "format", targetFmt];
  if (targetFmt === "jpeg" || targetFmt === "heic" || targetFmt === "avif") {
    if (lossless && (targetFmt === "heic" || targetFmt === "avif")) {
      cmd.push("-s", "formatOptions", "100");
    } else if (quality !== null) {
      cmd.push("-s", "formatOptions", String(quality));
    }
  }
  cmd.push(src, "--out", dst);
  const [code, err] = await runCommand(cmd);
  return [code === 0, err];
}

async function encodeToTemp(
  plan: PlannedItem,
  config: OperationConfig,
  tools: AvailableTools,
  workDir: string,
): Promise<readonly [string | null, string | null]> {
  const src = plan.source.path;
  const srcFmt = plan.source.formatName;
  const dstFmt = plan.effectiveFormat;
  const ext = path.extname(plan.outputFilename) || `.${dstFmt}`;
  const tmpOut = path.join(workDir, `out${ext}`);
  const keepExif = config.keepExif ?? true;

  // 0a. PDF best-effort optimization -> gs (or qpdf fallback)
  if (plan.source.mediaKind === "pdf" && dstFmt === "pdf") {
    if (tools.gs) {
      const args = buildGsOptimizeArgs(src, tmpOut, plan.quality, plan.lossless);
      const [code, err] = await runCommand([tools.gs, ...args]);
      return code === 0 && fs.existsSync(tmpOut)
        ? [tmpOut, null]
        : [null, err || "Ghostscript PDF optimization failed"];
    }
    if (tools.qpdf) {
      const [code, err] = await runCommand([
        tools.qpdf,
        "--object-streams=generate",
        "--recompress-flate",
        "--compression-level=9",
        src,
        tmpOut,
      ]);
      // qpdf exits 0 on clean success, 3 on success with warnings
      if ((code === 0 || code === 3) && fs.existsSync(tmpOut)) {
        return [tmpOut, null];
      }
      return [null, err || "qpdf optimization failed"];
    }
    return [null, "PDF optimization requires Ghostscript (brew install ghostscript)"];
  }

  // 0b. Video source -> ffmpeg (WebM, MP4, MOV, MKV, GIF, animated WebP)
  if (plan.source.mediaKind === "video") {
    if (!tools.ffmpeg) {
      return [null, "Video conversion requires ffmpeg (brew install ffmpeg)"];
    }
    const args = buildFfmpegArgs(src, tmpOut, dstFmt, plan.quality, plan.lossless, keepExif);
    const [code, err] = await runCommand([tools.ffmpeg, ...args]);
    return code === 0 ? [tmpOut, null] : [null, err || "ffmpeg failed"];
  }

  // 1. Animated GIF -> WebP via gif2webp (or magick)
  if (dstFmt === "webp" && plan.source.isAnimated && srcFmt === "gif") {
    if (tools.gif2webp) {
      const cmd = [tools.gif2webp, "-quiet", "-mt"];
      if (plan.lossless) {
        cmd.push("-lossless");
      } else {
        cmd.push("-lossy", "-q", String(plan.quality ?? 86));
      }
      cmd.push(src, "-o", tmpOut);
      const [code, err] = await runCommand(cmd);
      return code === 0 ? [tmpOut, null] : [null, err || "gif2webp failed"];
    }
    if (tools.magick) {
      const cmd = [tools.magick, src];
      if (plan.lossless) {
        cmd.push("-define", "webp:lossless=true");
      } else {
        cmd.push("-quality", String(plan.quality ?? 86));
      }
      cmd.push(tmpOut);
      const [code, err] = await runCommand(cmd);
      return code === 0 ? [tmpOut, null] : [null, err || "magick failed"];
    }
  }

  // 2. Target WebP (still or animated WebP)
  if (dstFmt === "webp") {
    if (plan.source.isAnimated && tools.magick) {
      const cmd = [tools.magick, src];
      if (plan.lossless) {
        cmd.push("-define", "webp:lossless=true");
      } else {
        cmd.push("-quality", String(plan.quality ?? 86));
      }
      cmd.push(tmpOut);
      const [code, err] = await runCommand(cmd);
      return code === 0 ? [tmpOut, null] : [null, err || "magick failed"];
    }

    if (tools.cwebp) {
      let cwebpInput = src;
      if (srcFmt !== "png" && srcFmt !== "jpeg" && srcFmt !== "tiff" && srcFmt !== "webp") {
        const decodedPng = path.join(workDir, "decoded.png");
        if (srcFmt === "svg" && tools.magick) {
          const [code, err] = await runCommand([tools.magick, "-background", "none", src, decodedPng]);
          if (code !== 0) return [null, err || "Failed to rasterize SVG"];
        } else if (tools.sips) {
          const [ok, err] = await sipsConvert(tools.sips, src, decodedPng, "png", null, true);
          if (!ok) return [null, err || "Failed to decode source image"];
        } else if (tools.magick) {
          const [code, err] = await runCommand([tools.magick, src, decodedPng]);
          if (code !== 0) return [null, err || "Failed to decode source image"];
        }
        cwebpInput = decodedPng;
      }

      if (!keepExif && srcFmt === "jpeg" && tools.magick) {
        const orientedPng = path.join(workDir, "oriented.png");
        const [code] = await runCommand([tools.magick, src, "-auto-orient", orientedPng]);
        if (code === 0) cwebpInput = orientedPng;
      }

      const cmd = [tools.cwebp, "-quiet", "-mt", "-m", "4"];
      if (plan.lossless) {
        cmd.push("-lossless");
      } else {
        cmd.push("-q", String(plan.quality ?? 86), "-alpha_q", "95");
      }
      cmd.push("-metadata", keepExif ? "all" : "icc");
      cmd.push(cwebpInput, "-o", tmpOut);
      const [code, err] = await runCommand(cmd);
      return code === 0 ? [tmpOut, null] : [null, err || "cwebp failed"];
    }

    if (tools.magick) {
      const cmd = [tools.magick, src];
      if (!keepExif) cmd.push("-auto-orient", "-strip");
      if (plan.lossless) {
        cmd.push("-define", "webp:lossless=true");
      } else {
        cmd.push("-quality", String(plan.quality ?? 86));
      }
      cmd.push(tmpOut);
      const [code, err] = await runCommand(cmd);
      return code === 0 ? [tmpOut, null] : [null, err || "magick failed"];
    }

    return [null, "No WebP encoder available (brew install webp)"];
  }

  // 3. PNG optimization (PNG -> PNG)
  if (dstFmt === "png" && srcFmt === "png") {
    if (tools.oxipng) {
      const cmd = [tools.oxipng, "-o", "4", "--quiet"];
      if (!keepExif) cmd.push("--strip", "safe");
      cmd.push("--out", tmpOut, src);
      const [code, err] = await runCommand(cmd);
      return code === 0 ? [tmpOut, null] : [null, err || "oxipng failed"];
    }
    if (tools.magick) {
      const cmd = [tools.magick, src];
      if (!keepExif) {
        cmd.push("-define", "png:exclude-chunk=eXIf,tEXt,zTXt,iTXt");
      }
      cmd.push(
        "-define", "png:compression-level=9",
        "-define", "png:compression-strategy=1",
        tmpOut,
      );
      const [code, err] = await runCommand(cmd);
      return code === 0 ? [tmpOut, null] : [null, err || "magick PNG compression failed"];
    }
  }

  // 4. SVG input -> any raster format via magick
  if (srcFmt === "svg") {
    if (!tools.magick) {
      return [null, "ImageMagick required for SVG input (brew install imagemagick)"];
    }
    const cmd = [tools.magick, "-background", dstFmt === "jpeg" ? "white" : "none", src];
    if (dstFmt === "jpeg") cmd.push("-alpha", "remove", "-alpha", "off");
    if (plan.quality !== null && !plan.lossless) {
      cmd.push("-quality", String(plan.quality));
    }
    cmd.push(tmpOut);
    const [code, err] = await runCommand(cmd);
    return code === 0 ? [tmpOut, null] : [null, err || "magick SVG conversion failed"];
  }

  // 5. Transparent image -> JPEG: flatten cleanly onto white
  if (dstFmt === "jpeg" && plan.source.hasAlpha && tools.magick) {
    const cmd = [
      tools.magick,
      src,
      "-auto-orient",
      "-background", "white",
      "-alpha", "remove",
      "-alpha", "off",
      "-quality", String(plan.quality ?? 85),
    ];
    if (!keepExif) cmd.push("+profile", "exif,xmp,iptc");
    cmd.push(tmpOut);
    const [code, err] = await runCommand(cmd);
    return code === 0 ? [tmpOut, null] : [null, err || "magick JPEG conversion failed"];
  }

  // 6. Animated WebP -> GIF via magick
  if (dstFmt === "gif" && plan.source.isAnimated && tools.magick) {
    const [code, err] = await runCommand([tools.magick, src, tmpOut]);
    return code === 0 ? [tmpOut, null] : [null, err || "magick GIF conversion failed"];
  }

  // 7. Strip EXIF while keeping ICC profile via magick when requested
  if (
    !keepExif &&
    tools.magick &&
    (dstFmt === "jpeg" || dstFmt === "png" || dstFmt === "heic" || dstFmt === "avif" || dstFmt === "tiff")
  ) {
    const cmd = [tools.magick, src, "-auto-orient", "+profile", "exif,xmp,iptc"];
    if (plan.quality !== null && !plan.lossless) {
      cmd.push("-quality", String(plan.quality));
    }
    cmd.push(tmpOut);
    const [code] = await runCommand(cmd);
    if (code === 0) return [tmpOut, null];
  }

  // 8. Native macOS sips
  if (tools.sips) {
    const [ok, err] = await sipsConvert(
      tools.sips,
      src,
      tmpOut,
      dstFmt,
      plan.quality,
      plan.lossless,
    );
    if (ok) return [tmpOut, null];
    if (tools.magick) {
      const cmd = [tools.magick, src];
      if (plan.quality !== null && !plan.lossless) {
        cmd.push("-quality", String(plan.quality));
      }
      cmd.push(tmpOut);
      const [code, merr] = await runCommand(cmd);
      if (code === 0) return [tmpOut, null];
      return [null, merr || err];
    }
    return [null, err || "sips conversion failed"];
  }

  return [null, "No compatible encoder found"];
}

export function atomicMoveNoClobber(srcTmp: string, dstPath: string): string {
  const dstDir = path.dirname(dstPath);
  const parsed = path.parse(dstPath);
  const staged = path.join(
    dstDir,
    `.alfred-imgtmp-${process.pid}-${crypto.randomBytes(4).toString("hex")}${parsed.ext}`,
  );
  fs.copyFileSync(srcTmp, staged);
  try {
    let candidate = dstPath;
    let counter = 2;
    while (true) {
      try {
        fs.linkSync(staged, candidate);
        return candidate;
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === "EEXIST") {
          candidate = path.join(dstDir, `${parsed.name}-${counter}${parsed.ext}`);
          counter++;
          continue;
        }
        throw err;
      }
    }
  } finally {
    try {
      fs.unlinkSync(staged);
    } catch {
      // ignore cleanup error
    }
  }
}

async function executePdfToImages(
  plan: PlannedItem,
  config: OperationConfig,
  tools: AvailableTools,
  dryRunMeasure: boolean,
  tmpDir: string,
): Promise<ExecutionResult> {
  const renderDir = path.join(tmpDir, "rendered");
  const [renderedPngs, renderErr] = await renderPdfPagesToPngs(plan.source.path, renderDir, tools);
  if (renderErr || renderedPngs.length === 0) {
    return {
      plan,
      status: "error",
      outputPath: null,
      outputBytes: null,
      message: renderErr || "No pages could be rendered from PDF",
    };
  }

  const dstFmt = plan.effectiveFormat;
  const targetExt = FORMAT_EXT[dstFmt] ?? dstFmt;
  const workers = Math.min(renderedPngs.length, os.availableParallelism() || 4, 8);
  const encodedResults = await mapPool(renderedPngs, workers, async (pngPath, idx) => {
    if (dstFmt === "png") {
      return { tmpPath: pngPath as string | null, err: null as string | null };
    }
    const pageDir = path.join(tmpDir, `page-${idx}`);
    fs.mkdirSync(pageDir, { recursive: true });
    const pagePlan: PlannedItem = {
      ...plan,
      source: {
        ...plan.source,
        path: pngPath,
        filename: path.basename(pngPath),
        ext: "png",
        formatName: "png",
        mediaKind: "image",
        hasAlpha: false,
        isAnimated: false,
      },
      outputFilename: `page-${idx}.${targetExt}`,
    };
    const [tmpOut, err] = await encodeToTemp(pagePlan, config, tools, pageDir);
    return { tmpPath: tmpOut, err };
  });

  const firstErr = encodedResults.find((r) => r.err || !r.tmpPath);
  if (firstErr) {
    return {
      plan,
      status: "error",
      outputPath: null,
      outputBytes: null,
      message: firstErr.err || "Failed to encode PDF page",
    };
  }

  const tmpPaths = encodedResults.map((r) => r.tmpPath as string);
  const totalOutBytes = tmpPaths.reduce((sum, p) => sum + fs.statSync(p).size, 0);
  const inBytes = plan.source.sizeBytes;
  const delta = formatDelta(inBytes, totalOutBytes);
  const pageCount = tmpPaths.length;
  const pageWord = pageCount === 1 ? "page" : "pages";

  if (dryRunMeasure) {
    return {
      plan,
      status: "ok",
      outputPath: null,
      outputPaths: [],
      pageCount,
      outputBytes: totalOutBytes,
      message: `Measured (${pageCount} ${pageWord}): ${formatBytes(inBytes)} → ${formatBytes(totalOutBytes)} (${delta})`,
    };
  }

  const reserved = new Set<string>();
  const savedPaths: string[] = [];
  try {
    for (let i = 0; i < tmpPaths.length; i++) {
      const plannedPath = planPdfPageOutputPath(
        plan.source.path,
        i + 1,
        pageCount,
        targetExt,
        reserved,
      );
      const finalPath = atomicMoveNoClobber(tmpPaths[i], plannedPath);
      savedPaths.push(finalPath);
    }
  } catch (exc) {
    return {
      plan,
      status: "error",
      outputPath: null,
      outputBytes: null,
      message: `Could not save page image: ${exc instanceof Error ? exc.message : String(exc)}`,
    };
  }

  return {
    plan,
    status: "ok",
    outputPath: savedPaths[0] ?? null,
    outputPaths: savedPaths,
    pageCount,
    outputBytes: totalOutBytes,
    message: `${pageCount} ${pageWord} · ${formatBytes(inBytes)} → ${formatBytes(totalOutBytes)} (${delta})`,
  };
}

export async function executeItem(
  plan: PlannedItem,
  config: OperationConfig,
  tools: AvailableTools,
  dryRunMeasure = false,
): Promise<ExecutionResult> {
  if (plan.blockingError) {
    return {
      plan,
      status: "error",
      outputPath: null,
      outputBytes: null,
      message: plan.blockingError,
    };
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "alfred-imgtools-"));
  try {
    if (plan.source.mediaKind === "pdf" && plan.effectiveFormat !== "pdf") {
      return await executePdfToImages(plan, config, tools, dryRunMeasure, tmpDir);
    }

    const [tmpOut, err] = await encodeToTemp(plan, config, tools, tmpDir);
    if (err || !tmpOut || !fs.existsSync(tmpOut)) {
      return {
        plan,
        status: "error",
        outputPath: null,
        outputBytes: null,
        message: err || "Encoding failed",
      };
    }

    const outBytes = fs.statSync(tmpOut).size;
    const inBytes = plan.source.sizeBytes;
    const delta = formatDelta(inBytes, outBytes);

    if (config.skipIfLarger && outBytes >= inBytes) {
      return {
        plan,
        status: "skipped",
        outputPath: null,
        outputBytes: outBytes,
        message: `Already optimal (${formatBytes(inBytes)} → ${formatBytes(outBytes)})`,
      };
    }

    if (dryRunMeasure) {
      return {
        plan,
        status: "ok",
        outputPath: null,
        outputBytes: outBytes,
        message: `Measured: ${formatBytes(inBytes)} → ${formatBytes(outBytes)} (${delta})`,
      };
    }

    try {
      const finalPath = atomicMoveNoClobber(tmpOut, plan.outputPath);
      return {
        plan,
        status: "ok",
        outputPath: finalPath,
        outputBytes: outBytes,
        message: `${formatBytes(inBytes)} → ${formatBytes(outBytes)} (${delta})`,
      };
    } catch (exc) {
      return {
        plan,
        status: "error",
        outputPath: null,
        outputBytes: null,
        message: `Could not save output: ${exc instanceof Error ? exc.message : String(exc)}`,
      };
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

export function executeBatch(
  plans: readonly PlannedItem[],
  config: OperationConfig,
  tools: AvailableTools,
  dryRunMeasure = false,
  maxWorkers?: number,
): Promise<ExecutionResult[]> {
  const workers = maxWorkers ?? Math.min(plans.length || 1, os.availableParallelism() || 4, 8);
  return mapPool(plans, workers, (p) => executeItem(p, config, tools, dryRunMeasure));
}
