#!/usr/bin/env node
/** Raycast sips-style searchable format picker Script Filter for 'Convert'. */

import fs from "node:fs";
import {
  ALWAYS_LOSSLESS,
  DEFAULT_QUALITY,
  FORMAT_LABEL,
  LOSSLESS_CAPABLE,
  estimatePdfPageCount,
  formatBytes,
  planBatch,
  type OperationConfig,
} from "../lib/planner.ts";
import {
  IMAGE_TARGET_FORMATS,
  isFormatAllowedForSelection,
  outputExtensionLabel,
} from "../lib/format_policy.ts";
import { probeMediaBatch, type MediaInfo } from "../lib/probe.ts";
import { detectTools, isMainModule, type AvailableTools } from "../lib/tools.ts";
import { failureMessage } from "../lib/alfred_output.ts";
import { parseFileArgs } from "./convert_args.ts";

interface AlfredModItem {
  valid: boolean;
  arg: string;
  subtitle: string;
  variables?: Record<string, string>;
}

export interface AlfredFilterItem {
  uid: string;
  title: string;
  subtitle: string;
  match: string;
  arg: string;
  valid: boolean;
  variables?: Record<string, string>;
  mods?: {
    cmd?: AlfredModItem;
    alt?: AlfredModItem;
  };
}

interface FormatMeta {
  readonly id: string;
  readonly keywords: string;
  readonly summary: string;
}

const IMAGE_FORMATS: readonly FormatMeta[] = [
  { id: "webp", keywords: "webp web image modern", summary: "Modern web image" },
  { id: "jpeg", keywords: "jpeg jpg photo", summary: "Universal photo format" },
  { id: "png", keywords: "png lossless alpha transparent", summary: "Lossless with alpha" },
  { id: "pdf", keywords: "pdf document merge combine join pages lossless", summary: "Combine into PDF" },
  { id: "avif", keywords: "avif modern small", summary: "High-efficiency modern image" },
  { id: "heic", keywords: "heic heif apple", summary: "Apple high-efficiency image" },
  { id: "gif", keywords: "gif animated", summary: "GIF image / animation" },
  { id: "tiff", keywords: "tiff tif print lossless", summary: "Lossless archival / print" },
];

const VIDEO_FORMATS: readonly FormatMeta[] = [
  { id: "webm", keywords: "webm vp9 opus video web", summary: "VP9 + Opus web video" },
  { id: "gif", keywords: "gif animated loop", summary: "High-quality 15fps palette GIF" },
  { id: "mp4", keywords: "mp4 h264 video", summary: "H.264 + AAC universal video" },
  { id: "webp", keywords: "webp animated video", summary: "Animated WebP (15fps)" },
  { id: "mov", keywords: "mov quicktime apple video", summary: "QuickTime H.264 + AAC" },
];

const COMBINE_PDF_META: FormatMeta = {
  id: "pdf",
  keywords: "pdf document merge combine join pages lossless",
  summary: "Combine into one PDF",
};

const SMALLER_PDF_META: FormatMeta = {
  id: "pdf",
  keywords: "pdf smaller compress shrink max mb",
  summary: "Smaller PDF (re-encode pages)",
};

const PDF_PAGE_FORMATS: readonly FormatMeta[] = [
  { id: "png", keywords: "png pages images lossless", summary: "PNG image per page" },
  { id: "jpeg", keywords: "jpeg jpg pages images photo", summary: "JPEG image per page" },
  { id: "webp", keywords: "webp pages images web", summary: "WebP image per page" },
  { id: "avif", keywords: "avif pages images", summary: "AVIF image per page" },
  { id: "heic", keywords: "heic heif pages images", summary: "HEIC image per page" },
  { id: "tiff", keywords: "tiff tif pages images", summary: "TIFF image per page" },
];

const MIXED_FORMATS: readonly FormatMeta[] = [
  { id: "webp", keywords: "webp web", summary: "WebP (still & animated)" },
  { id: "gif", keywords: "gif animated", summary: "GIF" },
];

const OPTIMIZE_META: FormatMeta = {
  id: "optimize",
  keywords: "optimize compress shrink smaller same original",
  summary: "Keep original format & compress",
};

