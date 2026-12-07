/** Fast image, video, and PDF metadata probing using macOS built-ins, header checks, and ffprobe. */

import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AvailableTools } from "./tools.ts";

export type MediaKind = "image" | "video" | "pdf";

export interface MediaInfo {
  readonly path: string;
  readonly filename: string;
  readonly sizeBytes: number;
  readonly ext: string;
  readonly formatName: string;
  readonly mediaKind: MediaKind;
  readonly width: number | null;
  readonly height: number | null;
  readonly pageCount?: number | null;
  readonly durationSec: number | null;
  readonly hasAudio: boolean;
  readonly hasAlpha: boolean;
  readonly isAnimated: boolean;
  readonly iccProfile: string | null;
  readonly error: string | null;
}

export type ImageInfo = MediaInfo;

export const VIDEO_FORMATS: ReadonlySet<string> = new Set([
  "mp4",
  "mov",
  "webm",
  "mkv",
  "avi",
  "flv",
  "ts",
  "ogv",
  "3gp",
]);

export const EXT_TO_FORMAT: Readonly<Record<string, string>> = {
  jpg: "jpeg",
  jpeg: "jpeg",
  jpe: "jpeg",
  png: "png",
  webp: "webp",
  avif: "avif",
  heic: "heic",
  heif: "heic",
  gif: "gif",
  tif: "tiff",
  tiff: "tiff",
  bmp: "bmp",
  psd: "psd",
  jp2: "jp2",
  tga: "tga",
  ico: "ico",
  icns: "icns",
  svg: "svg",
  pdf: "pdf",
  mp4: "mp4",
  m4v: "mp4",
  mov: "mov",
  qt: "mov",
  webm: "webm",
  mkv: "mkv",
  avi: "avi",
  flv: "flv",
  ts: "ts",
  mts: "ts",
  m2ts: "ts",
  ogv: "ogv",
  "3gp": "3gp",
};

export function normalizeFormat(extOrFmt: string): string {
  const key = extOrFmt.toLowerCase().replace(/^\.+/, "");
  return EXT_TO_FORMAT[key] ?? key;
}

export function isVideoFormat(fmt: string): boolean {
  return VIDEO_FORMATS.has(normalizeFormat(fmt));
}

export function isPdfFormat(fmt: string): boolean {
  return normalizeFormat(fmt) === "pdf";
}

function readPrefixBytes(filePath: string, maxBytes: number): Buffer | null {
  let fd: number | null = null;
  try {
    fd = fs.openSync(filePath, "r");
    const buf = Buffer.allocUnsafe(maxBytes);
    const bytesRead = fs.readSync(fd, buf, 0, maxBytes, 0);
    return buf.subarray(0, bytesRead);
  } catch {
    return null;
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        // ignore close errors
      }
    }
  }
}

function readGifBytes(fd: number, offset: number, length: number, fileSize: number): Buffer | null {
  if (offset < 0 || offset + length > fileSize) return null;
  const data = Buffer.allocUnsafe(length);
  let bytesRead = 0;
  while (bytesRead < length) {
    const count = fs.readSync(fd, data, bytesRead, length - bytesRead, offset + bytesRead);
    if (count === 0) return null;
    bytesRead += count;
  }
  return data;
}

function skipGifSubBlocks(fd: number, offset: number, fileSize: number): number | null {
  let payloadRemaining = 0;
  while (offset < fileSize) {
    // Keep memory bounded while scanning arbitrarily large image-data blocks.
    const data = readGifBytes(fd, offset, Math.min(64 * 1024, fileSize - offset), fileSize);
    if (!data) return null;
    let pos = 0;
    while (pos < data.length) {
      if (payloadRemaining > 0) {
        const skipped = Math.min(payloadRemaining, data.length - pos);
        payloadRemaining -= skipped;
        pos += skipped;
        continue;
      }
      const blockSize = data[pos++];
      if (blockSize === 0) return offset + pos;
      const skipped = Math.min(blockSize, data.length - pos);
      payloadRemaining = blockSize - skipped;
      pos += skipped;
    }
    offset += data.length;
  }
  return null;
}

