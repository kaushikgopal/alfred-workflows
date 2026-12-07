#!/usr/bin/env node
/** Raycast sips-style searchable format picker Script Filter for 'Convert'. */

import fs from "node:fs";
import {
  ALWAYS_LOSSLESS,
  DEFAULT_QUALITY,
  FORMAT_EXT,
  FORMAT_LABEL,
  IMAGE_TARGET_FORMATS,
  LOSSLESS_CAPABLE,
  VIDEO_TARGET_FORMATS,
  formatBytes,
  planBatch,
  type OperationConfig,
} from "../lib/planner.ts";
import { probeMediaBatch, type MediaInfo } from "../lib/probe.ts";
import { detectTools, isMainModule, type AvailableTools } from "../lib/tools.ts";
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
  readonly extLabel: string;
  readonly keywords: string;
  readonly summary: string;
}

const IMAGE_FORMATS: readonly FormatMeta[] = [
  { id: "webp", extLabel: ".webp", keywords: "webp web image modern", summary: "Modern web image" },
  { id: "jpeg", extLabel: ".jpg", keywords: "jpeg jpg photo", summary: "Universal photo format" },
  { id: "png", extLabel: ".png", keywords: "png lossless alpha transparent", summary: "Lossless with alpha" },
  { id: "pdf", extLabel: ".pdf", keywords: "pdf document merge combine pages", summary: "Combine into PDF" },
  { id: "avif", extLabel: ".avif", keywords: "avif modern small", summary: "High-efficiency modern image" },
  { id: "heic", extLabel: ".heic", keywords: "heic heif apple", summary: "Apple high-efficiency image" },
  { id: "gif", extLabel: ".gif", keywords: "gif animated", summary: "GIF image / animation" },
  { id: "tiff", extLabel: ".tiff", keywords: "tiff tif print lossless", summary: "Lossless archival / print" },
];

const VIDEO_FORMATS: readonly FormatMeta[] = [
  { id: "webm", extLabel: ".webm", keywords: "webm vp9 opus video web", summary: "VP9 + Opus web video" },
  { id: "gif", extLabel: ".gif", keywords: "gif animated loop", summary: "High-quality 15fps palette GIF" },
  { id: "mp4", extLabel: ".mp4", keywords: "mp4 h264 video", summary: "H.264 + AAC universal video" },
  { id: "webp", extLabel: ".webp", keywords: "webp animated video", summary: "Animated WebP (15fps)" },
  { id: "mov", extLabel: ".mov", keywords: "mov quicktime apple video", summary: "QuickTime H.264 + AAC" },
];

const PDF_FORMATS: readonly FormatMeta[] = [
  { id: "pdf", extLabel: ".pdf", keywords: "pdf smaller compress shrink max mb", summary: "Smaller PDF (re-encode pages)" },
  { id: "png", extLabel: ".png", keywords: "png pages images lossless", summary: "PNG image per page" },
  { id: "jpeg", extLabel: ".jpg", keywords: "jpeg jpg pages images photo", summary: "JPEG image per page" },
  { id: "webp", extLabel: ".webp", keywords: "webp pages images web", summary: "WebP image per page" },
  { id: "avif", extLabel: ".avif", keywords: "avif pages images", summary: "AVIF image per page" },
  { id: "heic", extLabel: ".heic", keywords: "heic heif pages images", summary: "HEIC image per page" },
  { id: "tiff", extLabel: ".tiff", keywords: "tiff tif pages images", summary: "TIFF image per page" },
];

const MIXED_FORMATS: readonly FormatMeta[] = [
  { id: "webp", extLabel: ".webp", keywords: "webp web", summary: "WebP (still & animated)" },
  { id: "gif", extLabel: ".gif", keywords: "gif animated", summary: "GIF" },
];

const OPTIMIZE_META: FormatMeta = {
  id: "optimize",
  extLabel: "same format",
  keywords: "optimize compress shrink smaller same original",
  summary: "Keep original format & compress",
};