export function selectCandidateFormats(items: readonly MediaInfo[]): readonly FormatMeta[] {
  const valid = items.filter((item) => !item.error);
  const mediaKinds = new Set(valid.map((item) => item.mediaKind));
  const hasVideo = mediaKinds.has("video");
  const hasImage = mediaKinds.has("image");
  const hasPdf = mediaKinds.has("pdf");

  let candidates: readonly FormatMeta[];
  if (hasPdf && !hasImage && !hasVideo) {
    candidates = [
      valid.length > 1 ? COMBINE_PDF_META : SMALLER_PDF_META,
      ...PDF_PAGE_FORMATS,
      OPTIMIZE_META,
    ];
  } else if (hasPdf && hasImage && !hasVideo) {
    candidates = [
      COMBINE_PDF_META,
      ...IMAGE_FORMATS.filter((format) => format.id !== "pdf"),
      OPTIMIZE_META,
    ];
  } else if (hasVideo && !hasImage && !hasPdf) {
    candidates = [...VIDEO_FORMATS, OPTIMIZE_META];
  } else if (hasImage && !hasVideo && !hasPdf) {
    candidates = [...IMAGE_FORMATS, OPTIMIZE_META];
  } else if (hasVideo && hasPdf) {
    candidates = [...MIXED_FORMATS, OPTIMIZE_META];
  } else if (hasImage && hasVideo) {
    candidates = [...MIXED_FORMATS, OPTIMIZE_META];
  } else {
    return [
      ...IMAGE_FORMATS,
      ...VIDEO_FORMATS.filter((format) => !IMAGE_TARGET_FORMATS.has(format.id)),
      OPTIMIZE_META,
    ];
  }

  return candidates.filter((format) => isFormatAllowedForSelection(format.id, mediaKinds));
}

