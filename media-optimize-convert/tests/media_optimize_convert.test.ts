/** Disposable-fixture test suite for the Media Optimize & Convert Alfred 6 workflow. */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { buildFilterItems } from "../workflow/bin/convert_filter.ts";
import { buildFfmpegArgs, buildGsOptimizeArgs, executeItem } from "../workflow/lib/engine.ts";
import {
  choosePageRenderDpi,
  parsePdfImagePpi,
  renderPdfPagesToPngs,
} from "../workflow/lib/pdf_renderer.ts";
import { atomicMoveNoClobber } from "../workflow/lib/publication.ts";
import {
  buildPdfFromImages,
  buildPdfFromJpegs,
  executePdfBatch,
  parseJpegHeader,
  parseJpegInfo,
  pdfImageFromJpeg,
  pdfImageFromPng,
} from "../workflow/lib/pdf.ts";
import { orientationMatrix } from "../workflow/lib/pdf_writer.ts";
import zlib from "node:zlib";
import {
  computePdfImageBudgetBytes,
  parseMaxSizeMb,
  planBatch as planBatchWithExistsFn,
  formatPdfPagesFilename,
  planPdfPageOutputPath,
  planUniquePath,
  type OperationConfig,
} from "../workflow/lib/planner.ts";
import { mapPool, probeImage, probeMedia, type MediaInfo } from "../workflow/lib/probe.ts";
import {
  buildResponse,
  extractRequestedFormat,
  parseBool,
  parseFileArgs,
  parseFormat,
  parseQuality,
} from "../workflow/bin/ui_bridge.ts";
import {
  FFMPEG_FALLBACK_PATHS,
  detectTools,
  type AvailableTools,
} from "../workflow/lib/tools.ts";

function executionKind(result: {
  readonly kind?: string;
  readonly status?: string;
  readonly outputPath?: string | null;
  readonly outputPaths?: readonly string[];
}): string {
  if (result.kind) return result.kind;
  if (result.status === "error") return "failed";
  if (result.status === "skipped") return "skipped";
  if (result.outputPaths?.length) return "saved-pages";
  return result.outputPath ? "saved" : "measured";
}

function validMaxSizeMb(value: string) {
  const parsed = parseMaxSizeMb(value);
  assert.ok(parsed, `Expected valid max size: ${value}`);
  return parsed;
}

function planBatch(
  items: readonly MediaInfo[],
  config: OperationConfig,
  tools: AvailableTools,
  existsFn: (candidate: string) => boolean = fs.existsSync,
) {
  return planBatchWithExistsFn(items, config, tools, existsFn);
}

const TESTS_DIR = path.dirname(fileURLToPath(import.meta.url));
const WORKFLOW_DIR = path.resolve(TESTS_DIR, "..", "workflow");

interface Fixtures {
  readonly png: string;
  readonly jpg: string;
  readonly gif: string;
  readonly largeGif: string;
  readonly largeStaticGif: string;
  readonly staticGif: string;
}

function createFixtures(tmpDir: string): Fixtures {
  const swiftCode = String.raw`
import Foundation
import ImageIO
import CoreGraphics

let dir = CommandLine.arguments[1]
let p3 = CGColorSpace(name: CGColorSpace.displayP3)!

// 1. Display P3 PNG with semi-transparency and high-frequency detail
do {
    let w = 256, h = 256
    let ctx = CGContext(data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: 0, space: p3, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
    for y in stride(from: 0, to: h, by: 2) {
        for x in stride(from: 0, to: w, by: 2) {
            let r = CGFloat((x * 37 + y * 13) % 256) / 255.0
            let g = CGFloat((x * 17 + y * 53) % 256) / 255.0
            let b = CGFloat((x * 71 + y * 29) % 256) / 255.0
            ctx.setFillColor(red: r, green: g, blue: b, alpha: x < 40 ? 0.4 : 1.0)
            ctx.fill(CGRect(x: x, y: y, width: 2, height: 2))
        }
    }
    let img = ctx.makeImage()!
    let url = URL(fileURLWithPath: dir + "/alpha-p3.png")
    let dest = CGImageDestinationCreateWithURL(url as CFURL, "public.png" as CFString, 1, nil)!
    CGImageDestinationAddImage(dest, img, nil)
    CGImageDestinationFinalize(dest)
}

// 2. High-quality JPEG (q=1.0) with EXIF orientation 6 and special characters in filename
do {
    let w = 320, h = 180
    let ctx = CGContext(data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: 0, space: p3, bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)!
    for y in stride(from: 0, to: h, by: 4) {
        for x in stride(from: 0, to: w, by: 4) {
            let r = CGFloat((x * 11 + y * 23) % 256) / 255.0
            let g = CGFloat((x * 41 + y * 7) % 256) / 255.0
            let b = CGFloat((x * 19 + y * 61) % 256) / 255.0
            ctx.setFillColor(red: r, green: g, blue: b, alpha: 1.0)
            ctx.fill(CGRect(x: x, y: y, width: 4, height: 4))
        }
    }
    let img = ctx.makeImage()!
    let url = URL(fileURLWithPath: dir + "/My Photo (2026) 'café' $1.jpg")
    let dest = CGImageDestinationCreateWithURL(url as CFURL, "public.jpeg" as CFString, 1, nil)!
    CGImageDestinationAddImage(dest, img, [
        kCGImagePropertyOrientation: 6,
        kCGImageDestinationLossyCompressionQuality: 1.0
    ] as CFDictionary)
    CGImageDestinationFinalize(dest)
}

// 3. 2-frame animated GIF
do {
    let w = 64, h = 64
    let cs = CGColorSpaceCreateDeviceRGB()
    let url = URL(fileURLWithPath: dir + "/anim.gif")
    let dest = CGImageDestinationCreateWithURL(url as CFURL, "com.compuserve.gif" as CFString, 2, [
        kCGImagePropertyGIFDictionary: [kCGImagePropertyGIFLoopCount: 0]
    ] as CFDictionary)!
    for i in 0..<2 {
        let ctx = CGContext(data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: 0, space: cs, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
        ctx.setFillColor(red: i == 0 ? 1.0 : 0.1, green: 0.3, blue: i == 0 ? 0.1 : 1.0, alpha: 1.0)
        ctx.fill(CGRect(x: 0, y: 0, width: w, height: h))
        CGImageDestinationAddImage(dest, ctx.makeImage()!, [
            kCGImagePropertyGIFDictionary: [kCGImagePropertyGIFDelayTime: 0.2]
        ] as CFDictionary)
    }
    CGImageDestinationFinalize(dest)
}

// 4. Two-frame GIF whose first frame's encoded data exceeds 512 KiB
do {
    let width = 1200, height = 1200
    var state: UInt32 = 0x12345678
    var pixels = [UInt8](repeating: 0, count: width * height * 4)
    for pixel in 0..<(width * height) {
        state = state &* 1664525 &+ 1013904223
        pixels[pixel * 4] = UInt8(truncatingIfNeeded: state >> 24)
        state = state &* 1664525 &+ 1013904223
        pixels[pixel * 4 + 1] = UInt8(truncatingIfNeeded: state >> 24)
        state = state &* 1664525 &+ 1013904223
        pixels[pixel * 4 + 2] = UInt8(truncatingIfNeeded: state >> 24)
        pixels[pixel * 4 + 3] = 255
    }
    let provider = CGDataProvider(data: Data(pixels) as CFData)!
    let noisyFrame = CGImage(
        width: width, height: height, bitsPerComponent: 8, bitsPerPixel: 32, bytesPerRow: width * 4,
        space: CGColorSpaceCreateDeviceRGB(),
        bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.noneSkipLast.rawValue),
        provider: provider, decode: nil, shouldInterpolate: false, intent: .defaultIntent
    )!
    let context = CGContext(data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
    context.setFillColor(red: 0.1, green: 0.8, blue: 0.2, alpha: 1.0)
    context.fill(CGRect(x: 0, y: 0, width: width, height: height))
    let solidFrame = context.makeImage()!
    let url = URL(fileURLWithPath: dir + "/large-anim.gif")
    let dest = CGImageDestinationCreateWithURL(url as CFURL, "com.compuserve.gif" as CFString, 2, [
        kCGImagePropertyGIFDictionary: [kCGImagePropertyGIFLoopCount: 0]
    ] as CFDictionary)!
    CGImageDestinationAddImage(dest, noisyFrame, [kCGImagePropertyGIFDictionary: [kCGImagePropertyGIFDelayTime: 0.2]] as CFDictionary)
    CGImageDestinationAddImage(dest, solidFrame, [kCGImagePropertyGIFDictionary: [kCGImagePropertyGIFDelayTime: 0.2]] as CFDictionary)
    precondition(CGImageDestinationFinalize(dest))
    let source = CGImageSourceCreateWithURL(url as CFURL, nil)!
    precondition(CGImageSourceGetCount(source) == 2)

    let staticURL = URL(fileURLWithPath: dir + "/large-static.gif")
    let staticDest = CGImageDestinationCreateWithURL(staticURL as CFURL, "com.compuserve.gif" as CFString, 1, nil)!
    CGImageDestinationAddImage(staticDest, noisyFrame, nil)
    precondition(CGImageDestinationFinalize(staticDest))
    let staticSource = CGImageSourceCreateWithURL(staticURL as CFURL, nil)!
    precondition(CGImageSourceGetCount(staticSource) == 1)
}

// 5. Single-frame GIF used to pin the unchanged static-image result
do {
    let ctx = CGContext(data: nil, width: 32, height: 32, bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
    ctx.setFillColor(red: 0.2, green: 0.4, blue: 0.8, alpha: 1.0)
    ctx.fill(CGRect(x: 0, y: 0, width: 32, height: 32))
    let url = URL(fileURLWithPath: dir + "/static.gif")
    let dest = CGImageDestinationCreateWithURL(url as CFURL, "com.compuserve.gif" as CFString, 1, nil)!
    CGImageDestinationAddImage(dest, ctx.makeImage()!, nil)
    precondition(CGImageDestinationFinalize(dest))
    let source = CGImageSourceCreateWithURL(url as CFURL, nil)!
    precondition(CGImageSourceGetCount(source) == 1)
}
`;

  execFileSync("swift", ["-", tmpDir], { input: swiftCode, encoding: "utf8" });

  return {
    png: path.join(tmpDir, "alpha-p3.png"),
    jpg: path.join(tmpDir, "My Photo (2026) 'café' $1.jpg"),
    gif: path.join(tmpDir, "anim.gif"),
    largeGif: path.join(tmpDir, "large-anim.gif"),
    largeStaticGif: path.join(tmpDir, "large-static.gif"),
    staticGif: path.join(tmpDir, "static.gif"),
  };
}


function withTempDir<T>(fn: (dir: string) => Promise<T> | T): Promise<T> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "imgtools-case-"));
  return Promise.resolve(fn(dir)).finally(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });
}
function writeExecutable(file: string, script: string): string {
  fs.writeFileSync(file, `#!/bin/sh\nset -eu\n${script}\n`, { mode: 0o755 });
  fs.chmodSync(file, 0o755);
  return file;
}


function createWebpHeader(animated: boolean): Buffer {
  const header = Buffer.alloc(30);
  header.write("RIFF", 0, "ascii");
  header.writeUInt32LE(22, 4);
  header.write("WEBP", 8, "ascii");
  header.write("VP8X", 12, "ascii");
  header.writeUInt32LE(10, 16);
  header[20] = animated ? 0x02 : 0;
  return header;
}

