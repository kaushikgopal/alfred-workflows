import type { MediaKind } from "./media_model.ts";

export const FORMAT_EXT: Readonly<Record<string, string>> = {
  webp: "webp",
  jpeg: "jpg",
  png: "png",
  avif: "avif",
  heic: "heic",
  tiff: "tiff",
  gif: "gif",
  pdf: "pdf",
  webm: "webm",
  mp4: "mp4",
  mov: "mov",
  mkv: "mkv",
};

export const IMAGE_TARGET_FORMATS: ReadonlySet<string> = new Set([
  "webp",
  "jpeg",
  "png",
  "avif",
  "heic",
  "tiff",
  "gif",
  "pdf",
]);
export const VIDEO_TARGET_FORMATS: ReadonlySet<string> = new Set([
  "webm",
  "mp4",
  "mov",
  "gif",
  "webp",
]);
export const PDF_TARGET_FORMATS: ReadonlySet<string> = new Set([
  "pdf",
  "png",
  "jpeg",
  "webp",
  "avif",
  "heic",
  "tiff",
]);

const TARGET_FORMATS: Readonly<Record<MediaKind, ReadonlySet<string>>> = {
  image: IMAGE_TARGET_FORMATS,
  video: VIDEO_TARGET_FORMATS,
  pdf: PDF_TARGET_FORMATS,
};

export function isFormatAllowedForSelection(format: string, mediaKinds: ReadonlySet<MediaKind>): boolean {
  if (format === "optimize" || mediaKinds.size === 0) return true;
  if (mediaKinds.has("pdf") && mediaKinds.has("video")) return format === "webp";

  for (const mediaKind of mediaKinds) {
    if (!TARGET_FORMATS[mediaKind].has(format)) return false;
  }
  return true;
}

export function outputExtensionLabel(format: string): string {
  const extension = FORMAT_EXT[format];
  return extension === undefined ? "" : `.${extension}`;
}