export async function buildFilterItems(
  rawFileArgs: readonly string[],
  tools: AvailableTools = detectTools(),
): Promise<AlfredFilterItem[]> {
  const files = parseFileArgs(rawFileArgs);
  if (files.length === 0) {
    return [
      {
        uid: "no-files",
        title: "No files selected",
        subtitle: "Select one or more images or videos in Finder and run Convert",
        match: "",
        arg: "",
        valid: false,
      },
    ];
  }

  const rawJoined = files.join("\t");
  const items = await probeMediaBatch(files, tools);
  const validItems = items.filter((item) => !item.error);
  const pdfOnly = validItems.length > 0 && validItems.every((item) => item.mediaKind === "pdf");
  const hasVideo = validItems.some((item) => item.mediaKind === "video");
  const candidates = selectCandidateFormats(items);
  const totalBytes = validItems.reduce((acc, item) => acc + item.sizeBytes, 0);

  const formatItems = candidates.map((fmt) => {
    const isOptimize = fmt.id === "optimize";
    const isPdf = fmt.id === "pdf";
    // Combining 2+ files into one PDF defaults to a lossless join; ⌥↩ opens quality/max-MB tuning.
    const isLosslessCombine = isPdf && validItems.length > 1;
    const config: OperationConfig = {
      mode: isOptimize ? "optimize" : "convert",
      targetFormat: fmt.id,
      quality: null,
      lossless: isLosslessCombine,
      keepExif: true,
      skipIfLarger: isOptimize,
    };
    const plans = planBatch(items, config, tools, fs.existsSync);
    const firstBlocking = plans.find((p) => p.blockingError)?.blockingError ?? null;
    const firstWarning = plans.find((p) => p.warnings.length > 0)?.warnings[0] ?? null;

    const extLabel = fmt.id === "optimize" ? "same format" : outputExtensionLabel(fmt.id);
    const title = isOptimize
      ? pdfOnly
        ? "Optimize PDF (Best Effort)"
        : "Optimize (Keep Original Format)"
      : isPdf
        ? isLosslessCombine
          ? "Combine into PDF (.pdf)"
          : pdfOnly
            ? "Convert to Smaller PDF (.pdf)"
            : `Convert to ${FORMAT_LABEL[fmt.id] ?? fmt.id.toUpperCase()} (${extLabel})`
        : pdfOnly
          ? `Convert Pages to ${FORMAT_LABEL[fmt.id] ?? fmt.id.toUpperCase()} (${extLabel})`
          : `Convert to ${FORMAT_LABEL[fmt.id] ?? fmt.id.toUpperCase()} (${extLabel})`;

    let subtitle: string;
    if (firstBlocking) {
      subtitle = `✗ ${firstBlocking}`;
    } else if (isPdf) {
      const pdfName = plans.find((p) => !p.blockingError)?.outputFilename ?? "output.pdf";
      const totalPages = estimatePdfPageCount(plans);
      const pageWord = totalPages === 1 ? "page" : "pages";
      const preview =
        plans.length === 1
          ? plans[0].source.mediaKind === "pdf" && plans[0].source.pageCount
            ? `${plans[0].source.filename} (${plans[0].source.pageCount} ${pageWord}) → ${pdfName}`
            : `${plans[0].source.filename} → ${pdfName}`
          : `${plans.length} ${pdfOnly ? "PDFs" : "files"} (${formatBytes(totalBytes)}) → ${pdfName} (${totalPages} ${pageWord})`;
      const pdfNote = isLosslessCombine
        ? "Lossless, full resolution · ⌥↩ Quality & max MB"
        : `q=${DEFAULT_QUALITY.pdf} · ⌥↩ Set max MB size`;
      subtitle = firstWarning ? `${preview} · ⚠ ${firstWarning}` : `${preview} · ${pdfNote}`;
    } else {
      const preview =
        plans.length === 1
          ? plans[0].source.mediaKind === "pdf" && plans[0].source.pageCount
            ? `${plans[0].source.filename} (${plans[0].source.pageCount} ${plans[0].source.pageCount === 1 ? "page" : "pages"}) → ${plans[0].outputFilename}`
            : `${plans[0].source.filename} → ${plans[0].outputFilename}`
          : `${plans.length} files (${formatBytes(totalBytes)})`;
      const qualityNote = isOptimize
        ? pdfOnly
          ? "Best-effort compression (preserves text & vectors)"
          : fmt.summary
        : !hasVideo && ALWAYS_LOSSLESS.has(fmt.id)
          ? `${fmt.summary} · Lossless`
          : `${fmt.summary} · q=${DEFAULT_QUALITY[fmt.id] ?? 85}`;
      subtitle = firstWarning
        ? `${preview} · ⚠ ${firstWarning}`
        : `${preview} · ${qualityNote}`;
    }

    const losslessSupported = !hasVideo && !firstBlocking && (LOSSLESS_CAPABLE.has(fmt.id) || isOptimize);
    const targetExt = outputExtensionLabel(fmt.id);
    const mods: AlfredFilterItem["mods"] = {
      alt: {
        valid: true,
        arg: `format:${fmt.id}\t${rawJoined}`,
        subtitle: isPdf
          ? isLosslessCombine
            ? `Advanced PDF: set quality (e.g. ${DEFAULT_QUALITY.pdf}) and optional max MB, ⌘P size preview`
            : "Open advanced UI for PDF (set max MB size, quality, ⌘P size preview)"
          : `Open advanced UI for ${FORMAT_LABEL[fmt.id] ?? fmt.id.toUpperCase()} (quality, metadata, ⌘P size preview)`,
        variables: {
          target_format: fmt.id,
          selected_files: rawJoined,
        },
      },
    };

    if (losslessSupported) {
      mods.cmd = {
        valid: true,
        arg: fmt.id,
        subtitle:
          plans.length === 1
            ? `Convert lossless → ${plans[0].outputFilename}`
            : `Convert ${plans.length} files lossless (${targetExt || "same format"})`,
        variables: {
          target_format: fmt.id,
          lossless: "1",
          selected_files: rawJoined,
        },
      };
    }

    return {
      uid: `convert-${fmt.id}`,
      title,
      subtitle,
      match: `${FORMAT_LABEL[fmt.id] ?? fmt.id} ${extLabel} ${fmt.keywords}`,
      arg: fmt.id,
      valid: !firstBlocking,
      variables: {
        target_format: fmt.id,
        lossless: isLosslessCombine ? "1" : "0",
        selected_files: rawJoined,
      },
      mods,
    };
  });

  const helpItem: AlfredFilterItem = {
    uid: "convert-help",
    title: "Shortcuts & Help (?)",
    subtitle: "↩︎ Convert · ⌘↩ Lossless · ⌥↩ Advanced UI (quality, metadata, ⌘P size)",
    match: "? help shortcuts keys modifiers",
    arg: "",
    valid: false,
  };

  return [...formatItems, helpItem];
}

export async function main(argv: readonly string[]): Promise<number> {
  const rawArgs =
    argv.length > 0
      ? argv
      : process.env.selected_files
        ? [process.env.selected_files]
        : [];
  const items = await buildFilterItems(rawArgs);
  process.stdout.write(JSON.stringify({ items }));
  return 0;
}

if (isMainModule(import.meta.url)) {
  try {
    process.exitCode = await main(process.argv.slice(2));
  } catch (error) {
    process.stdout.write(JSON.stringify({ items: [{ title: "Convert failed", subtitle: failureMessage(error), valid: false }] }));
  }
}
