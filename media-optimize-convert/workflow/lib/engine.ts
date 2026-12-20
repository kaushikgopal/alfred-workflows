/** Image and video conversion/optimization execution engine with atomic, non-clobbering writes. */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  formatBytes,
  formatDelta,
  planPdfPageOutputPath,
  type OperationConfig,
  type PlannedItem,
} from "./planner.ts";
import { FORMAT_EXT } from "./format_policy.ts";
import { mapPool, workerCount } from "./worker_pool.ts";
import { renderPdfPagesToPngs } from "./pdf_renderer.ts";
import { runCommand } from "./process.ts";
import { atomicMoveNoClobber } from "./publication.ts";
import { missingHint, type AvailableTools } from "./tools.ts";

export type ExecutionResult =
  | {
      readonly kind: "measured";
      readonly plan: PlannedItem;
      readonly pageCount?: number;
      readonly outputBytes: number;
      readonly message: string;
    }
  | {
      readonly kind: "saved";
      readonly plan: PlannedItem;
      readonly outputPath: string;
      readonly outputBytes: number;
      readonly message: string;
    }
  | {
      readonly kind: "saved-pages";
      readonly plan: PlannedItem;
      readonly outputPaths: readonly string[];
      readonly pageCount: number;
      readonly outputBytes: number;
      readonly message: string;
    }
  | {
      readonly kind: "skipped";
      readonly plan: PlannedItem;
      readonly outputBytes: number;
      readonly message: string;
    }
  | {
      readonly kind: "failed";
      readonly plan: PlannedItem;
      readonly savedPagePaths?: readonly string[];
      readonly message: string;
    };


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


// `+profile exif,xmp,iptc` alone leaves PNG text properties (comment, Author, ...) behind, and
// `-strip` also drops the ICC profile, which changes color. Excluding the zTXt chunk drops iCCP too,
// so ImageMagick offers no "strip all text, keep ICC" switch: clear the standard text properties by name.
const MAGICK_TEXT_PROPERTIES = [
  "comment", "label", "caption", "Author", "Title", "Description", "Copyright", "Software", "Source",
  "Disclaimer", "Warning", "Comment", "Creation Time",
];
export const MAGICK_STRIP_METADATA_KEEP_ICC: readonly string[] = [
  "+profile", "exif,xmp,iptc",
  ...MAGICK_TEXT_PROPERTIES.flatMap((name) => ["+set", name]),
  "-define", "png:exclude-chunk=tEXt,iTXt,eXIf,tIME",
];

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
  const metaArgs = keepMetadata ? ["-map_metadata", "0"] : ["-map_metadata", "-1", "-map_metadata:s", "-1"];

  if (dstFmt === "gif") {
    return [
      "-y",
      "-i",
      src,
      "-vf",
      "fps=15,scale='min(800,iw)':-1:flags=lanczos,split[s0][s1];[s0]palettegen=stats_mode=diff[p];[s1][p]paletteuse=dither=bayer:bayer_scale=5",
      "-loop",
      "0",
      ...metaArgs,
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
    args.push("-loop", "0", "-an", ...metaArgs, dst);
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
    if (!keepExif) return [null, "Cannot guarantee metadata removal when optimizing a PDF"];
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
      return [null, `Video conversion requires ffmpeg. ${missingHint("ffmpeg")}`];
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
      if (!keepExif) cmd.push("-strip");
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
      if (!keepExif) cmd.push("-strip");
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
        cmd.push(...MAGICK_STRIP_METADATA_KEEP_ICC);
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
    if (!keepExif) cmd.push("-strip");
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
    if (!keepExif) cmd.push(...MAGICK_STRIP_METADATA_KEEP_ICC);
    cmd.push(tmpOut);
    const [code, err] = await runCommand(cmd);
    return code === 0 ? [tmpOut, null] : [null, err || "magick JPEG conversion failed"];
  }

  // 6. Animated WebP -> GIF via magick
  if (dstFmt === "gif" && plan.source.isAnimated && tools.magick) {
    const [code, err] = await runCommand([tools.magick, src, ...(!keepExif ? ["-strip"] : []), tmpOut]);
    return code === 0 ? [tmpOut, null] : [null, err || "magick GIF conversion failed"];
  }

  // 7. Strip profiles and image properties via magick when requested
  if (
    !keepExif &&
    tools.magick &&
    (dstFmt === "jpeg" || dstFmt === "png" || dstFmt === "heic" || dstFmt === "avif" || dstFmt === "tiff")
  ) {
    const cmd = [tools.magick, src, "-auto-orient", ...MAGICK_STRIP_METADATA_KEEP_ICC];
    if (plan.quality !== null && !plan.lossless) {
      cmd.push("-quality", String(plan.quality));
    }
    cmd.push(tmpOut);
    const [code, err] = await runCommand(cmd);
    return code === 0 ? [tmpOut, null] : [null, err || "Metadata removal failed"];
  }

  // sips does not guarantee removal of EXIF and other metadata.
  if (!keepExif) return [null, "Metadata removal requires ImageMagick for this conversion"];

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
      kind: "failed",
      plan,
      message: renderErr || "No pages could be rendered from PDF",
    };
  }

  const dstFmt = plan.effectiveFormat;
  const targetExt = FORMAT_EXT[dstFmt] ?? dstFmt;
  const encodedResults = await mapPool(renderedPngs, workerCount(renderedPngs.length), async (pngPath, idx) => {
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
      kind: "failed",
      plan,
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
      kind: "measured",
      plan,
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
        fs.existsSync,
      );
      const finalPath = atomicMoveNoClobber(tmpPaths[i], plannedPath);
      savedPaths.push(finalPath);
    }
  } catch (exc) {
    const error = `Could not save page image: ${exc instanceof Error ? exc.message : String(exc)}`;
    return {
      kind: "failed",
      plan,
      ...(savedPaths.length > 0 ? { savedPagePaths: savedPaths } : {}),
      message: savedPaths.length > 0
        ? `Partially saved ${savedPaths.length} of ${pageCount} pages: ${savedPaths.join(", ")} · ${error}`
        : error,
    };
  }

  return {
    kind: "saved-pages",
    plan,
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
      kind: "failed",
      plan,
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
        kind: "failed",
        plan,
        message: err || "Encoding failed",
      };
    }

    const outBytes = fs.statSync(tmpOut).size;
    const inBytes = plan.source.sizeBytes;
    const delta = formatDelta(inBytes, outBytes);

    if (config.skipIfLarger && outBytes >= inBytes) {
      return {
        kind: "skipped",
        plan,
        outputBytes: outBytes,
        message: `Already optimal (${formatBytes(inBytes)} → ${formatBytes(outBytes)})`,
      };
    }

    if (dryRunMeasure) {
      return {
        kind: "measured",
        plan,
        outputBytes: outBytes,
        message: `Measured: ${formatBytes(inBytes)} → ${formatBytes(outBytes)} (${delta})`,
      };
    }

    try {
      const finalPath = atomicMoveNoClobber(tmpOut, plan.outputPath);
      return {
        kind: "saved",
        plan,
        outputPath: finalPath,
        outputBytes: outBytes,
        message: `${formatBytes(inBytes)} → ${formatBytes(outBytes)} (${delta})`,
      };
    } catch (exc) {
      return {
        kind: "failed",
        plan,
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
): Promise<ExecutionResult[]> {
  return mapPool(
    plans,
    workerCount(plans.length),
    (p) => executeItem(p, config, tools, dryRunMeasure),
  );
}