export function selectCandidateFormats(items: readonly MediaInfo[]): readonly FormatMeta[] {
  const valid = items.filter((item) => !item.error);
  const hasVideo = valid.some((item) => item.mediaKind === "video");
  const hasImage = valid.some((item) => item.mediaKind === "image");
  const hasPdf = valid.some((item) => item.mediaKind === "pdf");

  if (hasPdf && !hasImage && !hasVideo) {
    return [...PDF_FORMATS, OPTIMIZE_META];
  }
  if (hasPdf && hasImage && !hasVideo) {
    return [
      PDF_FORMATS[0],
      ...IMAGE_FORMATS.filter((f) => f.id !== "pdf" && f.id !== "gif"),
      OPTIMIZE_META,
    ];
  }
  if (hasVideo && !hasImage && !hasPdf) {
    return [...VIDEO_FORMATS, OPTIMIZE_META];
  }
  if (hasImage && !hasVideo && !hasPdf) {
    return [...IMAGE_FORMATS, OPTIMIZE_META];
  }
  if (hasVideo && hasPdf) {
    return [MIXED_FORMATS[0], OPTIMIZE_META];
  }
  if (hasImage && hasVideo) {
    return [...MIXED_FORMATS, OPTIMIZE_META];
  }
  return [...IMAGE_FORMATS, ...VIDEO_FORMATS.filter((f) => !IMAGE_TARGET_FORMATS.has(f.id)), OPTIMIZE_META];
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
  const candidates = selectCandidateFormats(items);
  const totalBytes = validItems.reduce((acc, item) => acc + item.sizeBytes, 0);

  const formatItems = candidates.map((fmt) => {
    const isOptimize = fmt.id === "optimize";
    const config: OperationConfig = {
      mode: isOptimize ? "optimize" : "convert",
      targetFormat: fmt.id,
      quality: null,
      lossless: false,
      keepExif: true,
      skipIfLarger: isOptimize,
    };
    const plans = planBatch(items, config, tools, fs.existsSync);
    const firstBlocking = plans.find((p) => p.blockingError)?.blockingError ?? null;
    const firstWarning = plans.find((p) => p.warnings.length > 0)?.warnings[0] ?? null;

    const isPdf = fmt.id === "pdf";
    const title = isOptimize
      ? pdfOnly
        ? "Optimize PDF (Best Effort)"
        : "Optimize (Keep Original Format)"
      : isPdf
        ? pdfOnly
          ? plans.length > 1
            ? "Combine into Smaller PDF (.pdf)"
            : "Convert to Smaller PDF (.pdf)"
          : plans.length > 1
            ? "Combine into PDF (.pdf)"
            : `Convert to ${FORMAT_LABEL[fmt.id] ?? fmt.id.toUpperCase()} (${fmt.extLabel})`
        : pdfOnly
          ? `Convert Pages to ${FORMAT_LABEL[fmt.id] ?? fmt.id.toUpperCase()} (${fmt.extLabel})`
          : `Convert to ${FORMAT_LABEL[fmt.id] ?? fmt.id.toUpperCase()} (${fmt.extLabel})`;

    let subtitle: string;
    if (firstBlocking) {
      subtitle = `✗ ${firstBlocking}`;
    } else if (isPdf) {
      const pdfName = plans.find((p) => !p.blockingError)?.outputFilename ?? "output.pdf";
      const totalPages = plans
        .filter((p) => !p.blockingError)
        .reduce((sum, p) => sum + (p.source.mediaKind === "pdf" ? (p.source.pageCount ?? 1) : 1), 0);
      const pageWord = totalPages === 1 ? "page" : "pages";
      const preview =
        plans.length === 1
          ? plans[0].source.mediaKind === "pdf" && plans[0].source.pageCount
            ? `${plans[0].source.filename} (${plans[0].source.pageCount} ${pageWord}) → ${pdfName}`
            : `${plans[0].source.filename} → ${pdfName}`
          : `${plans.length} ${pdfOnly ? "PDFs" : "files"} (${formatBytes(totalBytes)}) → ${pdfName} (${totalPages} ${pageWord})`;
      const pdfNote = `q=${DEFAULT_QUALITY.pdf} · ⌥↩ Set max MB size`;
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
        : ALWAYS_LOSSLESS.has(fmt.id)
          ? `${fmt.summary} · Lossless`
          : `${fmt.summary} · q=${DEFAULT_QUALITY[fmt.id] ?? 85}`;
      subtitle = firstWarning
        ? `${preview} · ⚠ ${firstWarning}`
        : `${preview} · ${qualityNote}`;
    }

    const losslessSupported = !firstBlocking && (LOSSLESS_CAPABLE.has(fmt.id) || isOptimize);
    const targetExt = fmt.id in FORMAT_EXT ? `.${FORMAT_EXT[fmt.id]}` : "";
    const mods: AlfredFilterItem["mods"] = {
      alt: {
        valid: true,
        arg: `format:${fmt.id}\t${rawJoined}`,
        subtitle: isPdf
          ? "Open advanced UI for PDF (set max MB size, quality, ⌘P size preview)"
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
      match: `${FORMAT_LABEL[fmt.id] ?? fmt.id} ${fmt.extLabel} ${fmt.keywords}`,
      arg: fmt.id,
      valid: !firstBlocking,
      variables: {
        target_format: fmt.id,
        lossless: "0",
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
  process.exitCode = await main(process.argv.slice(2));
}
