/** Tool discovery and missing-dependency guidance for Media Tools (Image & Video) workflow. */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** True when the current ESM module is the CLI entrypoint, even through spaces or symlinks. */
export function isMainModule(metaUrl: string): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  const selfPath = fileURLToPath(metaUrl);
  try {
    return fs.realpathSync(selfPath) === fs.realpathSync(entry);
  } catch {
    return path.resolve(selfPath) === path.resolve(entry);
  }
}

export const SEARCH_PATHS: readonly string[] = [
  "/opt/homebrew/bin",
  "/usr/local/bin",
  "/usr/bin",
  "/bin",
];

export const FFMPEG_FALLBACK_PATHS: readonly string[] = [
  "/opt/homebrew/opt/ffmpeg-full/bin",
  "/usr/local/opt/ffmpeg-full/bin",
];

export interface ToolSearchOptions {
  readonly envPath?: string;
  readonly searchPaths?: readonly string[];
  readonly ffmpegFallbackPaths?: readonly string[];
}

export const INSTALL_HINTS: Readonly<Record<string, string>> = {
  cwebp: "brew install webp",
  dwebp: "brew install webp",
  gif2webp: "brew install webp",
  webpmux: "brew install webp",
  magick: "brew install imagemagick",
  oxipng: "brew install oxipng",
  pngquant: "brew install pngquant",
  ffmpeg: "brew install ffmpeg (or brew install ffmpeg-full)",
  ffprobe: "brew install ffmpeg (or brew install ffmpeg-full)",
  gs: "brew install ghostscript",
  qpdf: "brew install qpdf",
  pdftoppm: "brew install poppler",
  pdfinfo: "brew install poppler",
  pdfimages: "brew install poppler",
  pdfunite: "brew install poppler",
};

export interface AvailableTools {
  readonly sips: string | null;
  readonly cwebp: string | null;
  readonly dwebp: string | null;
  readonly gif2webp: string | null;
  readonly webpmux: string | null;
  readonly magick: string | null;
  readonly oxipng: string | null;
  readonly pngquant: string | null;
  readonly ffmpeg: string | null;
  readonly ffprobe: string | null;
  readonly gs: string | null;
  readonly qpdf: string | null;
  readonly pdftoppm: string | null;
  readonly pdfinfo: string | null;
  readonly pdfimages: string | null;
  readonly pdfunite: string | null;
}

export function missingHint(name: string): string {
  const cmd = INSTALL_HINTS[name];
  if (cmd) {
    return `Missing '${name}'. Install with: ${cmd}`;
  }
  return `Missing required tool '${name}'.`;
}