function closeGifFile(fd: number): void {
  try {
    fs.closeSync(fd);
  } catch {
    // ignore close errors
  }
}

function isAnimatedGif(filePath: string): boolean | null {
  let fd: number | null = null;
  try {
    fd = fs.openSync(filePath, "r");
    const fileSize = fs.fstatSync(fd).size;
    const header = readGifBytes(fd, 0, 13, fileSize);
    if (!header) return false;
    const sig = header.subarray(0, 6).toString("ascii");
    if (sig !== "GIF87a" && sig !== "GIF89a") return false;

    let pos = 13;
    const packed = header[10];
    if (packed & 0x80) {
      pos += 3 * (1 << ((packed & 0x07) + 1));
    }
    let frames = 0;
    while (pos < fileSize) {
      const blockData = readGifBytes(fd, pos, 1, fileSize);
      if (!blockData) break;
      const block = blockData[0];
      pos += 1;
      if (block === 0x2c) {
        frames++;
        if (frames > 1) return true;
        const descriptor = readGifBytes(fd, pos, 9, fileSize);
        if (!descriptor) break;
        const lctPacked = descriptor[8];
        pos += 9;
        if (lctPacked & 0x80) {
          pos += 3 * (1 << ((lctPacked & 0x07) + 1));
        }
        if (!readGifBytes(fd, pos, 1, fileSize)) break;
        pos += 1; // LZW minimum code size
        const end = skipGifSubBlocks(fd, pos, fileSize);
        if (end === null) break;
        pos = end;
      } else if (block === 0x21) {
        if (!readGifBytes(fd, pos, 1, fileSize)) break;
        pos += 1; // extension label
        const end = skipGifSubBlocks(fd, pos, fileSize);
        if (end === null) break;
        pos = end;
      } else if (block === 0x3b) {
        break;
      } else {
        break;
      }
    }
    return false;
  } catch {
    return null;
  } finally {
    if (fd !== null) closeGifFile(fd);
  }
}

function isAnimatedWebp(filePath: string): boolean | null {
  const header = readPrefixBytes(filePath, 32);
  if (!header) return null;
  if (header.length < 21) return false;
  if (
    header.subarray(0, 4).toString("ascii") === "RIFF" &&
    header.subarray(8, 12).toString("ascii") === "WEBP" &&
    header.subarray(12, 16).toString("ascii") === "VP8X"
  ) {
    return Boolean(header[20] & 0x02);
  }
  return false;
}

function isAnimatedPng(filePath: string): boolean | null {
  let fd: number | null = null;
  try {
    fd = fs.openSync(filePath, "r");
    const sig = Buffer.allocUnsafe(8);
    if (fs.readSync(fd, sig, 0, 8, 0) < 8) return false;
    if (!sig.equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
      return false;
    }
    const hdr = Buffer.allocUnsafe(8);
    let offset = 8;
    while (true) {
      if (fs.readSync(fd, hdr, 0, 8, offset) < 8) return false;
      const length = hdr.readUInt32BE(0);
      const chunkType = hdr.subarray(4, 8).toString("ascii");
      if (chunkType === "acTL") return true;
      if (chunkType === "IDAT" || chunkType === "IEND") return false;
      offset += 8 + length + 4;
    }
  } catch {
    return null;
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        // ignore close errors
      }
    }
  }
}

const SIPS_KEYS = new Set(["format", "pixelWidth", "pixelHeight", "hasAlpha", "profile"]);

function probeWithSips(filePath: string, sipsBin: string): Promise<Record<string, string>> {
  return new Promise((resolve) => {
    execFile(
      sipsBin,
      [
        "-g", "format",
        "-g", "pixelWidth",
        "-g", "pixelHeight",
        "-g", "hasAlpha",
        "-g", "profile",
        filePath,
      ],
      { encoding: "utf8" },
      (err, stdout) => {
        const props: Record<string, string> = {};
        if (err) {
          resolve(props);
          return;
        }
        for (const line of stdout.split(/\r?\n/)) {
          const colon = line.indexOf(":");
          if (colon === -1) continue;
          const key = line.slice(0, colon).trim();
          const val = line.slice(colon + 1).trim();
          if (SIPS_KEYS.has(key)) {
            props[key] = val;
          }
        }
        resolve(props);
      },
    );
  });
}

