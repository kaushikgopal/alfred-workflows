/** End-to-end test suite for the native Blood Media Optimize & Convert Alfred 6 workflow. */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const TESTS_DIR = path.dirname(fileURLToPath(import.meta.url));
const WORKFLOW_DIR = path.resolve(TESTS_DIR, "..", "workflow");
const BIN_PATH = path.join(WORKFLOW_DIR, "bin", "media-optimize-convert");
const BRIDGE_PATH = path.join(WORKFLOW_DIR, "convert.alfredui", "scripts", "bridge.sh");

interface Fixtures {
  readonly png: string;
  readonly jpg: string;
  readonly gif: string;
  readonly largeGif: string;
  readonly staticGif: string;
}

interface AlfredPayload {
  alfredworkflow: {
    arg: string;
    variables: { notif_title: string; notif_text: string };
  };
}

interface FilterItem {
  uid: string;
  title: string;
  subtitle: string;
  match: string;
  arg: string;
  valid: boolean;
  variables?: Record<string, string>;
  mods?: {
    cmd?: { valid: boolean; arg: string; subtitle: string; variables?: Record<string, string> };
    alt?: { valid: boolean; arg: string; subtitle: string; variables?: Record<string, string> };
  };
}

interface UiRow {
  uid: string;
  "row_title.text": string;
  "row_detail.text": string;
  "row_detail.colour": string;
}

interface UiResponse {
  variables?: Record<string, string>;
  update: {
    relayout?: boolean;
    ids: {
      format_picker?: { selected: string };
      lossless_check?: { enabled: boolean; checked: boolean };
      quality_field?: { enabled: boolean; text?: string };
      max_size_label?: { hidden: boolean };
      max_size_field?: { hidden: boolean; enabled: boolean; text?: string };
      convert_btn?: { text: string };
      summary_label?: { text: string };
      warning_label?: { text: string; hidden: boolean };
      status_label?: { text: string; colour: string };
      file_list?: { data: { type: string; src: UiRow[] } };
    };
  };
}

function hasTool(name: string): boolean {
  const dirs = `${process.env.PATH ?? ""}:/opt/homebrew/bin:/usr/local/bin:/opt/homebrew/opt/ffmpeg-full/bin`.split(":");
  for (const d of dirs) {
    if (!d) continue;
    try {
      const p = path.join(d, name);
      fs.accessSync(p, fs.constants.X_OK);
      if (fs.statSync(p).isFile()) return true;
    } catch {
      // continue
    }
  }
  return false;
}

function runBin(args: readonly string[], env?: NodeJS.ProcessEnv, cwd?: string): string {
  return execFileSync(BIN_PATH, [...args], {
    encoding: "utf8",
    env: env ? { ...process.env, ...env } : process.env,
    cwd,
  });
}

function withTempDir<T>(fn: (dir: string) => T | Promise<T>): Promise<T> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "imgtools-e2e-"));
  return Promise.resolve(fn(dir)).finally(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });
}

function writeExecutable(file: string, script: string): string {
  fs.writeFileSync(file, `#!/bin/sh\nset -eu\n${script}\n`, { mode: 0o755 });
  fs.chmodSync(file, 0o755);
  return file;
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
}