export function checkToolRequirement(
  mediaKind: "image" | "video" | "pdf",
  sourceFmt: string,
  targetFmt: string,
  isAnimated: boolean,
  tools: AvailableTools,
  isOptimize = false,
): readonly [string | null, string | null] {
  if (mediaKind === "pdf") {
    if (isOptimize) {
      if (!tools.gs && !tools.qpdf) {
        return [`PDF optimization requires Ghostscript. ${missingHint("gs")}`, null];
      }
      if (!tools.gs && tools.qpdf) {
        return [
          null,
          "Using qpdf for lossless PDF compression. Install Ghostscript (brew install ghostscript) for stronger PDF optimization.",
        ];
      }
      return [null, null];
    }

    if (!tools.pdftoppm && !tools.gs && !tools.magick) {
      return [`Converting PDF pages requires poppler or Ghostscript. ${missingHint("pdftoppm")}`, null];
    }

    if (targetFmt === "pdf") {
      if (!tools.magick && !tools.sips) {
        return ["Neither sips nor ImageMagick is available.", null];
      }
      if (!tools.magick && tools.sips) {
        return [
          null,
          "Using macOS sips for PDF. Install ImageMagick (brew install imagemagick) for tighter MB sizing.",
        ];
      }
      return [null, null];
    }

    if (targetFmt === "png") {
      return [null, null];
    }
    return checkToolRequirement("image", "png", targetFmt, false, tools, false);
  }

  if (mediaKind === "video") {
    if (!tools.ffmpeg) {
      return [`Video conversion requires ffmpeg. ${missingHint("ffmpeg")}`, null];
    }
    return [null, null];
  }

  if (sourceFmt === "svg" && !tools.magick) {
    return [`Converting SVG requires ImageMagick. ${missingHint("magick")}`, null];
  }

  if (targetFmt === "webp") {
    if (isAnimated && sourceFmt === "gif") {
      if (!tools.gif2webp && !tools.magick) {
        return [`Animated GIF → WebP requires gif2webp. ${missingHint("gif2webp")}`, null];
      }
    } else if (!tools.cwebp && !tools.magick) {
      return [`WebP encoding is not built into macOS. ${missingHint("cwebp")}`, null];
    }
  }

  if (sourceFmt === "webp" && targetFmt !== "webp") {
    if (isAnimated && !tools.magick) {
      return [`Animated WebP conversion requires ImageMagick. ${missingHint("magick")}`, null];
    }
    if (!tools.sips && !tools.dwebp && !tools.magick) {
      return [`WebP decoding requires sips or dwebp. ${missingHint("dwebp")}`, null];
    }
  }

  if (targetFmt === "png" && sourceFmt === "png") {
    if (!tools.oxipng && !tools.magick) {
      return [
        null,
        "macOS built-ins cannot optimize PNGs effectively. Install oxipng (brew install oxipng) for strong lossless PNG compression.",
      ];
    }
    if (!tools.oxipng && tools.magick) {
      return [
        null,
        "Using ImageMagick for PNG compression (modest savings). For stronger lossless PNG optimization: brew install oxipng",
      ];
    }
  }

  if (targetFmt === "pdf" && !tools.magick && tools.sips) {
    return [
      null,
      "Using macOS sips for PDF. Install ImageMagick (brew install imagemagick) for auto-orientation, white alpha flattening, and tighter MB sizing.",
    ];
  }

  if (targetFmt !== "webp" && !tools.sips && !tools.magick) {
    return ["Neither sips nor ImageMagick is available.", null];
  }

  return [null, null];
}

function isExecutableFile(candidate: string): boolean {
  try {
    const stat = fs.statSync(candidate);
    if (!stat.isFile()) return false;
    fs.accessSync(candidate, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export function findExecutable(
  name: string,
  extraPaths: readonly string[] = SEARCH_PATHS,
  envPath: string = process.env.PATH ?? "",
): string | null {
  const envDirs = envPath.split(path.delimiter).filter(Boolean);
  for (const dir of [...envDirs, ...extraPaths]) {
    const candidate = path.join(dir, name);
    if (isExecutableFile(candidate)) {
      return candidate;
    }
  }
  return null;
}

export function detectTools(options: ToolSearchOptions = {}): AvailableTools {
  const envPath = options.envPath ?? process.env.PATH ?? "";
  const searchPaths = options.searchPaths ?? SEARCH_PATHS;
  const ffmpegPaths = [...searchPaths, ...(options.ffmpegFallbackPaths ?? FFMPEG_FALLBACK_PATHS)];
  const find = (name: string) => findExecutable(name, searchPaths, envPath);
  return {
    sips: find("sips"),
    cwebp: find("cwebp"),
    dwebp: find("dwebp"),
    gif2webp: find("gif2webp"),
    webpmux: find("webpmux"),
    magick: find("magick"),
    oxipng: find("oxipng"),
    pngquant: find("pngquant"),
    ffmpeg: findExecutable("ffmpeg", ffmpegPaths, envPath),
    ffprobe: findExecutable("ffprobe", ffmpegPaths, envPath),
    gs: find("gs"),
    qpdf: find("qpdf"),
    pdftoppm: find("pdftoppm"),
    pdfinfo: find("pdfinfo"),
    pdfimages: find("pdfimages"),
    pdfunite: find("pdfunite"),
  };
}