describe("Media Optimize & Convert workflow", () => {
  let tools: AvailableTools;
  let baseTmp: string;
  let fixtures: Fixtures;

  before(() => {
    tools = detectTools();
    baseTmp = fs.mkdtempSync(path.join(os.tmpdir(), "imgtools-suite-"));
    fixtures = createFixtures(baseTmp);
  });

  after(() => {
    fs.rmSync(baseTmp, { recursive: true, force: true });
  });

  it("rejects requested lossless video and never labels video output lossless", async () => {
    await withTempDir(async (d) => {
      const file = path.join(d, "clip.mp4");
      fs.writeFileSync(file, "video");
      const video = await probeMedia(file, tools);
      for (const format of ["mp4", "webm", "mov", "gif", "webp"]) {
        const requested = planBatch([video], { mode: "convert", targetFormat: format, lossless: true }, tools)[0];
        assert.match(requested.blockingError ?? "", /lossless video/i, format);
        const normal = planBatch([video], { mode: "convert", targetFormat: format }, tools)[0];
        assert.notEqual(normal.modeLabel, "Lossless", format);
      }
    });
  });

  it("does not fall back to metadata-preserving sips when stripping fails or is unavailable", async () => {
    await withTempDir(async (d) => {
      const jpg = copyFixture("jpg", d);
      const image = await probeImage(jpg, tools);
      const fakeSips = writeExecutable(path.join(d, "sips"), 'while [ "$1" != "--out" ]; do shift; done; shift; printf leaked > "$1"');
      const failingMagick = writeExecutable(path.join(d, "magick"), 'printf "strip failed" >&2; exit 1');
      const cfg: OperationConfig = { mode: "convert", targetFormat: "tiff", keepExif: false };
      for (const magick of [null, failingMagick]) {
        const testTools = { ...tools, sips: fakeSips, magick };
        const result = await executeItem(planBatch([image], cfg, testTools)[0], cfg, testTools);
        assert.equal(result.kind, "failed");
        assert.equal(fs.existsSync(path.join(d, `${path.parse(jpg).name}.tiff`)), false);
      }
    });
  });

  it("does not embed original metadata in PDF when stripping fails or lossless passthrough is requested", async () => {
    await withTempDir(async (d) => {
      const jpg = copyFixture("jpg", d);
      const image = await probeImage(jpg, tools);
      const fakeSips = writeExecutable(path.join(d, "pdf-sips"), 'src=""; while [ "$#" -gt 0 ]; do if [ -f "$1" ]; then src="$1"; fi; if [ "$1" = "--out" ]; then shift; cp "$src" "$1"; exit; fi; shift; done');
      const failingMagick = writeExecutable(path.join(d, "pdf-magick"), 'printf "strip failed" >&2; exit 1');
      const testTools = { ...tools, sips: fakeSips, magick: failingMagick };
      for (const lossless of [false, true]) {
        const cfg: OperationConfig = { mode: "convert", targetFormat: "pdf", keepExif: false, lossless };
        const result = await executePdfBatch(planBatch([image], cfg, testTools), cfg, testTools);
        assert.equal(result.status, "error");
        assert.equal(result.outputPath, null);
      }
    });
  });

  it("does not show video to GIF as lossless in advanced controls", async () => {
    await withTempDir(async (d) => {
      const video = path.join(d, "clip.mp4");
      fs.writeFileSync(video, "video");
      const response = await buildResponse("init", "gif", "", "0", "1", [video]) as {
        update: { ids: { lossless_check: { checked: boolean } } };
      };
      assert.equal(response.update.ids.lossless_check.checked, false);
    });
  });

  it("disables and unchecks lossless controls for video inputs even when requested", async () => {
    await withTempDir(async (d) => {
      const video = path.join(d, "clip.mp4");
      fs.writeFileSync(video, "video");
      for (const [action, format] of [["init", "webm"], ["init", "optimize"], ["refresh", "mp4"], ["init", "webp"]]) {
        const response = await buildResponse(action, format, "", "1", "1", [video]) as {
          variables: { lossless: string };
          update: { ids: { lossless_check: { enabled: boolean; checked: boolean }; quality_field: { enabled: boolean } } };
        };
        assert.equal(response.variables.lossless, "0", format);
        assert.deepEqual(response.update.ids.lossless_check, { enabled: false, checked: false }, format);
        assert.equal(response.update.ids.quality_field.enabled, true, format);
      }
    });
  });

  it("offers no lossless quick actions or labels for video selections", async () => {
    await withTempDir(async (d) => {
      const video = path.join(d, "clip.mp4");
      const image = copyFixture("png", d);
      fs.writeFileSync(video, "video");
      for (const selection of [[video], [video, image]]) {
        const items = await buildFilterItems(selection, tools);
        for (const item of items.filter((i) => i.uid.startsWith("convert-") && i.uid !== "convert-help")) {
          assert.equal(item.mods?.cmd, undefined, item.uid);
          assert.equal(item.variables?.lossless ?? "0", "0", item.uid);
          assert.doesNotMatch(item.subtitle, /Lossless/, item.uid);
        }
      }
    });
  });

  it("keeps ICC color and removes PNG comments when stripping metadata with ImageMagick", async (t) => {
    if (!tools.magick) return t.skip("ImageMagick unavailable");
    await withTempDir(async (d) => {
      const tagged = path.join(d, "tagged.png");
      execFileSync(tools.magick as string, [fixtures.png, "-profile", "/System/Library/ColorSync/Profiles/Display P3.icc", "-set", "comment", "SECRET-COMMENT", "-set", "Author", "SECRET-AUTHOR", tagged]);
      const image = await probeImage(tagged, tools);
      for (const target of ["png", "tiff", "jpeg"]) {
        const cfg: OperationConfig = { mode: "convert", targetFormat: target, keepExif: false, lossless: false };
        const stripTools = { ...tools, oxipng: null, sips: null };
        const plan = planBatch([image], cfg, stripTools)[0];
        const result = await executeItem(plan, cfg, stripTools);
        assert.equal(result.kind, "saved", target);
        const out = (result as { outputPath: string }).outputPath;
        assert.equal(fs.readFileSync(out).includes("SECRET-"), false, target);
        const props = execFileSync(tools.magick as string, ["identify", "-verbose", out], { encoding: "utf8" });
        assert.doesNotMatch(props, /SECRET-/, target);
        assert.match(props, /Profile-icc: \d+ bytes/, target);
      }
    });
  });

  it("disables automatic metadata copying for video GIF and WebP", () => {
    for (const format of ["gif", "webp", "mp4", "webm"]) {
      const args = buildFfmpegArgs("in.mp4", `out.${format}`, format, null, false, false);
      assert.ok(args.some((arg, i) => arg === "-map_metadata" && args[i + 1] === "-1"), format);
      assert.ok(args.some((arg, i) => arg === "-map_metadata:s" && args[i + 1] === "-1"), format);
    }
  });

  it("parses Alfred Convert selected files across JSON, tab, and fallback inputs", () => {
    const rawArgs = [
      '[" /tmp/a.png ", "", 7, "/tmp/b.png", "/tmp/a.png", "format:PDF"]',
      "\t/tmp/a.png\tformat:webp\t/tmp/c.png\t",
      "",
    ];

    assert.deepEqual(parseFileArgs(rawArgs), ["/tmp/a.png", "/tmp/b.png", "/tmp/c.png"]);
    assert.equal(extractRequestedFormat(rawArgs), "pdf");
    assert.equal(extractRequestedFormat(["/tmp/a.png"]), null);
    assert.deepEqual(
      parseFileArgs(["[not json]", '{"files":[]}']),
      ["[not json]", '{"files":[]}'],
    );
  });

  it("parses Alfred Convert format arguments and defaults", () => {
    assert.equal(parseFormat(""), "webp");
    assert.equal(parseFormat(" JPEG "), "jpeg");
    assert.equal(parseFormat('{"value":"PDF"}'), "pdf");
    assert.equal(parseFormat('{"name":"PDF"}'), '{"name":"pdf"}');
    assert.equal(parseFormat("{broken}"), "{broken}");
  });

  it("parses Alfred Convert boolean settings and defaults", () => {
    assert.equal(parseBool(null, true), true);
    assert.equal(parseBool(undefined, true), true);
    assert.equal(parseBool("", true), true);
    for (const value of ["1", "true", "yes", "on"]) {
      assert.equal(parseBool(value), true);
    }
    for (const value of ["0", "false", "no", "off", "unknown"]) {
      assert.equal(parseBool(value), false);
    }
  });

  function copyFixture(key: keyof Fixtures, destDir: string): string {
    const src = fixtures[key];
    const dst = path.join(destDir, path.basename(src));
    fs.copyFileSync(src, dst);
    return dst;
  }
  it("tries PDF renderers in order and discards partial output", async () => {
    await withTempDir(async (d) => {
      const partialRenderer = writeExecutable(
        path.join(d, "pdftoppm-partial"),
        `printf 'partial page' > "$5-9999.png"
printf 'first renderer failed' >&2
exit 1`,
      );
      const emptyRenderer = writeExecutable(path.join(d, "pdftoppm-empty"), "exit 0");
      const ghostscript = writeExecutable(
        path.join(d, "gs"),
        `for arg in "$@"; do
  case "$arg" in -sOutputFile=*) output=\${arg#-sOutputFile=} ;; esac
done
out_dir=\${output%/page-%04d.png}
printf 'fallback page one' > "$out_dir/page-0001.png"
printf 'fallback page two' > "$out_dir/page-0002.png"`,
      );
      const failedGhostscript = writeExecutable(
        path.join(d, "gs-partial"),
        `for arg in "$@"; do
  case "$arg" in -sOutputFile=*) output=\${arg#-sOutputFile=} ;; esac
done
out_dir=\${output%/page-%04d.png}
printf 'partial Ghostscript page' > "$out_dir/page-9998.png"
printf 'Ghostscript failed' >&2
exit 1`,
      );
      const imageMagick = writeExecutable(
        path.join(d, "magick"),
        `for arg in "$@"; do
  case "$arg" in */page-%04d.png) output="$arg" ;; esac
done
out_dir=\${output%/page-%04d.png}
printf 'ImageMagick fallback page' > "$out_dir/page-0001.png"`,
      );
      const firstRenderer = writeExecutable(
        path.join(d, "pdftoppm-success"),
        `printf 'first renderer page' > "$5-0001.png"`,
      );
      const renderTools = { ...tools, gs: ghostscript, magick: null };
      const [partialFallback, partialError] = await renderPdfPagesToPngs(
        "input.pdf",
        path.join(d, "partial-fallback"),
        { ...renderTools, pdftoppm: partialRenderer },
      );
      assert.equal(partialError, null);
      assert.deepEqual(partialFallback.map((file) => path.basename(file)), ["page-0001.png", "page-0002.png"]);
      assert.deepEqual(
        partialFallback.map((file) => fs.readFileSync(file, "utf8")),
        ["fallback page one", "fallback page two"],
      );
      assert.deepEqual(fs.readdirSync(path.join(d, "partial-fallback")).sort(), ["page-0001.png", "page-0002.png"]);

      const [emptyFallback, emptyError] = await renderPdfPagesToPngs(
        "input.pdf",
        path.join(d, "empty-fallback"),
        { ...renderTools, pdftoppm: emptyRenderer },
      );
      assert.equal(emptyError, null);
      assert.deepEqual(emptyFallback.map((file) => path.basename(file)), ["page-0001.png", "page-0002.png"]);
      assert.deepEqual(
        emptyFallback.map((file) => fs.readFileSync(file, "utf8")),
        ["fallback page one", "fallback page two"],
      );
      const [magickFallback, magickError] = await renderPdfPagesToPngs(
        "input.pdf",
        path.join(d, "magick-fallback"),
        { ...renderTools, pdftoppm: partialRenderer, gs: failedGhostscript, magick: imageMagick },
      );
      assert.equal(magickError, null);
      assert.deepEqual(magickFallback.map((file) => path.basename(file)), ["page-0001.png"]);
      assert.equal(fs.readFileSync(magickFallback[0], "utf8"), "ImageMagick fallback page");
      assert.deepEqual(fs.readdirSync(path.join(d, "magick-fallback")), ["page-0001.png"]);

      const [firstResult, firstError] = await renderPdfPagesToPngs(
        "input.pdf",
        path.join(d, "first-success"),
        { ...renderTools, pdftoppm: firstRenderer, gs: null },
      );
      assert.equal(firstError, null);
      assert.deepEqual(firstResult.map((file) => path.basename(file)), ["page-0001.png"]);
      assert.equal(fs.readFileSync(firstResult[0], "utf8"), "first renderer page");

      const [noRendererFiles, noRendererError] = await renderPdfPagesToPngs(
        "input.pdf",
        path.join(d, "no-renderer"),
        { ...tools, pdftoppm: null, gs: null, magick: null },
      );
      assert.deepEqual(noRendererFiles, []);
      assert.equal(noRendererError, "No PDF renderer available (brew install poppler)");
    });
  });

  it("reports PDF pages saved before a later publication failure", async (t) => {
    await withTempDir(async (d) => {
      const source = path.join(d, "document.pdf");
      fs.writeFileSync(source, "original PDF");
      const renderer = writeExecutable(
        path.join(d, "renderer"),
        `printf 'page one' > "$5-1.png"
printf 'page two' > "$5-2.png"`,
      );
      const pdfTools = { ...tools, pdftoppm: renderer };
      const config: OperationConfig = { mode: "convert", targetFormat: "png", quality: null };
      const image = await probeImage(copyFixture("png", d), tools);
      const pdf = { ...image, path: source, filename: "document.pdf", ext: "pdf", formatName: "pdf", mediaKind: "pdf" as const, pageCount: 2 };
      const plan = planBatch([pdf], config, pdfTools)[0];
      const existing = path.join(d, "document-page-01.png");
      fs.writeFileSync(existing, "existing page");
      const link = fs.linkSync;
      let failPage = "document-page-02.png";
      t.mock.method(fs, "linkSync", (src: fs.PathLike, dst: fs.PathLike) => {
        if (String(dst).endsWith(failPage)) throw new Error("disk full");
        return link(src, dst);
      });
      const result = await executeItem(plan, config, pdfTools);
      const saved = path.join(d, "document-page-01-2.png");
      assert.equal(result.kind, "failed");
      if (result.kind !== "failed") return;
      assert.deepEqual(result.savedPagePaths, [saved]);
      assert.match(result.message, /Partially saved 1 of 2 pages/);
      assert.ok(result.message.includes(saved));
      assert.match(result.message, /disk full/);
      assert.equal(fs.readFileSync(saved, "utf8"), "page one");
      assert.equal(fs.readFileSync(existing, "utf8"), "existing page");
      assert.equal(fs.readFileSync(source, "utf8"), "original PDF");

      failPage = "document-page-01-3.png";
      const firstFailure = await executeItem(plan, config, pdfTools);
      assert.equal(firstFailure.kind, "failed");
      if (firstFailure.kind !== "failed") return;
      assert.equal(firstFailure.savedPagePaths, undefined);
      assert.equal(firstFailure.message, "Could not save page image: disk full");
      assert.equal(fs.readFileSync(saved, "utf8"), "page one");
    });
  });

  it("preserves publication collisions and reports executor save errors while skipping equal-size output", async () => {
    await withTempDir(async (d) => {
      const tempOutput = path.join(d, "encoded.webp");
      const destination = path.join(d, "result.webp");
      fs.writeFileSync(tempOutput, "new output");
      fs.writeFileSync(destination, "existing output");
      assert.equal(atomicMoveNoClobber(tempOutput, destination), path.join(d, "result-2.webp"));
      assert.equal(fs.readFileSync(destination, "utf8"), "existing output");
      assert.equal(fs.readFileSync(path.join(d, "result-2.webp"), "utf8"), "new output");

      const png = copyFixture("png", d);
      const image = await probeImage(png, tools);
      const cwebp = writeExecutable(
        path.join(d, "cwebp"),
        `while [ "$#" -gt 0 ]; do
  if [ "$1" = "-o" ]; then shift; printf 'encoded image' > "$1"; exit 0; fi
  shift
done
exit 2`,
      );
      const webpTools = { ...tools, cwebp, magick: null };
      const webpConfig: OperationConfig = { mode: "convert", targetFormat: "webp", quality: parseQuality("86", "webp") };
      const imagePlan = planBatch([image], webpConfig, webpTools, () => false)[0];
      const badImagePlan = { ...imagePlan, outputPath: path.join(d, "missing", "result.webp") };
      const imageResult = await executeItem(badImagePlan, webpConfig, webpTools);
      assert.equal(executionKind(imageResult), "failed");
      assert.equal("outputPath" in imageResult ? imageResult.outputPath : null, null);
      assert.match(imageResult.message, /^Could not save output: .*ENOENT/);

      const skipCwebp = writeExecutable(
        path.join(d, "cwebp-same-size"),
        `input=""
output=""
while [ "$#" -gt 0 ]; do
  if [ "$1" = "-o" ]; then shift; output="$1";
  elif [ -f "$1" ]; then input="$1"; fi
  shift
done
cp "$input" "$output"`,
      );
      const skipTools = { ...webpTools, cwebp: skipCwebp };
      const skipConfig = { ...webpConfig, skipIfLarger: true };
      const skipPlan = planBatch([image], skipConfig, skipTools, () => false)[0];
      const skipResult = await executeItem(skipPlan, skipConfig, skipTools);
      assert.equal(executionKind(skipResult), "skipped");
      assert.equal("outputPath" in skipResult ? skipResult.outputPath : null, null);
      assert.match(skipResult.message, /^Already optimal/);
      assert.equal(fs.existsSync(skipPlan.outputPath), false);

      const jpeg = path.join(d, "encoder-fixture.jpg");
      fs.copyFileSync(fixtures.jpg, jpeg);
      const sips = writeExecutable(
        path.join(d, "sips"),
        `while [ "$#" -gt 0 ]; do
  if [ "$1" = "--out" ]; then shift; cp '${jpeg}' "$1"; exit 0; fi
  shift
done
exit 2`,
      );
      const pdfTools = { ...tools, sips, magick: null };
      // Keep metadata so sips can encode; this case checks save-error reporting.
      const pdfConfig: OperationConfig = { mode: "convert", targetFormat: "pdf", quality: parseQuality("85", "pdf"), keepExif: true };
      const pdfPlan = planBatch([image], pdfConfig, pdfTools, () => false)[0];
      const badPdfPlan = { ...pdfPlan, outputPath: path.join(d, "missing", "combined.pdf") };
      const pdfResult = await executePdfBatch([badPdfPlan], pdfConfig, pdfTools);
      assert.equal(pdfResult.status, "error");
      assert.equal(pdfResult.outputPath, null);
      assert.match(pdfResult.message, /^Could not save PDF: .*ENOENT/);
    });
  });



  it("workflow plist and ui.json are valid", () => {
    const plistJson = execFileSync(
      "plutil",
      ["-convert", "json", "-o", "-", path.join(WORKFLOW_DIR, "info.plist")],
      { encoding: "utf8" },
    );
    const plist = JSON.parse(plistJson) as {
      bundleid: string;
      objects: Array<{ type: string; config?: { name?: string; filetypes?: string[] } }>;
    };
    assert.equal(plist.bundleid, "kau.sh.alfred.media-optimize-convert");
    const types = new Set(plist.objects.map((o) => o.type));
    assert.ok(types.has("alfred.workflow.trigger.action"));
    assert.ok(types.has("alfred.workflow.input.scriptfilter"));
    assert.ok(types.has("alfred.workflow.userinterface.alfredui"));

    const actions = plist.objects.filter((o) => o.type === "alfred.workflow.trigger.action");
    const actionNames = new Set(actions.map((a) => a.config?.name));
    assert.deepEqual(actionNames, new Set(["Optimize", "Convert"]));
    for (const action of actions) {
      const fts = new Set(action.config?.filetypes ?? []);
      assert.ok(fts.has("+public.image"));
      assert.ok(fts.has("+public.movie"));
      assert.ok(fts.has("+com.adobe.pdf"));
    }

    const ui = JSON.parse(
      fs.readFileSync(path.join(WORKFLOW_DIR, "convert.alfredui", "ui.json"), "utf8"),
    ) as Record<string, unknown>;
    assert.ok("window" in ui);
    assert.ok("variablesconfig" in ui);
  });

  it("plans collision-safe output paths", () => {
    const existing = new Set(["/tmp/a.webp", "/tmp/a-2.webp"]);
    const reserved = new Set<string>();
    const p1 = planUniquePath("/tmp/a.png", "webp", "", reserved, (p) => existing.has(p));
    const p2 = planUniquePath("/tmp/a.jpg", "webp", "", reserved, (p) => existing.has(p));
    assert.equal(p1, "/tmp/a-3.webp");
    assert.equal(p2, "/tmp/a-4.webp");
  });

  it("uses one normalized extension for PDF page previews and output paths", () => {
    const sourcePath = "/tmp/presentation.pdf";
    const targetExt = ".PNG";
    const preview = formatPdfPagesFilename(sourcePath, 1, targetExt);
    const outputPath = planPdfPageOutputPath(sourcePath, 1, 1, targetExt, new Set(), () => false);
    assert.equal(preview, "presentation.png");
    assert.equal(path.basename(outputPath), preview);

    assert.equal(
      formatPdfPagesFilename(sourcePath, 2, targetExt),
      "presentation-page-01..02.png",
    );
    assert.equal(
      planPdfPageOutputPath(sourcePath, 1, 2, targetExt, new Set(), () => false),
      "/tmp/presentation-page-01.png",
    );
  });

  it("plans media and PDF page outputs with an injected filesystem predicate", async () => {
    const image = await probeImage(fixtures.png, tools);
    const directory = path.dirname(image.path);
    const stem = path.parse(image.path).name;
    const firstWebp = path.join(directory, `${stem}.webp`);
    const imagePlan = planBatchWithExistsFn(
      [image],
      { mode: "convert", targetFormat: "webp" },
      tools,
      (candidate) => candidate === firstWebp,
    )[0];
    assert.equal(imagePlan.outputFilename, `${stem}-2.webp`);

    const firstPage = path.join(directory, `${stem}-page-01.png`);
    const pagePath = planPdfPageOutputPath(
      image.path,
      1,
      2,
      "png",
      new Set(),
      (candidate) => candidate === firstPage,
    );
    assert.equal(pagePath, path.join(directory, `${stem}-page-01-2.png`));
  });

  it("warns about missing tools on a clean machine", async () => {
    const noBrew: AvailableTools = {
      sips: "/usr/bin/sips",
      cwebp: null,
      dwebp: null,
      gif2webp: null,
      webpmux: null,
      magick: null,
      oxipng: null,
      pngquant: null,
      ffmpeg: null,
      ffprobe: null,
      gs: null,
      qpdf: null,
      pdftoppm: null,
      pdfinfo: null,
      pdfimages: null,
      pdfunite: null,
    };
    const img = await probeImage(fixtures.png, tools);
    const plans = planBatch([img], { mode: "convert", targetFormat: "webp" }, noBrew);
    assert.ok(plans[0].blockingError);
    assert.match(plans[0].blockingError, /brew install webp/);

    const fakeVideo: MediaInfo = {
      path: "/tmp/demo.mp4",
      filename: "demo.mp4",
      sizeBytes: 2_000_000,
      ext: "mp4",
      formatName: "mp4",
      mediaKind: "video",
      width: 1920,
      height: 1080,
      durationSec: 5.2,
      hasAudio: true,
      hasAlpha: false,
      isAnimated: true,
      iccProfile: null,
      error: null,
    };
    const vPlans = planBatch([fakeVideo], { mode: "convert", targetFormat: "webm" }, noBrew);
    assert.ok(vPlans[0].blockingError);
    assert.match(vPlans[0].blockingError, /brew install ffmpeg \(or brew install ffmpeg-full\)/);

    const pdfPlans = planBatch([img], { mode: "convert", targetFormat: "pdf" }, noBrew);
    assert.equal(pdfPlans[0].blockingError, null);
    assert.ok(pdfPlans[0].warnings.some((w) => w.includes("brew install imagemagick")));

    const fakePdf: MediaInfo = {
      path: "/tmp/report.pdf",
      filename: "report.pdf",
      sizeBytes: 500_000,
      ext: "pdf",
      formatName: "pdf",
      mediaKind: "pdf",
      width: 612,
      height: 792,
      pageCount: 3,
      durationSec: null,
      hasAudio: false,
      hasAlpha: false,
      isAnimated: false,
      iccProfile: null,
      error: null,
    };
    const pdfOptPlans = planBatch([fakePdf], { mode: "optimize", targetFormat: "optimize" }, noBrew);
    assert.ok(pdfOptPlans[0].blockingError);
    assert.match(pdfOptPlans[0].blockingError, /brew install ghostscript/);

    const qpdfOnly: AvailableTools = { ...noBrew, qpdf: "/opt/homebrew/bin/qpdf" };
    const qpdfPlans = planBatch([fakePdf], { mode: "optimize", targetFormat: "optimize" }, qpdfOnly);
    assert.equal(qpdfPlans[0].blockingError, null);
    assert.deepEqual(qpdfPlans[0].warnings, [
      "Using qpdf for lossless PDF compression. Install Ghostscript (brew install ghostscript) for stronger PDF optimization.",
    ]);
    const withGhostscript: AvailableTools = { ...qpdfOnly, gs: "/opt/homebrew/bin/gs" };
    const gsPlans = planBatch([fakePdf], { mode: "optimize", targetFormat: "optimize" }, withGhostscript);
    assert.equal(gsPlans[0].blockingError, null);
    assert.deepEqual(gsPlans[0].warnings, []);


    const pdfConvPlans = planBatch([fakePdf], { mode: "convert", targetFormat: "png" }, noBrew);
    assert.ok(pdfConvPlans[0].blockingError);
    assert.match(pdfConvPlans[0].blockingError, /brew install poppler/);
  });

  it("clamps parsed quality before planning", async () => {
    const image = await probeImage(fixtures.png, tools);
    const cases = [
      ["0", 1],
      ["101", 100],
      ["42.8", 42],
      ["", 86],
    ] as const;

    for (const [raw, expected] of cases) {
      const quality = parseQuality(raw, "webp");
      assert.equal(quality, expected);

      const config: OperationConfig = { mode: "convert", targetFormat: "webp", quality };
      const plan = planBatch([image], config, tools, () => false)[0];
      assert.equal(plan.quality, expected);
    }
  });

  it("mapPool preserves input order, handles empty batches, and propagates worker failures", async () => {
    let releaseFirst = () => {};
    const firstResult = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const results = await mapPool(["slow", "fast", "last"], 2, async (item) => {
      if (item === "slow") await firstResult;
      if (item === "last") releaseFirst();
      return item;
    });
    assert.deepEqual(results, ["slow", "fast", "last"]);
    assert.deepEqual(await mapPool([], 0, async () => "unused"), []);
    await assert.rejects(
      mapPool([1], 1, async () => {
        throw new Error("worker failed");
      }),
      /worker failed/,
    );
  });

  it("plans video conversions (WebM, GIF, WebP, Optimize) and rejects image-only targets", () => {
    const withFfmpeg: AvailableTools = {
      ...tools,
      ffmpeg: "/opt/homebrew/bin/ffmpeg",
      ffprobe: "/opt/homebrew/bin/ffprobe",
    };
    const video: MediaInfo = {
      path: "/tmp/clip.mp4",
      filename: "clip.mp4",
      sizeBytes: 5_000_000,
      ext: "mp4",
      formatName: "mp4",
      mediaKind: "video",
      width: 1280,
      height: 720,
      durationSec: 8.5,
      hasAudio: true,
      hasAlpha: false,
      isAnimated: true,
      iccProfile: null,
      error: null,
    };

    const webmPlan = planBatch([video], { mode: "convert", targetFormat: "webm" }, withFfmpeg, () => false)[0];
    assert.equal(webmPlan.blockingError, null);
    assert.equal(webmPlan.outputFilename, "clip.webm");
    assert.equal(webmPlan.quality, 80);

    const gifPlan = planBatch([video], { mode: "convert", targetFormat: "gif" }, withFfmpeg, () => false)[0];
    assert.equal(gifPlan.blockingError, null);
    assert.equal(gifPlan.outputFilename, "clip.gif");
    assert.ok(gifPlan.warnings.some((w) => w.includes("drops audio")));

    const optPlan = planBatch([video], { mode: "optimize", targetFormat: "optimize" }, withFfmpeg, () => false)[0];
    assert.equal(optPlan.blockingError, null);
    assert.equal(optPlan.outputFilename, "clip-optimized.mp4");

    const badPlan = planBatch([video], { mode: "convert", targetFormat: "jpeg" }, withFfmpeg, () => false)[0];
    assert.ok(badPlan.blockingError);
    assert.match(badPlan.blockingError, /Cannot convert video to JPEG/);

    const webmArgs = buildFfmpegArgs("/tmp/clip.mp4", "/tmp/clip.webm", "webm", 80, false, true);
    assert.ok(webmArgs.includes("libvpx-vp9"));
    assert.ok(webmArgs.includes("libopus"));

    const gifArgs = buildFfmpegArgs("/tmp/clip.mp4", "/tmp/clip.gif", "gif", null, true, true);
    assert.ok(gifArgs.some((a) => a.includes("palettegen")));
  });

  it("ui_bridge defaults to WebM when initialized with video files and image-only format", async () => {
    await withTempDir(async (d) => {
      const mp4 = path.join(d, "screen-recording.mp4");
      fs.writeFileSync(mp4, Buffer.alloc(1024));
      const probed = await probeMedia(mp4, tools);
      assert.equal(probed.mediaKind, "video");
      assert.equal(probed.formatName, "mp4");

      const bridge = path.join(WORKFLOW_DIR, "convert.alfredui", "scripts", "bridge.sh");
      const initJson = JSON.parse(
        execFileSync(bridge, ["init", "jpeg", "85", "0", "1", mp4], { encoding: "utf8" }),
      ) as { variables: { target_format: string }; update: { ids: { format_picker: { selected: string } } } };
      assert.equal(initJson.variables.target_format, "webm");
      assert.equal(initJson.update.ids.format_picker.selected, "webm");

      const png = copyFixture("png", d);
      const imageInitJson = JSON.parse(
        execFileSync(bridge, ["init", "mp4", "80", "0", "1", png], { encoding: "utf8" }),
      ) as { variables: { target_format: string } };
      assert.equal(imageInitJson.variables.target_format, "webp");

      const mixedInitJson = JSON.parse(
        execFileSync(bridge, ["init", "png", "85", "0", "1", png, mp4], { encoding: "utf8" }),
      ) as { variables: { target_format: string } };
      assert.equal(mixedInitJson.variables.target_format, "optimize");
    });
  });

  it("converts PNG and JPEG to WebP while preserving originals, ICC profile, and collision safety", async (t) => {
    if (!tools.cwebp) {
      t.skip("cwebp not installed");
      return;
    }
    await withTempDir(async (d) => {
      const png = copyFixture("png", d);
      const jpg = copyFixture("jpg", d);
      const origPngBytes = fs.readFileSync(png);
      const origJpgBytes = fs.readFileSync(jpg);

      const imgs = [await probeImage(png, tools), await probeImage(jpg, tools)];
      assert.equal(imgs[0].hasAlpha, true);
      assert.equal(imgs[0].iccProfile, "Display P3");

      const cfg: OperationConfig = {
        mode: "convert",
        targetFormat: "webp",
        quality: parseQuality("86", "webp"),
        lossless: false,
        keepExif: true,
      };
      const plans = planBatch(imgs, cfg, tools);
      const res = [
        await executeItem(plans[0], cfg, tools),
        await executeItem(plans[1], cfg, tools),
      ];
      assert.deepEqual(
        res.map(executionKind),
        ["saved", "saved"],
      );

      assert.ok(fs.readFileSync(png).equals(origPngBytes));
      assert.ok(fs.readFileSync(jpg).equals(origJpgBytes));

      const outPngWebp = "outputPath" in res[0] ? res[0].outputPath : null;
      assert.ok(outPngWebp);
      const probedWebp = await probeImage(outPngWebp, tools);
      assert.equal(probedWebp.iccProfile, "Display P3");
      assert.equal(probedWebp.hasAlpha, true);

      const plans2 = planBatch([await probeImage(png, tools)], cfg, tools);
      const res2 = await executeItem(plans2[0], cfg, tools);
      assert.equal(executionKind(res2), "saved");
      assert.ok(
        "outputPath" in res2 && (res2.outputPath ?? "").endsWith("alpha-p3-2.webp"),
      );
      assert.ok(fs.existsSync(outPngWebp));
    });
  });

  it("preserves animation when converting a GIF with a large first frame to WebP", async (t) => {
    await withTempDir(async (d) => {
      const gif = copyFixture("largeGif", d);
      assert.ok(fs.statSync(gif).size > 512 * 1024);
      const img = await probeImage(gif, tools);
      assert.equal(img.isAnimated, true);
      assert.equal(img.error, null);

      if (!tools.gif2webp && !tools.magick) {
        t.skip("gif2webp or ImageMagick not installed");
        return;
      }

      const cfg: OperationConfig = { mode: "convert", targetFormat: "webp", quality: parseQuality("86", "webp") };
      const plan = planBatch([img], cfg, tools)[0];
      const res = await executeItem(plan, cfg, tools);
      assert.equal(executionKind(res), "saved");
      assert.ok("outputPath" in res && res.outputPath);
      const outInfo = await probeImage(res.outputPath, tools);
      assert.equal(outInfo.isAnimated, true);
    });
  });

  it("keeps single-frame GIFs classified as static", async () => {
    await withTempDir(async (d) => {
      const gif = copyFixture("staticGif", d);
      const img = await probeImage(gif, tools);
      assert.equal(img.isAnimated, false);
      assert.equal(img.error, null);
    });
  });

  it("keeps large single-frame GIFs classified as static", async () => {
    await withTempDir(async (d) => {
      const gif = copyFixture("largeStaticGif", d);
      assert.ok(fs.statSync(gif).size > 512 * 1024);
      const img = await probeImage(gif, tools);
      assert.equal(img.isAnimated, false);
      assert.equal(img.error, null);
    });
  });

  it("detects animation when the first GIF frame has a local color table", async () => {
    await withTempDir(async (d) => {
      const gif = path.join(d, "local-table-anim.gif");
      fs.writeFileSync(
        gif,
        Buffer.from(
          "4749463839610800080000000021ff0b4e45545343415045322e30030100000021f90400000000002c000000000800080080ff00000000000207848fa9cbed5d000021f90400000000002c0000000008000800800000ff0000000207848fa9cbed5d00003b",
          "hex",
        ),
      );
      const img = await probeImage(gif, tools);
      assert.equal(img.isAnimated, true);
      assert.equal(img.error, null);
    });
  });

  it("keeps malformed and non-GIF inputs non-animated without a probe error", async () => {
    await withTempDir(async (d) => {
      const header = Buffer.from([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x01, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00]);
      const cases = [
        ["short header", Buffer.from("GIF89a")],
        ["wrong signature", Buffer.from("NOTGIF0000000")],
        ["missing image", header],
        ["truncated image descriptor", Buffer.concat([header, Buffer.from([0x2c, 0, 0, 0, 0, 1, 0, 1, 0])])],
        ["truncated image data", Buffer.concat([header, Buffer.from([0x2c, 0, 0, 0, 0, 1, 0, 1, 0, 0, 0x02, 5, 0x44])])],
        ["unknown block", Buffer.concat([header, Buffer.from([0x00])])],
      ] as const;

      for (const [name, bytes] of cases) {
        const gif = path.join(d, `${name}.gif`);
        fs.writeFileSync(gif, bytes);
        const img = await probeImage(gif, tools);
        assert.equal(img.isAnimated, false, name);
        assert.equal(img.error, null, name);
      }
    });
  });

  it("reports animation-probe read failures instead of treating unreadable files as static", async () => {
    await withTempDir(async (d) => {
      const webp = path.join(d, "unreadable.webp");
      fs.writeFileSync(webp, createWebpHeader(true));
      const cases = [
        ["GIF", copyFixture("gif", d)],
        ["WebP", webp],
        ["PNG", copyFixture("png", d)],
      ] as const;

      const results: Array<[string, string | null, boolean, string | null]> = [];
      for (const [format, file] of cases) {
        fs.chmodSync(file, 0);
        try {
          const info = await probeMedia(file, tools);
          const plan = planBatch([info], { mode: "convert", targetFormat: "webp" }, tools)[0];
          results.push([format, info.error, info.isAnimated, plan.blockingError]);
        } finally {
          fs.chmodSync(file, 0o600);
        }
      }
      assert.deepEqual(results, [
        ["GIF", "Unable to read file", false, "Unable to read file"],
        ["WebP", "Unable to read file", false, "Unable to read file"],
        ["PNG", "Unable to read file", false, "Unable to read file"],
      ]);
    });
  });

  it("keeps readable static, animated, and malformed WebP and PNG probe results", async () => {
    await withTempDir(async (d) => {
      const pngSignature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
      const animatedPng = Buffer.from(
        "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c489" +
          "000000086163544c0000000200000000f38d9370" +
          "0000001a6663544c00000000000000010000000100000000000000000001000a00005a7f30d0" +
          "0000000d49444154789c63f8cfc0f01f00050001ff89993d1d" +
          "0000001a6663544c00000001000000010000000100000000000000000001000a0000c10cda04" +
          "000000116664415400000002789c636060f8ff1f00030201fff57ba5d7" +
          "0000000049454e44ae426082",
        "hex",
      );
      const cases = [
        ["static WebP", "static.webp", createWebpHeader(false), false],
        ["animated WebP", "animated.webp", createWebpHeader(true), true],
        ["short WebP", "short.webp", Buffer.from("RIFF"), false],
        ["wrong-signature WebP", "wrong-signature.webp", Buffer.alloc(30), false],
        ["static PNG", "static.png", fs.readFileSync(fixtures.png), false],
        ["animated PNG", "animated.png", animatedPng, true],
        ["truncated PNG", "truncated.png", pngSignature, false],
        ["wrong-signature PNG", "wrong-signature.png", Buffer.from("not a PNG"), false],
      ] as const;

      for (const [name, filename, bytes, isAnimated] of cases) {
        const file = path.join(d, filename);
        fs.writeFileSync(file, bytes);
        const info = await probeMedia(file, tools);
        assert.equal(info.isAnimated, isAnimated, name);
        assert.equal(info.error, null, name);
      }
    });
  });

  it("preserves animation when converting animated GIF to WebP", async (t) => {
    if (!tools.gif2webp) {
      t.skip("gif2webp not installed");
      return;
    }
    await withTempDir(async (d) => {
      const gif = copyFixture("gif", d);
      const img = await probeImage(gif, tools);
      assert.equal(img.isAnimated, true);

      const cfg: OperationConfig = { mode: "convert", targetFormat: "webp", quality: parseQuality("86", "webp") };
      const plan = planBatch([img], cfg, tools)[0];
      const res = await executeItem(plan, cfg, tools);
      assert.equal(executionKind(res), "saved");
      assert.ok("outputPath" in res && res.outputPath);
      const outInfo = await probeImage(res.outputPath, tools);
      assert.equal(outInfo.isAnimated, true);
    });
  });

  it("warns and converts transparent PNG to JPEG", async () => {
    await withTempDir(async (d) => {
      const png = copyFixture("png", d);
      const img = await probeImage(png, tools);
      const cfg: OperationConfig = { mode: "convert", targetFormat: "jpeg", quality: parseQuality("85", "jpeg") };
      const plan = planBatch([img], cfg, tools)[0];
      assert.ok(plan.warnings.some((w) => w.toLowerCase().includes("transparency")));
      const res = await executeItem(plan, cfg, tools);
      assert.equal(executionKind(res), "saved");
      assert.ok("outputPath" in res && (res.outputPath ?? "").endsWith(".jpg"));
    });
  });

  it("runs optimize_action CLI and shrinks high-quality JPEG", async () => {
    await withTempDir((d) => {
      const jpg = copyFixture("jpg", d);
      const origSize = fs.statSync(jpg).size;
      const stdout = execFileSync(
        process.execPath,
        [path.join(WORKFLOW_DIR, "bin", "optimize_action.ts"), jpg],
        { encoding: "utf8" },
      );
      const payload = JSON.parse(stdout) as {
        alfredworkflow: { arg: string; variables: { notif_title: string } };
      };
      assert.match(payload.alfredworkflow.variables.notif_title, /Optimized/);
      const optPath = payload.alfredworkflow.arg;
      assert.ok(fs.existsSync(optPath));
      assert.ok(fs.statSync(optPath).size < origSize);
    });
  });

  it("shows skipped and failed optimization results through Alfred adapters", async () => {
    await withTempDir(async (d) => {
      const png = copyFixture("png", d);
      const outputPath = path.join(d, "alpha-p3-optimized.png");
      type AlfredPayload = {
        alfredworkflow: { arg: string; variables: { notif_title: string; notif_text: string } };
      };
      interface UiResult {
        update: {
          ids: {
            file_list: { data: { src: Array<{ "row_detail.text": string }> } };
            status_label: { text: string };
          };
        };
      }
      async function runAdapters(toolName: string, script: string) {
        const toolDir = path.join(d, toolName);
        fs.mkdirSync(toolDir);
        writeExecutable(path.join(toolDir, "oxipng"), script);
        const env = { ...process.env, PATH: `${toolDir}${path.delimiter}${process.env.PATH ?? ""}` };
        const optimize = JSON.parse(
          execFileSync(process.execPath, [path.join(WORKFLOW_DIR, "bin", "optimize_action.ts"), png], {
            encoding: "utf8",
            env,
          }),
        ) as AlfredPayload;
        const convert = JSON.parse(
          execFileSync(process.execPath, [path.join(WORKFLOW_DIR, "bin", "convert_action.ts"), "optimize", png], {
            encoding: "utf8",
            env,
          }),
        ) as AlfredPayload;
        const originalPath = process.env.PATH;
        process.env.PATH = env.PATH;
        let ui: Record<string, unknown>;
        try {
          ui = await buildResponse("convert", "optimize", "", "0", "1", [png]);
        } finally {
          if (originalPath === undefined) delete process.env.PATH;
          else process.env.PATH = originalPath;
        }
        return { optimize, convert, ui: ui as unknown as UiResult };
      }

      const sameSizeEncoder = `input=""
output=""
while [ "$#" -gt 0 ]; do
  if [ "$1" = "--out" ]; then shift; output="$1";
  elif [ -f "$1" ]; then input="$1"; fi
  shift
done
cp "$input" "$output"`;
      const skipped = await runAdapters("same-size-tools", sameSizeEncoder);
      for (const result of [skipped.optimize, skipped.convert]) {
        assert.match(result.alfredworkflow.variables.notif_title, /Skipped/);
        assert.match(result.alfredworkflow.variables.notif_text, /Already optimal/);
        assert.equal(result.alfredworkflow.arg, "");
      }
      assert.match(skipped.ui.update.ids.file_list.data.src[0]["row_detail.text"], /↷ Skipped:/);
      assert.match(skipped.ui.update.ids.status_label.text, /1 skipped/);
      assert.equal(fs.existsSync(outputPath), false);

      const failing = await runAdapters("failing-tools", "printf 'synthetic optimizer failure' >&2\nexit 9");
      for (const result of [failing.optimize, failing.convert]) {
        assert.match(result.alfredworkflow.variables.notif_title, /Failed:/);
        assert.match(result.alfredworkflow.variables.notif_text, /synthetic optimizer failure/);
        assert.equal(result.alfredworkflow.arg, "");
      }
      assert.match(failing.ui.update.ids.file_list.data.src[0]["row_detail.text"], /✗ Error:/);
      assert.equal(fs.existsSync(outputPath), false);
    });
  });

  it("writes Alfred notification payloads without trailing newlines", () => {
    const optimizeOut = execFileSync(
      process.execPath,
      [path.join(WORKFLOW_DIR, "bin", "optimize_action.ts")],
      { encoding: "utf8" },
    );
    const convertOut = execFileSync(
      process.execPath,
      [path.join(WORKFLOW_DIR, "bin", "convert_action.ts"), "webp"],
      { encoding: "utf8", env: { ...process.env, selected_files: "" } },
    );

    assert.equal(optimizeOut.endsWith("\n"), false);
    assert.equal(convertOut.endsWith("\n"), false);
    assert.deepEqual(JSON.parse(optimizeOut), {
      alfredworkflow: {
        arg: "",
        variables: { notif_title: "Optimize", notif_text: "No media files were passed." },
      },
    });
    assert.deepEqual(JSON.parse(convertOut), {
      alfredworkflow: {
        arg: "",
        variables: { notif_title: "Convert", notif_text: "No media files were passed." },
      },
    });
  });

  it("convert_filter lists media-appropriate formats and convert_action converts immediately", async (t) => {
    if (!tools.cwebp) {
      t.skip("cwebp not installed");
      return;
    }
    await withTempDir((d) => {
      const png = copyFixture("png", d);
      const jpg = copyFixture("jpg", d);
      const mp4 = path.join(d, "clip.mp4");
      fs.writeFileSync(mp4, Buffer.alloc(2048));

      // Image selection -> image formats only (no webm/mp4)
      const imgOut = execFileSync(
        process.execPath,
        [path.join(WORKFLOW_DIR, "bin", "convert_filter.ts")],
        { encoding: "utf8", env: { ...process.env, selected_files: png } },
      );
      const imgParsed = JSON.parse(imgOut) as {
        items: Array<{
          uid: string;
          arg: string;
          title: string;
          match: string;
          valid: boolean;
          mods?: { alt?: { arg: string } };
        }>;
      };
      const imgArgs = imgParsed.items.map((i) => i.arg);
      assert.ok(imgArgs.includes("webp"));
      assert.ok(imgArgs.includes("jpeg"));
      assert.ok(!imgArgs.includes("webm"));
      const imageFormats = imgParsed.items.filter((i) => i.uid !== "convert-help");
      assert.deepEqual(imageFormats.map((i) => i.arg), [
        "webp", "jpeg", "png", "pdf", "avif", "heic", "gif", "tiff", "optimize",
      ]);
      for (const [format, suffix] of Object.entries({
        webp: ".webp", jpeg: ".jpg", png: ".png", pdf: ".pdf",
        avif: ".avif", heic: ".heic", gif: ".gif", tiff: ".tiff",
      })) {
        const item = imageFormats.find((candidate) => candidate.arg === format);
        assert.ok(item?.title.endsWith(`(${suffix})`), `${format} title should show ${suffix}`);
        assert.ok(item?.match.includes(` ${suffix} `), `${format} match should include ${suffix}`);
      }
      assert.equal(imgParsed.items[0].mods?.alt?.arg, `format:${imgParsed.items[0].arg}\t${png}`);

      const helpRow = imgParsed.items.find((i) => i.uid === "convert-help");
      assert.ok(helpRow);
      assert.equal(helpRow.valid, false);
      assert.match(helpRow.match, /\?/);

      // Video selection -> video formats only (webm, gif, mp4, webp, mov, optimize) + help row
      const vidOut = execFileSync(
        process.execPath,
        [path.join(WORKFLOW_DIR, "bin", "convert_filter.ts")],
        { encoding: "utf8", env: { ...process.env, selected_files: mp4 } },
      );
      const vidParsed = JSON.parse(vidOut) as {
        items: Array<{ uid: string; arg: string; title: string; match: string }>;
      };
      const videoFormats = vidParsed.items.filter((i) => i.uid !== "convert-help");
      const vidArgs = videoFormats.map((i) => i.arg);
      assert.deepEqual(vidArgs, ["webm", "gif", "mp4", "webp", "mov", "optimize"]);
      for (const [format, suffix] of Object.entries({
        webm: ".webm", gif: ".gif", mp4: ".mp4", webp: ".webp", mov: ".mov",
      })) {
        const item = videoFormats.find((candidate) => candidate.arg === format);
        assert.ok(item?.title.endsWith(`(${suffix})`), `${format} title should show ${suffix}`);
        assert.ok(item?.match.includes(` ${suffix} `), `${format} match should include ${suffix}`);
      }

      const mixedOut = execFileSync(
        process.execPath,
        [path.join(WORKFLOW_DIR, "bin", "convert_filter.ts")],
        { encoding: "utf8", env: { ...process.env, selected_files: `${png}\t${mp4}` } },
      );
      const mixedParsed = JSON.parse(mixedOut) as { items: Array<{ uid: string; arg: string }> };
      assert.deepEqual(
        mixedParsed.items.filter((i) => i.uid !== "convert-help").map((i) => i.arg),
        ["webp", "gif", "optimize"],
      );

      // Instant convert_action (↩︎ from Script Filter) converts PNG -> WebP
      const convOut = execFileSync(
        process.execPath,
        [path.join(WORKFLOW_DIR, "bin", "convert_action.ts"), "webp"],
        { encoding: "utf8", env: { ...process.env, selected_files: png, lossless: "0" } },
      );
      const convPayload = JSON.parse(convOut) as {
        alfredworkflow: { arg: string; variables: { notif_title: string } };
      };
      assert.match(convPayload.alfredworkflow.variables.notif_title, /Converted/);
      assert.ok(fs.existsSync(convPayload.alfredworkflow.arg));
      assert.ok(convPayload.alfredworkflow.arg.endsWith(".webp"));

      const pdfOut = execFileSync(
        process.execPath,
        [path.join(WORKFLOW_DIR, "bin", "convert_action.ts"), "pdf"],
        {
          encoding: "utf8",
          env: { ...process.env, selected_files: `${png}\t${jpg}`, lossless: "0" },
        },
      );
      const pdfPayload = JSON.parse(pdfOut) as {
        alfredworkflow: { arg: string; variables: { notif_title: string } };
      };
      assert.match(pdfPayload.alfredworkflow.variables.notif_title, /Created PDF/);
      assert.ok(fs.existsSync(pdfPayload.alfredworkflow.arg));
      assert.equal(fs.readFileSync(pdfPayload.alfredworkflow.arg).subarray(0, 5).toString(), "%PDF-");
    });
  });

  it("executes all CLI entrypoints when invoked through a path with spaces and symlinks", async () => {
    await withTempDir((d) => {
      const spacedDir = path.join(d, "Application Support", "Alfred");
      fs.mkdirSync(spacedDir, { recursive: true });
      const linkedWorkflow = path.join(spacedDir, "user.workflow.media-optimize-convert");
      fs.symlinkSync(WORKFLOW_DIR, linkedWorkflow);

      const jpg = copyFixture("jpg", d);

      const filterOut = execFileSync(process.execPath, ["./bin/convert_filter.ts"], {
        cwd: linkedWorkflow,
        encoding: "utf8",
        env: { ...process.env, selected_files: jpg },
      });
      const filterJson = JSON.parse(filterOut) as { items: Array<{ arg: string }> };
      assert.ok(filterJson.items.some((i) => i.arg === "webp"));

      const optOut = execFileSync(process.execPath, ["./bin/optimize_action.ts", jpg], {
        cwd: linkedWorkflow,
        encoding: "utf8",
      });
      const optJson = JSON.parse(optOut) as {
        alfredworkflow: { variables: { notif_title: string } };
      };
      assert.match(optJson.alfredworkflow.variables.notif_title, /Optimized/);

      const convOut = execFileSync(process.execPath, ["./bin/convert_action.ts", "png"], {
        cwd: linkedWorkflow,
        encoding: "utf8",
        env: { ...process.env, selected_files: jpg, lossless: "0" },
      });
      const convJson = JSON.parse(convOut) as {
        alfredworkflow: { arg: string; variables: { notif_title: string } };
      };
      assert.match(convJson.alfredworkflow.variables.notif_title, /Converted/);
      assert.ok(fs.existsSync(convJson.alfredworkflow.arg));

      const bridgeOut = execFileSync(
        "./convert.alfredui/scripts/bridge.sh",
        ["init", "webp", "86", "0", "1", jpg],
        { cwd: linkedWorkflow, encoding: "utf8" },
      );
      const bridgeJson = JSON.parse(bridgeOut) as { update: { ids: Record<string, unknown> } };
      assert.ok("file_list" in bridgeJson.update.ids);
    });
  });

  it("handles ui_bridge init, measure, and convert actions", async (t) => {
    if (!tools.cwebp) {
      t.skip("cwebp not installed");
      return;
    }
    await withTempDir((d) => {
      const png = copyFixture("png", d);
      const bridge = path.join(WORKFLOW_DIR, "convert.alfredui", "scripts", "bridge.sh");

      interface UiResponse {
        update: {
          ids: {
            file_list: {
              data: {
                src: Array<{
                  "row_title.text": string;
                  "row_detail.text": string;
                  "row_detail.colour": string;
                }>;
              };
            };
          };
        };
      }

      const initJson = JSON.parse(
        execFileSync(bridge, ["init", "webp", "86", "0", "1", png], { encoding: "utf8" }),
      ) as UiResponse;
      const rows = initJson.update.ids.file_list.data.src;
      assert.equal(rows.length, 1);
      assert.match(rows[0]["row_title.text"], /alpha-p3\.webp/);

      const measJson = JSON.parse(
        execFileSync(bridge, ["measure", "webp", "86", "0", "1", png], { encoding: "utf8" }),
      ) as UiResponse;
      assert.match(measJson.update.ids.file_list.data.src[0]["row_detail.text"], /Measured:/);
      assert.equal(measJson.update.ids.file_list.data.src[0]["row_detail.colour"], "systemBlueColor");
      assert.equal(fs.existsSync(path.join(d, "alpha-p3.webp")), false);

      const convJson = JSON.parse(
        execFileSync(bridge, ["convert", "webp", "86", "0", "1", png], { encoding: "utf8" }),
      ) as UiResponse;
      assert.match(convJson.update.ids.file_list.data.src[0]["row_detail.text"], /✓ Saved/);
      assert.equal(fs.existsSync(path.join(d, "alpha-p3.webp")), true);
    });
  });

  it("parses max PDF size and splits per-image byte budget across N images", () => {
    assert.equal(parseMaxSizeMb("1"), 1);
    assert.equal(parseMaxSizeMb("2.5"), 2.5);
    assert.equal(parseMaxSizeMb("1MB"), 1);
    assert.equal(parseMaxSizeMb(" 0.5 mb "), 0.5);
    assert.equal(parseMaxSizeMb(""), null);
    assert.equal(parseMaxSizeMb("0"), null);
    assert.equal(parseMaxSizeMb("-2"), null);
    assert.equal(parseMaxSizeMb("abc"), null);

    // 1 MB across 4 images: (1_048_576 - 1024 - 4*1024) / 4 = 260_864 bytes
    const budget4 = computePdfImageBudgetBytes(validMaxSizeMb("1"), 4);
    assert.equal(budget4, 260_864);
    assert.ok(budget4 * 4 < 1024 * 1024);

    // Extreme cap floors at 8 KB per image
    assert.equal(computePdfImageBudgetBytes(validMaxSizeMb("0.001"), 5), 8 * 1024);
  });

  it("returns PDF page-encoding failures without publishing an empty PDF", async () => {
    await withTempDir(async (d) => {
      const png = copyFixture("png", d);
      const image = await probeImage(png, tools);
      const failingSips = writeExecutable(
        path.join(d, "sips-fails"),
        `printf 'synthetic JPEG encoder failure' >&2
exit 9`,
      );
      const pdfTools = { ...tools, sips: failingSips, magick: null };
      const config: OperationConfig = {
        mode: "convert",
        targetFormat: "pdf",
        quality: parseQuality("85", "pdf"),
        keepExif: true,
      };
      const plan = planBatch([image], config, pdfTools, () => false)[0];
      assert.equal(plan.blockingError, null);

      const result = await executePdfBatch([plan], config, pdfTools);
      assert.equal(result.status, "error");
      assert.equal(result.outputPath, null);
      assert.equal(result.pageResults.length, 1);
      assert.equal(result.pageResults[0].status, "error");
      assert.equal(result.pageResults[0].pageNumber, null);
      assert.equal(result.pageResults[0].message, "synthetic JPEG encoder failure");
      assert.equal(fs.existsSync(plan.outputPath), false);
    });
  });


  it("plans multi-image PDF into a single shared collision-safe output and rejects videos", async () => {
    const pngInfo = await probeImage(fixtures.png, tools);
    const jpgInfo = await probeImage(fixtures.jpg, tools);
    const cfg: OperationConfig = { mode: "convert", targetFormat: "pdf", maxSizeMb: validMaxSizeMb("1") };
    const plans = planBatch([pngInfo, jpgInfo], cfg, tools, () => false);

    assert.equal(plans.length, 2);
    assert.equal(plans[0].blockingError, null);
    assert.equal(plans[1].blockingError, null);
    assert.equal(plans[0].outputFilename, "combined-2.pdf");
    assert.equal(plans[1].outputFilename, "combined-2.pdf");
    assert.equal(plans[0].outputPath, plans[1].outputPath);
    assert.match(plans[0].modeLabel, /^PDF · ≤/);

    const singlePlan = planBatch([pngInfo], cfg, tools, () => false)[0];
    assert.equal(singlePlan.outputFilename, "alpha-p3.pdf");

    const video: MediaInfo = {
      path: "/tmp/clip.mp4",
      filename: "clip.mp4",
      sizeBytes: 1_000_000,
      ext: "mp4",
      formatName: "mp4",
      mediaKind: "video",
      width: 1280,
      height: 720,
      durationSec: 5,
      hasAudio: true,
      hasAlpha: false,
      isAnimated: true,
      iccProfile: null,
      error: null,
    };
    const vPlan = planBatch([video], { mode: "convert", targetFormat: "pdf" }, tools, () => false)[0];
    assert.ok(vPlan.blockingError);
    assert.match(vPlan.blockingError, /Cannot convert video to PDF/);
  });

  it("combines multiple images into a valid multi-page PDF and enforces max MB size cap", async () => {
    await withTempDir(async (d) => {
      const png = copyFixture("png", d);
      const jpg = copyFixture("jpg", d);
      const gif = copyFixture("gif", d);

      // Verify JPEG header parser and PDF builder directly
      const jpgBuf = fs.readFileSync(jpg);
      const hdr = parseJpegHeader(jpgBuf);
      assert.ok(hdr);
      assert.equal(hdr.width, 320);
      assert.equal(hdr.height, 180);
      const rawPdf = buildPdfFromJpegs([{ jpegBytes: jpgBuf, ...hdr }]);
      assert.equal(rawPdf.subarray(0, 8).toString("ascii"), "%PDF-1.4");
      assert.match(rawPdf.toString("latin1"), /\/Count 1/);

      // 1. convert_filter lists PDF for multi-image selection
      const filterOut = execFileSync(
        process.execPath,
        [path.join(WORKFLOW_DIR, "bin", "convert_filter.ts")],
        { encoding: "utf8", env: { ...process.env, selected_files: `${png}\t${jpg}\t${gif}` } },
      );
      const filterJson = JSON.parse(filterOut) as {
        items: Array<{ arg: string; title: string; subtitle: string }>;
      };
      const pdfItem = filterJson.items.find((i) => i.arg === "pdf");
      assert.ok(pdfItem);
      assert.equal(pdfItem.title, "Combine into PDF (.pdf)");
      assert.match(pdfItem.subtitle, /3 pages/);

      // 2. convert_action creates a 3-page PDF from PNG + JPEG + animated GIF
      const convOut = execFileSync(
        process.execPath,
        [path.join(WORKFLOW_DIR, "bin", "convert_action.ts"), "pdf"],
        { encoding: "utf8", env: { ...process.env, selected_files: `${png}\t${jpg}\t${gif}` } },
      );
      const convPayload = JSON.parse(convOut) as {
        alfredworkflow: { arg: string; variables: { notif_title: string; notif_text: string } };
      };
      assert.match(convPayload.alfredworkflow.variables.notif_title, /Created PDF \(3 pages\)/);
      const pdfPath = convPayload.alfredworkflow.arg;
      assert.ok(fs.existsSync(pdfPath));
      assert.equal(path.basename(pdfPath), "combined-3.pdf");
      const pdfContent = fs.readFileSync(pdfPath);
      assert.equal(pdfContent.subarray(0, 8).toString("ascii"), "%PDF-1.4");
      assert.match(pdfContent.toString("latin1"), /\/Count 3/);

      // 3. Size-capped PDF: target 0.04 MB (~41 KB) across 2 high-frequency images
      const imgs = [await probeImage(png, tools), await probeImage(jpg, tools)];
      const maxSizeMb = validMaxSizeMb("0.04");
      const capCfg: OperationConfig = {
        mode: "convert",
        targetFormat: "pdf",
        quality: parseQuality("85", "pdf"),
        // A size cap alone; metadata removal is covered separately.
        keepExif: true,
        maxSizeMb,
      };
      const capPlans = planBatch(imgs, capCfg, tools);
      const capRes = await executePdfBatch(capPlans, capCfg, tools, false);
      // CI has no ImageMagick. Max MB alone must still encode with sips, while an
      // explicit metadata-removal request must fail instead of falling back.
      const sipsOnly = { ...tools, magick: null };
      if (sipsOnly.sips) {
        const sizeOnly = await executePdfBatch(planBatch(imgs, capCfg, sipsOnly), capCfg, sipsOnly, true);
        assert.equal(sizeOnly.status, "ok", sizeOnly.message);
        const privacyCfg = { ...capCfg, keepExif: false };
        const privacy = await executePdfBatch(planBatch(imgs, privacyCfg, sipsOnly), privacyCfg, sipsOnly, true);
        assert.equal(privacy.status, "error");
        assert.match(privacy.message, /Metadata removal requires ImageMagick/);
      }
      assert.equal(capRes.status, "ok");
      assert.equal(capRes.pageCount, 2);
      assert.ok(capRes.outputPath);
      assert.ok(capRes.outputBytes !== null);
      assert.ok(
        capRes.outputBytes <= Math.round(maxSizeMb * 1024 * 1024),
        `Expected capped PDF (${capRes.outputBytes} B) <= ${Math.round(maxSizeMb * 1024 * 1024)} B`,
      );
      assert.equal(capRes.outputFilename, "combined-2.pdf");

      // Collision-safe second combined-2 PDF
      const capRes2 = await executePdfBatch(planBatch(imgs, capCfg, tools), capCfg, tools, false);
      assert.equal(capRes2.status, "ok");
      assert.equal(capRes2.outputFilename, "combined-2-2.pdf");
    });
  });

  it("ui_bridge shows Max MB control for PDF and handles PDF measure and convert", async () => {
    await withTempDir((d) => {
      const png = copyFixture("png", d);
      const jpg = copyFixture("jpg", d);
      const bridge = path.join(WORKFLOW_DIR, "convert.alfredui", "scripts", "bridge.sh");

      interface PdfUiResponse {
        variables?: { target_format?: string; quality?: string };
        update: {
          ids: {
            format_picker?: { selected: string };
            summary_label: { text: string };
            status_label: { text: string; colour: string };
            max_size_label: { hidden: boolean };
            max_size_field: { hidden: boolean; enabled: boolean };
            convert_btn: { text: string };
            file_list: { data: { src: Array<{ "row_title.text": string; "row_detail.text": string }> } };
          };
        };
      }

      // Opening advanced UI via ⌥↩ on PDF passes format:pdf in selected_files;
      // init must pre-select PDF even when Alfred's persisted target_format is webp.
      const altInitJson = JSON.parse(
        execFileSync(
          bridge,
          ["init", "webp", "86", "0", "1", "max_size_mb=", `format:pdf\t${png}\t${jpg}`],
          { encoding: "utf8" },
        ),
      ) as PdfUiResponse;
      assert.equal(altInitJson.variables?.target_format, "pdf");
      assert.equal(altInitJson.variables?.quality, "85");
      assert.equal(altInitJson.update.ids.format_picker?.selected, "pdf");
      assert.equal(altInitJson.update.ids.max_size_label.hidden, false);
      assert.equal(altInitJson.update.ids.max_size_field.hidden, false);
      assert.equal(altInitJson.update.ids.convert_btn.text, "Create PDF");
      assert.equal(altInitJson.update.ids.file_list.data.src.length, 2);

      // Switching away from PDF in the picker must honor the newly chosen format, not format:pdf
      const switchedJson = JSON.parse(
        execFileSync(
          bridge,
          ["format_changed", "jpeg", "85", "0", "1", "max_size_mb=", `format:pdf\t${png}\t${jpg}`],
          { encoding: "utf8" },
        ),
      ) as PdfUiResponse;
      assert.equal(switchedJson.variables?.target_format, "jpeg");
      assert.equal(switchedJson.update.ids.max_size_field.hidden, true);
      assert.equal(switchedJson.update.ids.file_list.data.src.length, 2);

      const initJson = JSON.parse(
        execFileSync(bridge, ["init", "pdf", "85", "0", "1", "max_size_mb=1", png, jpg], {
          encoding: "utf8",
        }),
      ) as PdfUiResponse;
      assert.equal(initJson.update.ids.max_size_label.hidden, false);
      assert.equal(initJson.update.ids.max_size_field.hidden, false);
      assert.equal(initJson.update.ids.convert_btn.text, "Create PDF");
      assert.match(initJson.update.ids.summary_label.text, /Max 1 MB/);
      assert.match(initJson.update.ids.file_list.data.src[0]["row_title.text"], /Page 1 of combined-2\.pdf/);
      assert.match(initJson.update.ids.file_list.data.src[1]["row_title.text"], /Page 2 of combined-2\.pdf/);

      const measJson = JSON.parse(
        execFileSync(bridge, ["measure", "pdf", "85", "0", "1", "max_size_mb=1", png, jpg], {
          encoding: "utf8",
        }),
      ) as PdfUiResponse;
      assert.match(measJson.update.ids.status_label.text, /Measured PDF \(2 pages\)/);
      assert.equal(fs.existsSync(path.join(d, "combined-2.pdf")), false);

      const convJson = JSON.parse(
        execFileSync(bridge, ["convert", "pdf", "85", "0", "1", "max_size_mb=1", png, jpg], {
          encoding: "utf8",
        }),
      ) as PdfUiResponse;
      assert.match(convJson.update.ids.status_label.text, /✓ Saved combined-2\.pdf/);
      assert.equal(convJson.update.ids.status_label.colour, "systemGreenColor");
      assert.equal(fs.existsSync(path.join(d, "combined-2.pdf")), true);

      const collisionInitJson = JSON.parse(
        execFileSync(bridge, ["init", "pdf", "85", "0", "1", "max_size_mb=1", png, jpg], {
          encoding: "utf8",
        }),
      ) as PdfUiResponse;
      assert.match(
        collisionInitJson.update.ids.file_list.data.src[0]["row_title.text"],
        /Page 1 of combined-2-2\.pdf/,
      );
    });
  });

  it("estimates unknown PDF pages as one and excludes blocked plans", async (t) => {
    if (!tools.gs && !tools.pdftoppm && !tools.magick) {
      t.skip("No PDF page renderer installed");
      return;
    }
    await withTempDir(async (d) => {
      const firstPdf = path.join(d, "unknown-one.pdf");
      const secondPdf = path.join(d, "unknown-two.pdf");
      fs.writeFileSync(firstPdf, "not a PDF");
      fs.writeFileSync(secondPdf, "not a PDF");

      const [firstInfo, secondInfo] = await Promise.all([
        probeMedia(firstPdf, tools),
        probeMedia(secondPdf, tools),
      ]);
      assert.equal(firstInfo.error, null);
      assert.equal(firstInfo.pageCount, null);
      assert.equal(secondInfo.pageCount, null);

      const filterOut = execFileSync(
        process.execPath,
        [path.join(WORKFLOW_DIR, "bin", "convert_filter.ts")],
        { encoding: "utf8", env: { ...process.env, selected_files: `${firstPdf}\t${secondPdf}` } },
      );
      const filterJson = JSON.parse(filterOut) as { items: Array<{ arg: string; subtitle: string }> };
      const pdfItem = filterJson.items.find((item) => item.arg === "pdf");
      assert.ok(pdfItem);
      assert.match(pdfItem.subtitle, /\(2 pages\)/);

      const missingPdf = path.join(d, "missing.pdf");
      const uiResponse = await buildResponse(
        "init",
        "pdf",
        "85",
        "0",
        "1",
        [firstPdf, secondPdf, missingPdf],
      );
      const uiUpdate = uiResponse.update as { ids: { summary_label: { text: string } } };
      assert.match(uiUpdate.ids.summary_label.text, /\(2 pages\)/);
    });
  });

  it("ui_bridge reports failed inputs in a saved PDF aggregate", () => {
    withTempDir((d) => {
      const png = copyFixture("png", d);
      const missing = path.join(d, "missing.png");
      const bridge = path.join(WORKFLOW_DIR, "convert.alfredui", "scripts", "bridge.sh");
      const response = JSON.parse(
        execFileSync(
          bridge,
          ["convert", "pdf", "85", "0", "1", "max_size_mb=", png, missing],
          { encoding: "utf8" },
        ),
      ) as {
        update: {
          ids: {
            status_label: { text: string; colour: string };
            file_list: {
              data: {
                src: Array<{
                  "row_title.text": string;
                  "row_detail.text": string;
                  "row_detail.colour": string;
                }>;
              };
            };
          };
        };
      };

      const { status_label: status, file_list: list } = response.update.ids;
      assert.match(status.text, /^✓ Saved alpha-p3\.pdf \(.*\) · 1 page · 1 failed$/);
      assert.equal(status.colour, "systemRedColor");
      assert.equal(fs.existsSync(path.join(d, "alpha-p3.pdf")), true);

      assert.equal(list.data.src.length, 2);
      assert.equal(list.data.src[0]["row_title.text"], "alpha-p3.png  →  alpha-p3.pdf");
      assert.match(list.data.src[0]["row_detail.text"], /^✓ Page 1:/);
      assert.equal(list.data.src[0]["row_detail.colour"], "systemGreenColor");
      assert.equal(list.data.src[1]["row_title.text"], "missing.png");
      assert.match(list.data.src[1]["row_detail.text"], /^✗ /);
      assert.equal(list.data.src[1]["row_detail.colour"], "systemRedColor");
    });
  });

  it("plans PDF optimize, smaller PDF, and page image exports", () => {
    const withPdfTools: AvailableTools = {
      ...tools,
      gs: "/opt/homebrew/bin/gs",
      pdftoppm: "/opt/homebrew/bin/pdftoppm",
      pdfinfo: "/opt/homebrew/bin/pdfinfo",
    };
    const pdfInfo: MediaInfo = {
      path: "/tmp/deck.pdf",
      filename: "deck.pdf",
      sizeBytes: 3_000_000,
      ext: "pdf",
      formatName: "pdf",
      mediaKind: "pdf",
      width: 612,
      height: 792,
      pageCount: 4,
      durationSec: null,
      hasAudio: false,
      hasAlpha: false,
      isAnimated: false,
      iccProfile: null,
      error: null,
    };

    const optPlan = planBatch([pdfInfo], { mode: "optimize", targetFormat: "optimize" }, withPdfTools, () => false)[0];
    assert.equal(optPlan.blockingError, null);
    assert.equal(optPlan.outputFilename, "deck-optimized.pdf");
    assert.equal(optPlan.modeLabel, "PDF · Best-effort");

    const smallerPlan = planBatch(
      [pdfInfo],
      { mode: "convert", targetFormat: "pdf", maxSizeMb: validMaxSizeMb("1") },
      withPdfTools,
      () => false,
    )[0];
    assert.equal(smallerPlan.blockingError, null);
    assert.equal(smallerPlan.outputFilename, "deck-smaller.pdf");
    assert.match(smallerPlan.modeLabel, /^PDF · ≤.*\/page$/);

    const pngPagesPlan = planBatch([pdfInfo], { mode: "convert", targetFormat: "png" }, withPdfTools, () => false)[0];
    assert.equal(pngPagesPlan.blockingError, null);
    assert.equal(pngPagesPlan.outputFilename, "deck-page-01..04.png");

    const badPlan = planBatch([pdfInfo], { mode: "convert", targetFormat: "webm" }, withPdfTools, () => false)[0];
    assert.ok(badPlan.blockingError);
    assert.match(badPlan.blockingError, /Cannot convert PDF to WebM/);

    const gsEbook = buildGsOptimizeArgs("/tmp/in.pdf", "/tmp/out.pdf", 85, false);
    assert.ok(gsEbook.includes("-dPDFSETTINGS=/ebook"));
    const gsLossless = buildGsOptimizeArgs("/tmp/in.pdf", "/tmp/out.pdf", null, true);
    assert.ok(gsLossless.includes("-dDownsampleColorImages=false"));
  });

  it("optimizes PDF, shrinks PDF with max MB cap, and exports PDF pages to PNG and JPEG", async (t) => {
    if (!tools.gs && !tools.pdftoppm) {
      t.skip("Neither gs nor pdftoppm installed");
      return;
    }
    await withTempDir(async (d) => {
      // Build a 2-page PDF from our high-quality JPEG fixture
      const jpgBuf = fs.readFileSync(fixtures.jpg);
      const hdr = parseJpegHeader(jpgBuf);
      assert.ok(hdr);
      const pdfPath = path.join(d, "sample deck.pdf");
      const rawPdf = buildPdfFromJpegs([
        { jpegBytes: jpgBuf, ...hdr },
        { jpegBytes: jpgBuf, ...hdr },
      ]);
      fs.writeFileSync(pdfPath, rawPdf);

      const probed = await probeMedia(pdfPath, tools);
      assert.equal(probed.mediaKind, "pdf");
      assert.equal(probed.formatName, "pdf");
      if (tools.pdfinfo) {
        assert.equal(probed.pageCount, 2);
      }

      // 1. convert_filter lists PDF formats (smaller PDF, PNG/JPEG/WebP pages, optimize)
      const filterOut = execFileSync(
        process.execPath,
        [path.join(WORKFLOW_DIR, "bin", "convert_filter.ts")],
        { encoding: "utf8", env: { ...process.env, selected_files: pdfPath } },
      );
      const filterJson = JSON.parse(filterOut) as {
        items: Array<{ uid: string; arg: string; title: string }>;
      };
      const pdfArgs = filterJson.items.filter((i) => i.uid !== "convert-help").map((i) => i.arg);
      assert.deepEqual(pdfArgs, ["pdf", "png", "jpeg", "webp", "avif", "heic", "tiff", "optimize"]);
      assert.equal(filterJson.items[0].title, "Convert to Smaller PDF (.pdf)");
      assert.equal(filterJson.items[1].title, "Convert Pages to PNG (.png)");
      assert.ok(filterJson.items.find((i) => i.arg === "jpeg")?.title.endsWith("(.jpg)"));

      const imagePdfOut = execFileSync(
        process.execPath,
        [path.join(WORKFLOW_DIR, "bin", "convert_filter.ts")],
        { encoding: "utf8", env: { ...process.env, selected_files: `${pdfPath}\t${fixtures.jpg}` } },
      );
      const imagePdf = JSON.parse(imagePdfOut) as { items: Array<{ uid: string; arg: string }> };
      assert.deepEqual(
        imagePdf.items.filter((i) => i.uid !== "convert-help").map((i) => i.arg),
        ["pdf", "webp", "jpeg", "png", "avif", "heic", "tiff", "optimize"],
      );

      const videoPath = path.join(d, "screen-recording.mp4");
      fs.writeFileSync(videoPath, Buffer.alloc(2048));
      const pdfVideoOut = execFileSync(
        process.execPath,
        [path.join(WORKFLOW_DIR, "bin", "convert_filter.ts")],
        { encoding: "utf8", env: { ...process.env, selected_files: `${pdfPath}\t${videoPath}` } },
      );
      const pdfVideo = JSON.parse(pdfVideoOut) as { items: Array<{ uid: string; arg: string }> };
      assert.deepEqual(
        pdfVideo.items.filter((i) => i.uid !== "convert-help").map((i) => i.arg),
        ["webp", "optimize"],
      );

      // 2. Optimize PDF via optimize_action.ts
      if (tools.gs) {
        const optOut = execFileSync(
          process.execPath,
          [path.join(WORKFLOW_DIR, "bin", "optimize_action.ts"), pdfPath],
          { encoding: "utf8" },
        );
        const optPayload = JSON.parse(optOut) as {
          alfredworkflow: { arg: string; variables: { notif_title: string } };
        };
        assert.match(optPayload.alfredworkflow.variables.notif_title, /Optimized|Skipped/);
        if (optPayload.alfredworkflow.arg) {
          assert.ok(fs.existsSync(optPayload.alfredworkflow.arg));
          assert.ok(fs.statSync(optPayload.alfredworkflow.arg).size < rawPdf.length);
        }
      }

      // 3. Convert PDF -> Smaller PDF with Max MB cap via executePdfBatch
      const maxSizeMb = validMaxSizeMb("0.03");
      const shrinkCfg: OperationConfig = {
        mode: "convert",
        targetFormat: "pdf",
        quality: parseQuality("85", "pdf"),
        // A size cap alone; metadata removal is covered separately.
        keepExif: true,
        maxSizeMb,
      };
      const shrinkPlans = planBatch([probed], shrinkCfg, tools);
      const shrinkRes = await executePdfBatch(shrinkPlans, shrinkCfg, tools, false);
      assert.equal(shrinkRes.status, "ok");
      assert.equal(shrinkRes.pageCount, 2);
      assert.ok(shrinkRes.outputPath);
      assert.equal(shrinkRes.outputFilename, "sample deck-smaller.pdf");
      assert.ok(shrinkRes.outputBytes !== null);
      assert.ok(
        shrinkRes.outputBytes <= Math.round(maxSizeMb * 1024 * 1024),
        `Expected shrunk PDF (${shrinkRes.outputBytes} B) <= ${Math.round(maxSizeMb * 1024 * 1024)} B`,
      );
      const shrunkBytes = fs.readFileSync(shrinkRes.outputPath);
      assert.equal(shrunkBytes.subarray(0, 8).toString("ascii"), "%PDF-1.4");
      assert.match(shrunkBytes.toString("latin1"), /\/Count 2/);

      // 4. Convert PDF -> sequence of PNGs per page via convert_action.ts
      const pngOut = execFileSync(
        process.execPath,
        [path.join(WORKFLOW_DIR, "bin", "convert_action.ts"), "png"],
        { encoding: "utf8", env: { ...process.env, selected_files: pdfPath } },
      );
      const pngPayload = JSON.parse(pngOut) as {
        alfredworkflow: { arg: string; variables: { notif_title: string; notif_text: string } };
      };
      assert.match(pngPayload.alfredworkflow.variables.notif_title, /Converted/);
      assert.match(pngPayload.alfredworkflow.variables.notif_text, /Saved 2 files/);
      assert.ok(fs.existsSync(path.join(d, "sample deck-page-01.png")));
      assert.ok(fs.existsSync(path.join(d, "sample deck-page-02.png")));

      // 5. Convert PDF -> sequence of JPEGs per page via convert_action.ts
      const jpgOut = execFileSync(
        process.execPath,
        [path.join(WORKFLOW_DIR, "bin", "convert_action.ts"), "jpeg"],
        { encoding: "utf8", env: { ...process.env, selected_files: pdfPath } },
      );
      const jpgPayload = JSON.parse(jpgOut) as {
        alfredworkflow: { arg: string; variables: { notif_text: string } };
      };
      assert.match(jpgPayload.alfredworkflow.variables.notif_text, /Saved 2 files/);
      assert.ok(fs.existsSync(path.join(d, "sample deck-page-01.jpg")));
      assert.ok(fs.existsSync(path.join(d, "sample deck-page-02.jpg")));

      const bridgePdfPath = path.join(d, "bridge-export.pdf");
      fs.copyFileSync(pdfPath, bridgePdfPath);
      const pageUiJson = JSON.parse(
        execFileSync(
          path.join(WORKFLOW_DIR, "convert.alfredui", "scripts", "bridge.sh"),
          ["convert", "png", "86", "0", "1", bridgePdfPath],
          { encoding: "utf8" },
        ),
      ) as {
        update: {
          ids: {
            file_list: {
              data: {
                src: Array<{ "row_title.text": string; "row_detail.text": string }>;
              };
            };
            status_label: { text: string };
          };
        };
      };
      const pageRow = pageUiJson.update.ids.file_list.data.src[0];
      assert.match(pageRow["row_title.text"], /bridge-export-page-01\.png/);
      assert.match(pageRow["row_detail.text"], /✓ Saved 2 files/);
      assert.match(pageUiJson.update.ids.status_label.text, /✓ 1 saved/);
      assert.ok(fs.existsSync(path.join(d, "bridge-export-page-01.png")));
      assert.ok(fs.existsSync(path.join(d, "bridge-export-page-02.png")));

      // 6. ui_bridge init/measure for PDF
      const bridge = path.join(WORKFLOW_DIR, "convert.alfredui", "scripts", "bridge.sh");
      const initJson = JSON.parse(
        execFileSync(bridge, ["init", "webp", "86", "0", "1", "max_size_mb=1", `format:pdf\t${pdfPath}`], {
          encoding: "utf8",
        }),
      ) as {
        variables: { target_format: string };
        update: {
          ids: {
            max_size_field: { hidden: boolean };
            convert_btn: { text: string };
            summary_label: { text: string };
          };
        };
      };
      assert.equal(initJson.variables.target_format, "pdf");
      assert.equal(initJson.update.ids.max_size_field.hidden, false);
      const unsupportedPdfFormat = JSON.parse(
        execFileSync(bridge, ["init", "gif", "85", "0", "1", "max_size_mb=", pdfPath], { encoding: "utf8" }),
      ) as { variables: { target_format: string } };
      assert.equal(unsupportedPdfFormat.variables.target_format, "pdf");

      const pdfVideoInit = JSON.parse(
        execFileSync(
          bridge,
          ["init", "gif", "85", "0", "1", "max_size_mb=", pdfPath, videoPath],
          { encoding: "utf8" },
        ),
      ) as { variables: { target_format: string } };
      assert.equal(pdfVideoInit.variables.target_format, "optimize");
      assert.equal(initJson.update.ids.convert_btn.text, "Create Smaller PDF");
      assert.match(initJson.update.ids.summary_label.text, /Max 1 MB/);
    });
  });
  it("embeds PNG and JPEG pages losslessly with orientation, palette, and alpha", () => {
    const crcTable = Array.from({ length: 256 }, (_, n) => {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      return c >>> 0;
    });
    const crc32 = (buf: Buffer): number => {
      let c = 0xffffffff;
      for (const byte of buf) c = crcTable[(c ^ byte) & 0xff] ^ (c >>> 8);
      return (c ^ 0xffffffff) >>> 0;
    };
    const chunk = (type: string, data: Buffer): Buffer => {
      const len = Buffer.alloc(4);
      len.writeUInt32BE(data.length);
      const typed = Buffer.concat([Buffer.from(type, "latin1"), data]);
      const crc = Buffer.alloc(4);
      crc.writeUInt32BE(crc32(typed));
      return Buffer.concat([len, typed, crc]);
    };
    const png = (w: number, h: number, colorType: number, depth: number, rows: Buffer[], extra: Buffer[] = []): Buffer => {
      const ihdr = Buffer.alloc(13);
      ihdr.writeUInt32BE(w, 0);
      ihdr.writeUInt32BE(h, 4);
      ihdr[8] = depth;
      ihdr[9] = colorType;
      const raw = Buffer.concat(rows.map((row) => Buffer.concat([Buffer.from([0]), row])));
      return Buffer.concat([
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
        chunk("IHDR", ihdr),
        ...extra,
        chunk("IDAT", zlib.deflateSync(raw)),
        chunk("IEND", Buffer.alloc(0)),
      ]);
    };

    // Opaque RGB reuses the PNG's compressed IDAT stream verbatim.
    const rgbPng = png(2, 1, 2, 8, [Buffer.from([255, 0, 0, 0, 0, 255])]);
    const rgb = pdfImageFromPng(rgbPng);
    assert.ok(rgb);
    assert.equal(rgb.softMask, null);
    assert.equal(rgb.image.filter, "FlateDecode");
    assert.match(rgb.image.decodeParms ?? "", /\/Predictor 15 \/Colors 3 \/BitsPerComponent 8 \/Columns 2/);

    // Palette PNGs keep their palette as an /Indexed color space.
    const palette = pdfImageFromPng(
      png(2, 1, 3, 8, [Buffer.from([0, 1])], [chunk("PLTE", Buffer.from([255, 0, 0, 0, 255, 0]))]),
    );
    assert.ok(palette);
    assert.equal(palette.colorSpace.kind, "indexed");

    // RGBA splits into color + soft mask whose decoded bytes match the source exactly.
    const rgba = pdfImageFromPng(png(2, 1, 6, 8, [Buffer.from([10, 20, 30, 128, 40, 50, 60, 255])]));
    assert.ok(rgba?.softMask);
    const unpredict = (data: Buffer, rowBytes: number, bpp: number): number[] => {
      const inflated = zlib.inflateSync(data);
      const out: number[] = [];
      for (let i = 0, y = 0; i < inflated.length; i += rowBytes + 1, y++) {
        const filter = inflated[i];
        for (let x = 0; x < rowBytes; x++) {
          const left = x >= bpp ? out[y * rowBytes + x - bpp] : 0;
          const up = y > 0 ? out[(y - 1) * rowBytes + x] : 0;
          const upLeft = y > 0 && x >= bpp ? out[(y - 1) * rowBytes + x - bpp] : 0;
          const p = left + up - upLeft;
          const paeth =
            Math.abs(p - left) <= Math.abs(p - up) && Math.abs(p - left) <= Math.abs(p - upLeft)
              ? left
              : Math.abs(p - up) <= Math.abs(p - upLeft) ? up : upLeft;
          const predictor = [0, left, up, (left + up) >> 1, paeth][filter];
          out.push((inflated[i + 1 + x] + predictor) & 0xff);
        }
      }
      return out;
    };
    assert.deepEqual(unpredict(rgba.image.data, 6, 3), [10, 20, 30, 40, 50, 60]);
    assert.deepEqual(unpredict(rgba.softMask.data, 2, 1), [128, 255]);

    // Fully opaque alpha drops the soft mask; tRNS and interlaced PNGs need a re-encode first.
    assert.equal(pdfImageFromPng(png(1, 1, 6, 8, [Buffer.from([1, 2, 3, 255])]))?.softMask, null);
    assert.equal(
      pdfImageFromPng(png(1, 1, 2, 8, [Buffer.from([1, 2, 3])], [chunk("tRNS", Buffer.from([0, 1, 0, 2, 0, 3]))])),
      null,
    );

    // JPEG passthrough reads EXIF orientation and draws rotated pages upright.
    const jpgBuf = fs.readFileSync(fixtures.jpg);
    const info = parseJpegInfo(jpgBuf);
    assert.ok(info);
    const jpegPage = pdfImageFromJpeg(jpgBuf);
    assert.ok(jpegPage);
    assert.equal(jpegPage.image.data, jpgBuf);
    assert.equal(jpegPage.orientation, info.orientation);
    assert.deepEqual(orientationMatrix(6, 180, 320), [0, -320, 180, 0, 0, 320]);
    const rotatedPdf = buildPdfFromImages([{ ...jpegPage, orientation: 6 }]).toString("latin1");
    assert.match(rotatedPdf, /\/MediaBox \[0 0 180 320\]/);
    assert.match(rotatedPdf, /q 0 -320 180 0 0 320 cm \/Im0 Do Q/);

    const mixedPdf = buildPdfFromImages([jpegPage, rgb, palette, rgba]);
    assert.ok(mixedPdf.includes(jpgBuf), "JPEG bytes must be embedded verbatim");
    assert.match(mixedPdf.toString("latin1"), /\/Count 4/);
    assert.match(mixedPdf.toString("latin1"), /\/SMask \d+ 0 R/);
  });

  it("renders scanned PDF pages at their native image resolution", () => {
    const listing = [
      "page   num  type   width height color comp bpc  enc interp  object ID x-ppi y-ppi size ratio",
      "--------------------------------------------------------------------------------------------",
      "   1     0 image    1877  2481  rgb     3   8  jpeg   yes        8  0    72    72  352K 2.6%",
      "   2     1 image     918  1188  icc     3   8  image  no        63  0   142   142  273K 8.6%",
      "   2     2 smask     918  1188  gray    1   8  image  no        64  0   142   142  2K 0.1%",
      "   3     3 image    9000  9000  rgb     3   8  jpeg   no        70  0   900   900  9M 1%",
    ].join("\n");
    const ppi = parsePdfImagePpi(listing);
    assert.deepEqual([...ppi.entries()], [[1, 72], [2, 142], [3, 900]]);
    assert.equal(choosePageRenderDpi(ppi.get(1)), 72);
    assert.equal(choosePageRenderDpi(ppi.get(2)), 142);
    assert.equal(choosePageRenderDpi(ppi.get(3)), 300);
    assert.equal(choosePageRenderDpi(undefined), 150);
  });

  it("combines PDFs and images losslessly by default and keeps re-encoded PDFs from growing", async (t) => {
    if (!tools.qpdf && !tools.pdfunite && !tools.gs) {
      t.skip("No PDF join tool installed");
      return;
    }
    await withTempDir(async (d) => {
      // Low-quality 72 PPI "scans": the old pipeline rendered them at 150 DPI and re-encoded at q85.
      const scanJpg = path.join(d, "scan.jpg");
      execFileSync("sips", ["-s", "format", "jpeg", "-s", "formatOptions", "30", "-Z", "1200", fixtures.jpg, "--out", scanJpg]);
      const scanBytes = fs.readFileSync(scanJpg);
      const scanHdr = parseJpegHeader(scanBytes);
      assert.ok(scanHdr);
      const scanA = path.join(d, "scan a.pdf");
      const scanB = path.join(d, "scan b.pdf");
      fs.writeFileSync(scanA, buildPdfFromJpegs([{ jpegBytes: scanBytes, ...scanHdr }]));
      fs.writeFileSync(scanB, buildPdfFromJpegs([{ jpegBytes: scanBytes, ...scanHdr }, { jpegBytes: scanBytes, ...scanHdr }]));
      const inputBytes = fs.statSync(scanA).size + fs.statSync(scanB).size;

      // 1. Two PDFs: Convert lists "Combine into PDF" first, lossless by default, no "Smaller" option.
      const filterJson = JSON.parse(
        execFileSync(process.execPath, [path.join(WORKFLOW_DIR, "bin", "convert_filter.ts")], {
          encoding: "utf8",
          env: { ...process.env, selected_files: `${scanA}\t${scanB}` },
        }),
      ) as {
        items: Array<{
          arg: string;
          title: string;
          subtitle: string;
          variables?: Record<string, string>;
          mods?: { alt?: { arg: string; subtitle: string } };
        }>;
      };
      const combine = filterJson.items[0];
      assert.equal(combine.arg, "pdf");
      assert.equal(combine.title, "Combine into PDF (.pdf)");
      assert.equal(combine.variables?.lossless, "1");
      assert.match(combine.subtitle, /Lossless, full resolution/);
      assert.equal(combine.mods?.alt?.arg, `format:pdf\t${scanA}\t${scanB}`);
      assert.match(combine.mods?.alt?.subtitle ?? "", /quality .* max MB/);
      assert.ok(!filterJson.items.some((item) => /Smaller/.test(item.title)));

      // 2. ↩︎ joins the PDFs without touching page content.
      const joinPayload = JSON.parse(
        execFileSync(process.execPath, [path.join(WORKFLOW_DIR, "bin", "convert_action.ts"), "pdf"], {
          encoding: "utf8",
          env: { ...process.env, selected_files: `${scanA}\t${scanB}`, lossless: "1" },
        }),
      ) as { alfredworkflow: { arg: string; variables: { notif_title: string } } };
      assert.match(joinPayload.alfredworkflow.variables.notif_title, /Created PDF \(3 pages\)/);
      const joined = fs.readFileSync(joinPayload.alfredworkflow.arg);
      assert.ok(joined.includes(scanBytes), "Joined PDF must keep the original JPEG stream");
      assert.ok(joined.length <= inputBytes + 4096, `Joined ${joined.length} B vs inputs ${inputBytes} B`);

      // 3. Images + PDF: full-resolution JPEG passthrough plus the original PDF pages, in order.
      const png = copyFixture("png", d);
      const jpg = copyFixture("jpg", d);
      const mixedFilter = JSON.parse(
        execFileSync(process.execPath, [path.join(WORKFLOW_DIR, "bin", "convert_filter.ts")], {
          encoding: "utf8",
          env: { ...process.env, selected_files: `${jpg}\t${scanA}\t${png}` },
        }),
      ) as { items: Array<{ arg: string; title: string; variables?: Record<string, string> }> };
      assert.equal(mixedFilter.items[0].arg, "pdf");
      assert.equal(mixedFilter.items[0].title, "Combine into PDF (.pdf)");
      assert.equal(mixedFilter.items[0].variables?.lossless, "1");

      const mixedItems = await Promise.all([jpg, scanA, png].map((file) => probeMedia(file, tools)));
      const losslessCfg: OperationConfig = { mode: "convert", targetFormat: "pdf", lossless: true, keepExif: true };
      const mixedPlans = planBatch(mixedItems, losslessCfg, tools);
      assert.ok(mixedPlans.every((plan) => plan.lossless && plan.modeLabel === "PDF · Lossless"));
      const mixed = await executePdfBatch(mixedPlans, losslessCfg, tools);
      assert.equal(mixed.status, "ok", mixed.message);
      assert.equal(mixed.pageCount, 3);
      assert.equal(mixed.outputFilename, "combined-3.pdf");
      assert.deepEqual(mixed.pageResults.map((r) => r.pageNumber), [1, 2, 3]);
      assert.match(mixed.pageResults[1].message, /kept original \(lossless\)/);
      const mixedBytes = fs.readFileSync(mixed.outputPath ?? "");
      assert.ok(mixedBytes.includes(fs.readFileSync(jpg)), "Image JPEG must be embedded verbatim");
      assert.ok(mixedBytes.includes(scanBytes), "PDF page images must be kept verbatim");
      if (tools.pdfinfo) {
        assert.match(execFileSync(tools.pdfinfo, [mixed.outputPath ?? ""], { encoding: "utf8" }), /Pages:\s+3/);
      }

      // 4. Advanced mode (q85, no cap) must not inflate scans: the old pipeline grew them ~4x.
      if (tools.pdftoppm || tools.gs) {
        const items = await Promise.all([scanA, scanB].map((file) => probeMedia(file, tools)));
        const lossyCfg: OperationConfig = {
          mode: "convert",
          targetFormat: "pdf",
          quality: parseQuality("85", "pdf"),
          // The UI default. Stripping metadata never reuses originals, so it can grow scans.
          keepExif: true,
        };
        const lossy = await executePdfBatch(planBatch(items, lossyCfg, tools), lossyCfg, tools, true);
        assert.equal(lossy.status, "ok", lossy.message);
        assert.equal(lossy.pageCount, 3);
        assert.ok(lossy.outputBytes !== null && lossy.outputBytes <= inputBytes + 4096,
          `Re-encoded ${lossy.outputBytes} B must not exceed inputs ${inputBytes} B`);

        // A max-MB cap in advanced mode still shrinks below the inputs.
        const capCfg: OperationConfig = { ...lossyCfg, maxSizeMb: validMaxSizeMb(String((inputBytes * 0.5) / (1024 * 1024))) };
        const capped = await executePdfBatch(planBatch(items, capCfg, tools), capCfg, tools, true);
        assert.equal(capped.status, "ok", capped.message);
        assert.ok(capped.outputBytes !== null && capped.outputBytes <= inputBytes * 0.5,
          `Capped ${capped.outputBytes} B must fit ${Math.round(inputBytes * 0.5)} B`);
      }

      // 5. ⌥↩ advanced UI starts lossy so quality and Max MB are editable; Lossless disables Max MB.
      const bridge = path.join(WORKFLOW_DIR, "convert.alfredui", "scripts", "bridge.sh");
      interface AdvancedUi {
        variables: { lossless: string; quality: string };
        update: {
          ids: {
            lossless_check: { enabled: boolean; checked: boolean };
            quality_field: { enabled: boolean };
            max_size_field: { hidden: boolean; enabled: boolean };
            summary_label: { text: string };
          };
        };
      }
      const advanced = JSON.parse(
        execFileSync(bridge, ["init", "pdf", "85", "1", "1", "max_size_mb=", `format:pdf\t${scanA}\t${scanB}`], {
          encoding: "utf8",
        }),
      ) as AdvancedUi;
      assert.equal(advanced.variables.lossless, "0");
      assert.equal(advanced.variables.quality, "85");
      assert.equal(advanced.update.ids.lossless_check.enabled, true);
      assert.equal(advanced.update.ids.quality_field.enabled, true);
      assert.equal(advanced.update.ids.max_size_field.enabled, true);

      const losslessUi = JSON.parse(
        execFileSync(bridge, ["refresh", "pdf", "85", "1", "1", "max_size_mb=1", scanA, scanB], { encoding: "utf8" }),
      ) as AdvancedUi;
      assert.equal(losslessUi.update.ids.lossless_check.checked, true);
      assert.equal(losslessUi.update.ids.quality_field.enabled, false);
      assert.equal(losslessUi.update.ids.max_size_field.enabled, false);
      assert.match(losslessUi.update.ids.summary_label.text, /Lossless join/);
    });
  });

  it("plans lossless PDF joins without page renderers and blocks when no join tool exists", () => {
    const pdf = (name: string): MediaInfo => ({
      path: `/tmp/${name}`,
      filename: name,
      sizeBytes: 100_000,
      ext: "pdf",
      formatName: "pdf",
      mediaKind: "pdf",
      width: 612,
      height: 792,
      pageCount: 1,
      durationSec: null,
      hasAudio: false,
      hasAlpha: false,
      isAnimated: false,
      iccProfile: null,
      error: null,
    });
    const noPdfTools: AvailableTools = {
      ...tools,
      gs: null,
      qpdf: null,
      pdftoppm: null,
      pdfunite: null,
      magick: null,
    };
    const cfg: OperationConfig = { mode: "convert", targetFormat: "pdf", lossless: true };
    const blocked = planBatch([pdf("a.pdf"), pdf("b.pdf")], cfg, noPdfTools, () => false);
    assert.match(blocked[0].blockingError ?? "", /brew install poppler/);

    const unitedOnly = planBatch([pdf("a.pdf"), pdf("b.pdf")], cfg, { ...noPdfTools, pdfunite: "/opt/homebrew/bin/pdfunite" }, () => false);
    assert.deepEqual(unitedOnly.map((plan) => plan.blockingError), [null, null]);
    assert.deepEqual(unitedOnly.map((plan) => plan.modeLabel), ["PDF · Lossless", "PDF · Lossless"]);

    // A max-MB target always re-encodes, even when lossless was requested.
    const capped = planBatch([pdf("a.pdf")], { ...cfg, maxSizeMb: validMaxSizeMb("1") }, tools, () => false);
    assert.equal(capped[0].lossless, false);
  });

  it("resolves ordinary ffmpeg and keg-only ffmpeg-full (and ffprobe) without polluting other tools", async () => {
    assert.deepEqual(FFMPEG_FALLBACK_PATHS, [
      "/opt/homebrew/opt/ffmpeg-full/bin",
      "/usr/local/opt/ffmpeg-full/bin",
    ]);

    const makeExec = (dir: string, name: string, mode = 0o755): string => {
      fs.mkdirSync(dir, { recursive: true });
      const filePath = path.join(dir, name);
      fs.writeFileSync(filePath, "#!/bin/sh\nexit 0\n");
      fs.chmodSync(filePath, mode);
      return filePath;
    };

    await withTempDir(async (root) => {
      const envBin = path.join(root, "env-bin");
      const searchBin = path.join(root, "brew-bin");
      const fullBin = path.join(root, "ffmpeg-full-bin");
      const emptyBin = path.join(root, "empty-bin");
      fs.mkdirSync(emptyBin, { recursive: true });

      const fullFfmpeg = makeExec(fullBin, "ffmpeg");
      const fullFfprobe = makeExec(fullBin, "ffprobe");
      makeExec(fullBin, "cwebp");

      // Minimal Alfred-like PATH: falls back to keg-only ffmpeg-full for ffmpeg/ffprobe only.
      const fallbackDetected = detectTools({
        envPath: "/usr/bin:/bin",
        searchPaths: [emptyBin],
        ffmpegFallbackPaths: [fullBin],
      });
      assert.equal(fallbackDetected.ffmpeg, fullFfmpeg);
      assert.equal(fallbackDetected.ffprobe, fullFfprobe);
      assert.equal(fallbackDetected.cwebp, null);

      // Non-executable ordinary ffmpeg is skipped in favor of usable ffmpeg-full.
      makeExec(searchBin, "ffmpeg", 0o644);
      const skipNonExec = detectTools({
        envPath: "",
        searchPaths: [searchBin],
        ffmpegFallbackPaths: [fullBin],
      });
      assert.equal(skipNonExec.ffmpeg, fullFfmpeg);
      assert.equal(skipNonExec.ffprobe, fullFfprobe);

      // Ordinary Homebrew ffmpeg/ffprobe in searchPaths take precedence over ffmpeg-full.
      const searchFfmpeg = makeExec(searchBin, "ffmpeg");
      const searchFfprobe = makeExec(searchBin, "ffprobe");
      const ordinaryDetected = detectTools({
        envPath: "",
        searchPaths: [searchBin],
        ffmpegFallbackPaths: [fullBin],
      });
      assert.equal(ordinaryDetected.ffmpeg, searchFfmpeg);
      assert.equal(ordinaryDetected.ffprobe, searchFfprobe);

      // Explicit PATH entry takes precedence over searchPaths and ffmpeg-full.
      const envFfmpeg = makeExec(envBin, "ffmpeg");
      const envFfprobe = makeExec(envBin, "ffprobe");
      const envDetected = detectTools({
        envPath: envBin,
        searchPaths: [searchBin],
        ffmpegFallbackPaths: [fullBin],
      });
      assert.equal(envDetected.ffmpeg, envFfmpeg);
      assert.equal(envDetected.ffprobe, envFfprobe);

      // Missing everywhere returns null and surfaces the accurate install error.
      const missingDetected = detectTools({
        envPath: "",
        searchPaths: [emptyBin],
        ffmpegFallbackPaths: [],
      });
      assert.equal(missingDetected.ffmpeg, null);
      assert.equal(missingDetected.ffprobe, null);

      const fakeVideo: MediaInfo = {
        path: path.join(root, "clip.mp4"),
        filename: "clip.mp4",
        sizeBytes: 1024,
        ext: "mp4",
        formatName: "mp4",
        mediaKind: "video",
        width: 160,
        height: 120,
        durationSec: 1,
        hasAudio: true,
        hasAlpha: false,
        isAnimated: true,
        iccProfile: null,
        error: null,
      };
      const cfg: OperationConfig = { mode: "optimize", targetFormat: "optimize" };
      const plan = planBatch([fakeVideo], cfg, missingDetected, () => false)[0];
      assert.equal(
        plan.blockingError,
        "Video conversion requires ffmpeg. Missing 'ffmpeg'. Install with: brew install ffmpeg (or brew install ffmpeg-full)",
      );
      const execResult = await executeItem(
        { ...plan, blockingError: null },
        cfg,
        missingDetected,
        false,
      );
      assert.equal(execResult.kind, "failed");
      assert.equal(
        execResult.message,
        "Video conversion requires ffmpeg. Missing 'ffmpeg'. Install with: brew install ffmpeg (or brew install ffmpeg-full)",
      );
    });
  });
});