// 5. Single-frame GIF
do {
    let ctx = CGContext(data: nil, width: 32, height: 32, bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
    ctx.setFillColor(red: 0.2, green: 0.4, blue: 0.8, alpha: 1.0)
    ctx.fill(CGRect(x: 0, y: 0, width: 32, height: 32))
    let url = URL(fileURLWithPath: dir + "/static.gif")
    let dest = CGImageDestinationCreateWithURL(url as CFURL, "com.compuserve.gif" as CFString, 1, nil)!
    CGImageDestinationAddImage(dest, ctx.makeImage()!, nil)
    precondition(CGImageDestinationFinalize(dest))
}
`;

  execFileSync("swift", ["-", tmpDir], { input: swiftCode, encoding: "utf8" });

  return {
    png: path.join(tmpDir, "alpha-p3.png"),
    jpg: path.join(tmpDir, "My Photo (2026) 'café' $1.jpg"),
    gif: path.join(tmpDir, "anim.gif"),
    largeGif: path.join(tmpDir, "large-anim.gif"),
    staticGif: path.join(tmpDir, "static.gif"),
  };
}

describe("Media Optimize & Convert workflow (Blood binary)", () => {
  let baseTmp: string;
  let fixtures: Fixtures;

  function copyFixture(key: keyof Fixtures, destDir: string): string {
    const src = fixtures[key];
    const dst = path.join(destDir, path.basename(src));
    fs.copyFileSync(src, dst);
    return dst;
  }

  before(() => {
    assert.ok(fs.existsSync(BIN_PATH), `Expected binary at ${BIN_PATH}`);
    baseTmp = fs.mkdtempSync(path.join(os.tmpdir(), "imgtools-blood-suite-"));
    fixtures = createFixtures(baseTmp);
  });

  after(() => {
    fs.rmSync(baseTmp, { recursive: true, force: true });
  });

  it("workflow plist, bridge.sh, and ui.json wire the Blood binary without node", () => {
    const plistJson = execFileSync(
      "plutil",
      ["-convert", "json", "-o", "-", path.join(WORKFLOW_DIR, "info.plist")],
      { encoding: "utf8" },
    );
    const plist = JSON.parse(plistJson) as {
      bundleid: string;
      objects: Array<{ type: string; config?: { name?: string; filetypes?: string[]; script?: string } }>;
    };
    assert.equal(plist.bundleid, "kau.sh.alfred.media-optimize-convert");
    const scripts = plist.objects.map((o) => o.config?.script ?? "").filter(Boolean);
    assert.ok(scripts.length === 3);
    for (const s of scripts) {
      assert.match(s, /\.\/bin\/media-optimize-convert\b/);
      assert.doesNotMatch(s, /\bnode\b/);
    }

    const actions = plist.objects.filter((o) => o.type === "alfred.workflow.trigger.action");
    assert.deepEqual(new Set(actions.map((a) => a.config?.name)), new Set(["Optimize", "Convert"]));
    for (const action of actions) {
      const fts = new Set(action.config?.filetypes ?? []);
      assert.ok(fts.has("+public.image"));
      assert.ok(fts.has("+public.movie"));
      assert.ok(fts.has("+com.adobe.pdf"));
    }

    const bridgeSh = fs.readFileSync(BRIDGE_PATH, "utf8");
    assert.match(bridgeSh, /media-optimize-convert"\s+ui\s+"\$@"/);
    assert.doesNotMatch(bridgeSh, /\bnode\b/);

    const ui = JSON.parse(
      fs.readFileSync(path.join(WORKFLOW_DIR, "convert.alfredui", "ui.json"), "utf8"),
    ) as Record<string, unknown>;
    assert.ok("window" in ui);
    assert.ok("variablesconfig" in ui);
  });

  it("writes Alfred notification payloads without trailing newlines on empty input", () => {
    const optOut = runBin(["optimize-action"]);
    const convOut = runBin(["convert-action", "webp"], { selected_files: "" });
    assert.equal(optOut.endsWith("\n"), false);
    assert.equal(convOut.endsWith("\n"), false);
    assert.deepEqual(JSON.parse(optOut), {
      alfredworkflow: {
        arg: "",
        variables: { notif_title: "Optimize", notif_text: "No media files were passed." },
      },
    });
    assert.deepEqual(JSON.parse(convOut), {
      alfredworkflow: {
        arg: "",
        variables: { notif_title: "Convert", notif_text: "No media files were passed." },
      },
    });

    const filterOut = runBin(["convert-filter"], { selected_files: "" });
    const parsedFilter = JSON.parse(filterOut) as { items: FilterItem[] };
    assert.equal(parsedFilter.items[0].uid, "no-files");
    assert.equal(parsedFilter.items[0].valid, false);
  });

  it("convert-filter lists media-appropriate formats and disables lossless for videos", async () => {
    await withTempDir((d) => {
      const png = copyFixture("png", d);
      const mp4 = path.join(d, "clip.mp4");
      fs.writeFileSync(mp4, Buffer.alloc(2048));

      const imgParsed = JSON.parse(runBin(["convert-filter"], { selected_files: png })) as { items: FilterItem[] };
      const imgFormats = imgParsed.items.filter((i) => i.uid !== "convert-help");
      assert.deepEqual(imgFormats.map((i) => i.arg), [
        "webp", "jpeg", "png", "pdf", "avif", "heic", "gif", "tiff", "optimize",
      ]);
      assert.equal(imgFormats[0].mods?.alt?.arg, `format:webp\t${png}`);
      assert.ok(imgFormats[0].mods?.cmd?.valid);

      const helpRow = imgParsed.items.find((i) => i.uid === "convert-help");
      assert.ok(helpRow);
      assert.equal(helpRow.valid, false);
      assert.match(helpRow.match, /\?/);

      const vidParsed = JSON.parse(runBin(["convert-filter"], { selected_files: mp4 })) as { items: FilterItem[] };
      const vidFormats = vidParsed.items.filter((i) => i.uid !== "convert-help");
      assert.deepEqual(vidFormats.map((i) => i.arg), ["webm", "gif", "mp4", "webp", "mov", "optimize"]);
      for (const item of vidFormats) {
        assert.equal(item.mods?.cmd, undefined, item.uid);
        assert.equal(item.variables?.lossless ?? "0", "0", item.uid);
        assert.doesNotMatch(item.subtitle, /Lossless/, item.uid);
      }

      const mixedParsed = JSON.parse(runBin(["convert-filter"], { selected_files: `${png}\t${mp4}` })) as { items: FilterItem[] };
      assert.deepEqual(
        mixedParsed.items.filter((i) => i.uid !== "convert-help").map((i) => i.arg),
        ["webp", "gif", "optimize"],
      );
    });
  });

  it("optimize-action shrinks high-quality JPEG and preserves original", async () => {
    await withTempDir((d) => {
      const jpg = copyFixture("jpg", d);
      const origBytes = fs.readFileSync(jpg);
      const payload = JSON.parse(runBin(["optimize-action", jpg])) as AlfredPayload;
      assert.match(payload.alfredworkflow.variables.notif_title, /Optimized/);
      const optPath = payload.alfredworkflow.arg;
      assert.ok(fs.existsSync(optPath));
      assert.ok(fs.statSync(optPath).size < origBytes.length);
      assert.ok(fs.readFileSync(jpg).equals(origBytes));
    });
  });

  it("converts PNG and JPEG to WebP preserving Display P3 ICC, alpha, and collision safety", async (t) => {
    if (!hasTool("cwebp")) return t.skip("cwebp not installed");
    await withTempDir((d) => {
      const png = copyFixture("png", d);
      const out1 = JSON.parse(runBin(["convert-action", "webp"], { selected_files: png, lossless: "0" })) as AlfredPayload;
      assert.match(out1.alfredworkflow.variables.notif_title, /Converted/);
      assert.ok(out1.alfredworkflow.arg.endsWith("alpha-p3.webp"));
      assert.ok(fs.existsSync(out1.alfredworkflow.arg));

      const sipsOut = execFileSync("sips", ["-g", "hasAlpha", "-g", "profile", out1.alfredworkflow.arg], { encoding: "utf8" });
      assert.match(sipsOut, /hasAlpha:\s*yes/i);
      assert.match(sipsOut, /Display P3/);

      const out2 = JSON.parse(runBin(["convert-action", "webp"], { selected_files: png, lossless: "0" })) as AlfredPayload;
      assert.ok(out2.alfredworkflow.arg.endsWith("alpha-p3-2.webp"));
      assert.ok(fs.existsSync(out2.alfredworkflow.arg));
    });
  });

  it("preserves animation when converting animated GIF (including large first frame) to WebP", async (t) => {
    if (!hasTool("gif2webp") && !hasTool("magick")) return t.skip("gif2webp/magick unavailable");
    await withTempDir((d) => {
      const gif = copyFixture("gif", d);
      const largeGif = copyFixture("largeGif", d);
      assert.ok(fs.statSync(largeGif).size > 512 * 1024);

      for (const file of [gif, largeGif]) {
        const res = JSON.parse(runBin(["convert-action", "webp"], { selected_files: file, lossless: "0" })) as AlfredPayload;
        assert.match(res.alfredworkflow.variables.notif_title, /Converted/);
        const outBytes = fs.readFileSync(res.alfredworkflow.arg);
        assert.equal(outBytes.subarray(0, 4).toString("ascii"), "RIFF");
        assert.equal(outBytes.subarray(8, 12).toString("ascii"), "WEBP");
        assert.equal(outBytes.subarray(12, 16).toString("ascii"), "VP8X");
        assert.equal((outBytes[20] & 0x02) !== 0, true, `${path.basename(file)} output should be animated`);
      }
    });
  });

  it("warns and converts transparent PNG to JPEG", async () => {
    await withTempDir((d) => {
      const png = copyFixture("png", d);
      const initJson = JSON.parse(runBin(["ui", "init", "jpeg", "85", "0", "1", png])) as UiResponse;
      assert.match(initJson.update.ids.warning_label?.text ?? "", /transparency/i);

      const convJson = JSON.parse(runBin(["ui", "convert", "jpeg", "85", "0", "1", png])) as UiResponse;
      assert.match(convJson.update.ids.status_label?.text ?? "", /1 saved/);
      assert.ok(fs.existsSync(path.join(d, "alpha-p3.jpg")));
    });
  });

  it("shows skipped and failed optimization results through all adapters", async () => {
    await withTempDir((d) => {
      const png = copyFixture("png", d);
      const outPath = path.join(d, "alpha-p3-optimized.png");

      const runWithFakeOxipng = (dirName: string, script: string) => {
        const toolDir = path.join(d, dirName);
        fs.mkdirSync(toolDir);
        writeExecutable(path.join(toolDir, "oxipng"), script);
        const env = { PATH: `${toolDir}${path.delimiter}${process.env.PATH ?? ""}` };
        const optimize = JSON.parse(runBin(["optimize-action", png], env)) as AlfredPayload;
        const convert = JSON.parse(runBin(["convert-action", "optimize", png], env)) as AlfredPayload;
        const ui = JSON.parse(runBin(["ui", "convert", "optimize", "", "0", "1", png], env)) as UiResponse;
        return { optimize, convert, ui };
      };

      const skipped = runWithFakeOxipng(
        "same-size",
        `input=""
output=""
while [ "$#" -gt 0 ]; do
  if [ "$1" = "--out" ]; then shift; output="$1";
  elif [ -f "$1" ]; then input="$1"; fi
  shift
done
cp "$input" "$output"`,
      );
      for (const r of [skipped.optimize, skipped.convert]) {
        assert.match(r.alfredworkflow.variables.notif_title, /Skipped/);
        assert.match(r.alfredworkflow.variables.notif_text, /Already optimal/);
        assert.equal(r.alfredworkflow.arg, "");
      }
      assert.match(skipped.ui.update.ids.file_list?.data.src[0]["row_detail.text"] ?? "", /↷ Skipped:/);
      assert.match(skipped.ui.update.ids.status_label?.text ?? "", /1 skipped/);
      assert.equal(fs.existsSync(outPath), false);

      const failed = runWithFakeOxipng("failing", "printf 'synthetic optimizer failure' >&2\nexit 9");
      for (const r of [failed.optimize, failed.convert]) {
        assert.match(r.alfredworkflow.variables.notif_title, /Failed:/);
        assert.match(r.alfredworkflow.variables.notif_text, /synthetic optimizer failure/);
        assert.equal(r.alfredworkflow.arg, "");
      }
      assert.match(failed.ui.update.ids.file_list?.data.src[0]["row_detail.text"] ?? "", /✗ Error:/);
      assert.equal(fs.existsSync(outPath), false);
    });
  });

  it("ui bridge handles init, measure dry-run, convert, and video defaults", async (t) => {
    if (!hasTool("cwebp")) return t.skip("cwebp not installed");
    await withTempDir((d) => {
      const png = copyFixture("png", d);
      const mp4 = path.join(d, "screen-recording.mp4");
      fs.writeFileSync(mp4, Buffer.alloc(1024));

      const vidInit = JSON.parse(execFileSync(BRIDGE_PATH, ["init", "jpeg", "85", "1", "1", mp4], { encoding: "utf8" })) as UiResponse;
      assert.equal(vidInit.variables?.target_format, "webm");
      assert.equal(vidInit.variables?.lossless, "0");
      assert.deepEqual(vidInit.update.ids.lossless_check, { enabled: false, checked: false });

      const mixedInit = JSON.parse(execFileSync(BRIDGE_PATH, ["init", "png", "85", "0", "1", png, mp4], { encoding: "utf8" })) as UiResponse;
      assert.equal(mixedInit.variables?.target_format, "optimize");

      const initJson = JSON.parse(execFileSync(BRIDGE_PATH, ["init", "webp", "86", "0", "1", png], { encoding: "utf8" })) as UiResponse;
      assert.match(initJson.update.ids.file_list?.data.src[0]["row_title.text"] ?? "", /alpha-p3\.webp/);

      const measJson = JSON.parse(execFileSync(BRIDGE_PATH, ["measure", "webp", "86", "0", "1", png], { encoding: "utf8" })) as UiResponse;
      assert.match(measJson.update.ids.file_list?.data.src[0]["row_detail.text"] ?? "", /Measured:/);
      assert.equal(measJson.update.ids.file_list?.data.src[0]["row_detail.colour"], "systemBlueColor");
      assert.equal(fs.existsSync(path.join(d, "alpha-p3.webp")), false);

      const convJson = JSON.parse(execFileSync(BRIDGE_PATH, ["convert", "webp", "86", "0", "1", png], { encoding: "utf8" })) as UiResponse;
      assert.match(convJson.update.ids.file_list?.data.src[0]["row_detail.text"] ?? "", /✓ Saved/);
      assert.equal(fs.existsSync(path.join(d, "alpha-p3.webp")), true);
    });
  });

  it("keeps ICC profile and removes PNG comments when stripping metadata", async (t) => {
    if (!hasTool("magick")) return t.skip("ImageMagick unavailable");
    await withTempDir((d) => {
      const tagged = path.join(d, "tagged.png");
      execFileSync("magick", [
        fixtures.png,
        "-profile", "/System/Library/ColorSync/Profiles/Display P3.icc",
        "-set", "comment", "SECRET-COMMENT",
        "-set", "Author", "SECRET-AUTHOR",
        tagged,
      ]);
      const res = JSON.parse(runBin(["ui", "convert", "tiff", "85", "0", "0", tagged])) as UiResponse;
      assert.match(res.update.ids.status_label?.text ?? "", /1 saved/);
      const out = path.join(d, "tagged.tiff");
      assert.ok(fs.existsSync(out));
      assert.equal(fs.readFileSync(out).includes("SECRET-"), false);
      const props = execFileSync("magick", ["identify", "-verbose", out], { encoding: "utf8" });
      assert.doesNotMatch(props, /SECRET-/);
      assert.match(props, /Profile-icc: \d+ bytes/);
    });
  });

  it("combines multiple images into PDF, enforces max MB cap, handles PDF optimize & page exports", async (t) => {
    if (!hasTool("gs") && !hasTool("pdftoppm")) return t.skip("No PDF tools installed");
    await withTempDir((d) => {
      const png = copyFixture("png", d);
      const jpg = copyFixture("jpg", d);
      const gif = copyFixture("gif", d);

      // 1. Multi-image filter defaults to lossless combine
      const filterJson = JSON.parse(runBin(["convert-filter"], { selected_files: `${png}\t${jpg}\t${gif}` })) as { items: FilterItem[] };
      const pdfItem = filterJson.items.find((i) => i.arg === "pdf");
      assert.ok(pdfItem);
      assert.equal(pdfItem.title, "Combine into PDF (.pdf)");
      assert.equal(pdfItem.variables?.lossless, "1");
      assert.match(pdfItem.subtitle, /3 pages/);

      // 2. ⌥↩ opens advanced UI in lossy mode with Max MB editable
      const altInit = JSON.parse(
        execFileSync(BRIDGE_PATH, ["init", "webp", "86", "1", "1", "max_size_mb=", `format:pdf\t${png}\t${jpg}`], { encoding: "utf8" }),
      ) as UiResponse;
      assert.equal(altInit.variables?.target_format, "pdf");
      assert.equal(altInit.variables?.lossless, "0");
      assert.equal(altInit.variables?.quality, "85");
      assert.equal(altInit.update.ids.max_size_field?.hidden, false);
      assert.equal(altInit.update.ids.max_size_field?.enabled, true);
      assert.equal(altInit.update.ids.convert_btn?.text, "Create PDF");

      // 3. Create 3-page PDF losslessly and verify JPEG stream preserved verbatim
      const convPayload = JSON.parse(runBin(["convert-action", "pdf"], { selected_files: `${png}\t${jpg}\t${gif}` })) as AlfredPayload;
      assert.match(convPayload.alfredworkflow.variables.notif_title, /Created PDF \(3 pages\)/);
      const pdfPath = convPayload.alfredworkflow.arg;
      assert.ok(fs.existsSync(pdfPath));
      const pdfBytes = fs.readFileSync(pdfPath);
      assert.equal(pdfBytes.subarray(0, 8).toString("ascii"), "%PDF-1.4");
      assert.match(pdfBytes.toString("latin1"), /\/Count 3/);
      assert.ok(pdfBytes.includes(fs.readFileSync(jpg)), "JPEG bytes must be preserved verbatim");

      // 4. Size-capped PDF via ui bridge (0.04 MB)
      const capRes = JSON.parse(
        execFileSync(BRIDGE_PATH, ["convert", "pdf", "85", "0", "1", "max_size_mb=0.04", png, jpg], { encoding: "utf8" }),
      ) as UiResponse;
      assert.match(capRes.update.ids.status_label?.text ?? "", /✓ Saved combined-2\.pdf/);
      const cappedPath = path.join(d, "combined-2.pdf");
      assert.ok(fs.existsSync(cappedPath));
      assert.ok(fs.statSync(cappedPath).size <= Math.round(0.04 * 1024 * 1024));

      // 5. Failed input reported in saved PDF aggregate
      const missing = path.join(d, "missing.png");
      const partialRes = JSON.parse(
        execFileSync(BRIDGE_PATH, ["convert", "pdf", "85", "0", "1", "max_size_mb=", png, missing], { encoding: "utf8" }),
      ) as UiResponse;
      assert.match(partialRes.update.ids.status_label?.text ?? "", /1 failed/);
      assert.equal(partialRes.update.ids.status_label?.colour, "systemRedColor");

      // 6. Export PDF pages to PNG and JPEG
      const pngPages = JSON.parse(runBin(["convert-action", "png"], { selected_files: pdfPath })) as AlfredPayload;
      assert.match(pngPages.alfredworkflow.variables.notif_text, /Saved 3 files/);
      assert.ok(fs.existsSync(path.join(d, "combined-3-page-01.png")));
      assert.ok(fs.existsSync(path.join(d, "combined-3-page-02.png")));
      assert.ok(fs.existsSync(path.join(d, "combined-3-page-03.png")));

      const jpgPages = JSON.parse(runBin(["convert-action", "jpeg"], { selected_files: pdfPath })) as AlfredPayload;
      assert.match(jpgPages.alfredworkflow.variables.notif_text, /Saved 3 files/);
      assert.ok(fs.existsSync(path.join(d, "combined-3-page-01.jpg")));

      // 7. Single PDF optimize via optimize-action
      if (hasTool("gs")) {
        const optPdf = JSON.parse(runBin(["optimize-action", pdfPath])) as AlfredPayload;
        assert.match(optPdf.alfredworkflow.variables.notif_title, /Optimized|Skipped/);
      }
    });
  });

  it("executes all CLI entrypoints through a path with spaces and symlinks", async () => {
    await withTempDir((d) => {
      const spacedDir = path.join(d, "Application Support", "Alfred");
      fs.mkdirSync(spacedDir, { recursive: true });
      const linkedWorkflow = path.join(spacedDir, "user.workflow.media-optimize-convert");
      fs.symlinkSync(WORKFLOW_DIR, linkedWorkflow);

      const jpg = copyFixture("jpg", d);

      const filterJson = JSON.parse(
        execFileSync("./bin/media-optimize-convert", ["convert-filter"], {
          cwd: linkedWorkflow,
          encoding: "utf8",
          env: { ...process.env, selected_files: jpg },
        }),
      ) as { items: FilterItem[] };
      assert.ok(filterJson.items.some((i) => i.arg === "webp"));

      const optJson = JSON.parse(
        execFileSync("./bin/media-optimize-convert", ["optimize-action", jpg], {
          cwd: linkedWorkflow,
          encoding: "utf8",
        }),
      ) as AlfredPayload;
      assert.match(optJson.alfredworkflow.variables.notif_title, /Optimized/);

      const convJson = JSON.parse(
        execFileSync("./bin/media-optimize-convert", ["convert-action", "png"], {
          cwd: linkedWorkflow,
          encoding: "utf8",
          env: { ...process.env, selected_files: jpg, lossless: "0" },
        }),
      ) as AlfredPayload;
      assert.match(convJson.alfredworkflow.variables.notif_title, /Converted/);
      assert.ok(fs.existsSync(convJson.alfredworkflow.arg));

      const bridgeJson = JSON.parse(
        execFileSync("./convert.alfredui/scripts/bridge.sh", ["init", "webp", "86", "0", "1", jpg], {
          cwd: linkedWorkflow,
          encoding: "utf8",
        }),
      ) as UiResponse;
      assert.ok(bridgeJson.update.ids.file_list);
    });
  });

  it("reports unreadable image files cleanly instead of treating them as static", async () => {
    await withTempDir((d) => {
      const gif = copyFixture("gif", d);
      fs.chmodSync(gif, 0);
      try {
        const filterJson = JSON.parse(runBin(["convert-filter"], { selected_files: gif })) as { items: FilterItem[] };
        const webp = filterJson.items.find((i) => i.arg === "webp");
        assert.ok(webp);
        assert.equal(webp.valid, false);
        assert.match(webp.subtitle, /Unable to read file/);
      } finally {
        fs.chmodSync(gif, 0o600);
      }
    });
  });

  it("keeps static GIFs classified cleanly and finishes convert-filter quickly", async () => {
    await withTempDir((d) => {
      const staticGif = copyFixture("staticGif", d);
      const t0 = performance.now();
      const filterJson = JSON.parse(runBin(["convert-filter"], { selected_files: staticGif })) as { items: FilterItem[] };
      const elapsedMs = performance.now() - t0;
      assert.ok(filterJson.items.some((i) => i.arg === "webp"));
      assert.ok(elapsedMs < 2000, `Expected fast convert-filter, got ${elapsedMs.toFixed(1)}ms`);
    });
  });
});