interface VideoProbeResult {
  readonly width: number | null;
  readonly height: number | null;
  readonly durationSec: number | null;
  readonly hasAudio: boolean;
}

function probeWithFfprobe(filePath: string, ffprobeBin: string): Promise<VideoProbeResult> {
  return new Promise((resolve) => {
    execFile(
      ffprobeBin,
      [
        "-v", "error",
        "-show_entries", "format=duration:stream=codec_type,width,height",
        "-of", "json",
        filePath,
      ],
      { encoding: "utf8" },
      (err, stdout) => {
        if (err || !stdout) {
          resolve({ width: null, height: null, durationSec: null, hasAudio: false });
          return;
        }
        try {
          const parsed = JSON.parse(stdout) as {
            format?: { duration?: string };
            streams?: Array<{ codec_type?: string; width?: number; height?: number }>;
          };
          const streams = parsed.streams ?? [];
          const videoStream = streams.find((s) => s.codec_type === "video");
          const hasAudio = streams.some((s) => s.codec_type === "audio");
          const rawDur = parsed.format?.duration ? Number(parsed.format.duration) : Number.NaN;
          resolve({
            width: typeof videoStream?.width === "number" ? videoStream.width : null,
            height: typeof videoStream?.height === "number" ? videoStream.height : null,
            durationSec: Number.isFinite(rawDur) && rawDur > 0 ? rawDur : null,
            hasAudio,
          });
        } catch {
          resolve({ width: null, height: null, durationSec: null, hasAudio: false });
        }
      },
    );
  });
}

interface PdfProbeResult {
  readonly pageCount: number | null;
  readonly width: number | null;
  readonly height: number | null;
}

function probeWithPdfinfo(filePath: string, pdfinfoBin: string): Promise<PdfProbeResult> {
  return new Promise((resolve) => {
    execFile(pdfinfoBin, [filePath], { encoding: "utf8" }, (err, stdout) => {
      if (err || !stdout) {
        resolve({ pageCount: null, width: null, height: null });
        return;
      }
      let pageCount: number | null = null;
      let width: number | null = null;
      let height: number | null = null;
      for (const line of stdout.split(/\r?\n/)) {
        const pagesMatch = /^Pages:\s+(\d+)/i.exec(line);
        if (pagesMatch) {
          const parsed = Number.parseInt(pagesMatch[1], 10);
          if (parsed > 0) pageCount = parsed;
        }
        const sizeMatch = /^Page size:\s+([\d.]+)\s*x\s*([\d.]+)/i.exec(line);
        if (sizeMatch) {
          const w = Math.round(Number(sizeMatch[1]));
          const h = Math.round(Number(sizeMatch[2]));
          if (w > 0 && h > 0) {
            width = w;
            height = h;
          }
        }
      }
      resolve({ pageCount, width, height });
    });
  });
}

