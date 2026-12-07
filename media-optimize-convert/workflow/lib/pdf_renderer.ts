import fs from "node:fs";
import path from "node:path";

import { runCommand } from "./process.ts";
import type { AvailableTools } from "./tools.ts";

const PDF_RENDER_DPI = 150;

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
