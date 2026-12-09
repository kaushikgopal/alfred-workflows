import fs from "node:fs";
import path from "node:path";

import { runCommand } from "./process.ts";
import type { AvailableTools } from "./tools.ts";

const PDF_RENDER_DPI = 150;
const MIN_NATIVE_DPI = 72;
const MAX_NATIVE_DPI = 300;

/** Max embedded-image resolution per 1-based page from `pdfimages -list` output. */
export function parsePdfImagePpi(listOutput: string): Map<number, number> {
  const ppiByPage = new Map<number, number>();
  for (const line of listOutput.split(/\r?\n/)) {
    const cols = line.trim().split(/\s+/);
    // page num type width height color comp bpc enc interp object ID x-ppi y-ppi size ratio
    if (cols.length < 14 || cols[2] !== "image") continue;
    const page = Number.parseInt(cols[0], 10);
    const ppi = Math.max(Number(cols[12]), Number(cols[13]));
    if (!Number.isInteger(page) || page < 1 || !Number.isFinite(ppi) || ppi <= 0) continue;
    ppiByPage.set(page, Math.max(ppiByPage.get(page) ?? 0, ppi));
  }
  return ppiByPage;
}

/** Render scans at their native resolution so re-encoding never upsamples embedded images. */
export function choosePageRenderDpi(imagePpi: number | undefined): number {
  if (imagePpi === undefined) return PDF_RENDER_DPI;
  return Math.max(MIN_NATIVE_DPI, Math.min(MAX_NATIVE_DPI, Math.round(imagePpi)));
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

/**
 * Render each page at the resolution of its largest embedded image (text-only pages at 150 DPI).
 * Falls back to a uniform-DPI render when poppler's per-page tools are unavailable.
 */
export async function renderPdfPagesAtNativeDpi(
  pdfPath: string,
  outDir: string,
  tools: AvailableTools,
  pageCount: number | null,
): Promise<readonly [string[], string | null]> {
  let ppiByPage = new Map<number, number>();
  if (tools.pdfimages) {
    const [code, out] = await runCommand([tools.pdfimages, "-list", pdfPath]);
    if (code === 0) ppiByPage = parsePdfImagePpi(out);
  }

  if (!tools.pdftoppm || pageCount === null || pageCount < 1) {
    const maxPpi = ppiByPage.size > 0 ? Math.max(...ppiByPage.values()) : undefined;
    return renderPdfPagesToPngs(pdfPath, outDir, tools, choosePageRenderDpi(maxPpi));
  }

  fs.mkdirSync(outDir, { recursive: true });
  const runs: Array<{ first: number; last: number; dpi: number }> = [];
  for (let page = 1; page <= pageCount; page++) {
    const dpi = choosePageRenderDpi(ppiByPage.get(page));
    const prev = runs[runs.length - 1];
    if (prev && prev.dpi === dpi && prev.last === page - 1) {
      prev.last = page;
    } else {
      runs.push({ first: page, last: page, dpi });
    }
  }

  const files: string[] = [];
  for (let i = 0; i < runs.length; i++) {
    const run = runs[i];
    const runDir = path.join(outDir, `run-${i}`);
    fs.mkdirSync(runDir, { recursive: true });
    const [code] = await runCommand([
      tools.pdftoppm,
      "-png",
      "-r",
      String(run.dpi),
      "-f",
      String(run.first),
      "-l",
      String(run.last),
      pdfPath,
      path.join(runDir, "page"),
    ]);
    const rendered = code === 0 ? collectRenderedPngs(runDir) : [];
    if (rendered.length !== run.last - run.first + 1) {
      fs.rmSync(outDir, { recursive: true, force: true });
      return renderPdfPagesToPngs(pdfPath, outDir, tools);
    }
    files.push(...rendered);
  }
  return [files, null];
}