export async function probeMedia(filePath: string, tools: AvailableTools): Promise<MediaInfo> {
  const filename = path.basename(filePath);
  const ext = path.extname(filename).replace(/^\.+/, "").toLowerCase();
  const initialFmt = normalizeFormat(ext);
  const initialKind: MediaKind = isPdfFormat(initialFmt)
    ? "pdf"
    : isVideoFormat(initialFmt)
      ? "video"
      : "image";

  let stat: fs.Stats;
  try {
    stat = fs.statSync(filePath);
  } catch {
    return {
      path: filePath,
      filename,
      sizeBytes: 0,
      ext,
      formatName: initialFmt,
      mediaKind: initialKind,
      width: null,
      height: null,
      durationSec: null,
      hasAudio: false,
      hasAlpha: false,
      isAnimated: false,
      iccProfile: null,
      error: "File not found",
    };
  }

  if (stat.isDirectory()) {
    return {
      path: filePath,
      filename,
      sizeBytes: 0,
      ext,
      formatName: "",
      mediaKind: "image",
      width: null,
      height: null,
      durationSec: null,
      hasAudio: false,
      hasAlpha: false,
      isAnimated: false,
      iccProfile: null,
      error: "Folders are not supported",
    };
  }

  if (initialKind === "pdf") {
    const pdfMeta = tools.pdfinfo
      ? await probeWithPdfinfo(filePath, tools.pdfinfo)
      : { pageCount: null, width: null, height: null };
    return {
      path: filePath,
      filename,
      sizeBytes: stat.size,
      ext,
      formatName: "pdf",
      mediaKind: "pdf",
      width: pdfMeta.width,
      height: pdfMeta.height,
      pageCount: pdfMeta.pageCount,
      durationSec: null,
      hasAudio: false,
      hasAlpha: false,
      isAnimated: false,
      iccProfile: null,
      error: null,
    };
  }

  if (initialKind === "video") {
    const videoMeta = tools.ffprobe
      ? await probeWithFfprobe(filePath, tools.ffprobe)
      : { width: null, height: null, durationSec: null, hasAudio: false };
    return {
      path: filePath,
      filename,
      sizeBytes: stat.size,
      ext,
      formatName: initialFmt,
      mediaKind: "video",
      width: videoMeta.width,
      height: videoMeta.height,
      durationSec: videoMeta.durationSec,
      hasAudio: videoMeta.hasAudio,
      hasAlpha: false,
      isAnimated: true,
      iccProfile: null,
      error: null,
    };
  }

  let fmt = initialFmt;
  let width: number | null = null;
  let height: number | null = null;
  let hasAlpha = false;
  let iccProfile: string | null = null;

  if (tools.sips && fmt !== "svg") {
    const props = await probeWithSips(filePath, tools.sips);
    if (props.format) {
      fmt = normalizeFormat(props.format);
    }
    if (props.pixelWidth && /^\d+$/.test(props.pixelWidth)) {
      width = Number.parseInt(props.pixelWidth, 10);
    }
    if (props.pixelHeight && /^\d+$/.test(props.pixelHeight)) {
      height = Number.parseInt(props.pixelHeight, 10);
    }
    hasAlpha = (props.hasAlpha ?? "").toLowerCase() === "yes";
    const prof = props.profile;
    if (prof && prof.toLowerCase() !== "<nil>") {
      iccProfile = prof;
    }
  }

  // null marks a probe read failure; false means the readable input was not identified as animated.
  let animationProbe: boolean | null = false;
  if (fmt === "gif") {
    animationProbe = isAnimatedGif(filePath);
  } else if (fmt === "webp") {
    animationProbe = isAnimatedWebp(filePath);
  } else if (fmt === "png") {
    animationProbe = isAnimatedPng(filePath);
  }

  return {
    path: filePath,
    filename,
    sizeBytes: stat.size,
    ext,
    formatName: fmt,
    mediaKind: "image",
    width,
    height,
    durationSec: null,
    hasAudio: false,
    hasAlpha,
    isAnimated: animationProbe === true,
    iccProfile,
    error: animationProbe === null ? "Unable to read file" : null,
  };
}

export const probeImage = probeMedia;

export async function mapPool<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  if (items.length === 0) return [];
  const results = new Array<R>(items.length);
  let nextIndex = 0;
  const limit = Math.max(1, Math.min(concurrency, items.length));

  async function runWorker(): Promise<void> {
    while (true) {
      const idx = nextIndex++;
      if (idx >= items.length) return;
      results[idx] = await worker(items[idx], idx);
    }
  }

  await Promise.all(Array.from({ length: limit }, () => runWorker()));
  return results;
}

export function probeMediaBatch(
  paths: readonly string[],
  tools: AvailableTools,
  maxWorkers?: number,
): Promise<MediaInfo[]> {
  const workers = maxWorkers ?? Math.min(paths.length || 1, os.availableParallelism() || 4, 8);
  return mapPool(paths, workers, (p) => probeMedia(p, tools));
}

export const probeImages = probeMediaBatch;
