/** Pure PDF image-page writer: JPEG passthrough, lossless PNG embedding, and multi-page assembly. */

import zlib from "node:zlib";

export interface JpegHeader {
  readonly width: number;
  readonly height: number;
  readonly bitsPerComponent: number;
  readonly components: number;
}

export interface JpegPage extends JpegHeader {
  readonly jpegBytes: Buffer;
}

export interface JpegInfo extends JpegHeader {
  readonly sofMarker: number;
  readonly orientation: number;
  readonly iccProfile: Buffer | null;
}

/** EXIF orientations 1–8; 5–8 swap displayed width and height. */
export type Orientation = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8;

export type PdfColorSpace =
  | { readonly kind: "device"; readonly components: 1 | 3 | 4; readonly icc: Buffer | null }
  | {
      readonly kind: "indexed";
      readonly palette: Buffer;
      readonly entries: number;
      readonly icc: Buffer | null;
    };

export interface PdfImageStream {
  readonly data: Buffer;
  readonly filter: "DCTDecode" | "FlateDecode";
  readonly bitsPerComponent: number;
  readonly decodeParms: string | null;
}

/** One page worth of image data, embedded verbatim or losslessly in a PDF. */
export interface PdfImagePage {
  readonly width: number;
  readonly height: number;
  readonly colorSpace: PdfColorSpace;
  readonly image: PdfImageStream;
  readonly decode: string | null;
  readonly softMask: PdfImageStream | null;
  readonly orientation: Orientation;
}

const MAX_PAGE_PT = 792; // 11 inches at 72 DPI

const SOF_MARKERS = new Set([
  0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf,
]);
// Baseline, extended sequential, and progressive Huffman JPEGs decode in every PDF reader.
const PDF_SAFE_SOF_MARKERS = new Set([0xc0, 0xc1, 0xc2]);

function readExifOrientation(segment: Buffer): number {
  // segment starts after the APP1 length field: "Exif\0\0" + TIFF header
  if (segment.length < 14 || segment.toString("latin1", 0, 6) !== "Exif\0\0") return 1;
  const tiff = segment.subarray(6);
  const order = tiff.toString("latin1", 0, 2);
  if (order !== "II" && order !== "MM") return 1;
  const le = order === "II";
  const u16 = (offset: number): number => (le ? tiff.readUInt16LE(offset) : tiff.readUInt16BE(offset));
  const u32 = (offset: number): number => (le ? tiff.readUInt32LE(offset) : tiff.readUInt32BE(offset));
  if (u16(2) !== 42) return 1;
  const ifd = u32(4);
  if (ifd + 2 > tiff.length) return 1;
  const count = u16(ifd);
  for (let i = 0; i < count; i++) {
    const entry = ifd + 2 + i * 12;
    if (entry + 12 > tiff.length) return 1;
    if (u16(entry) === 0x0112) {
      const value = u16(entry + 8);
      return value >= 1 && value <= 8 ? value : 1;
    }
  }
  return 1;
}

/** Extract SOF dimensions, EXIF orientation, and ICC profile from a JPEG byte stream. */
export function parseJpegInfo(buf: Buffer): JpegInfo | null {
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) {
    return null;
  }

  let orientation = 1;
  const iccChunks: Array<{ seq: number; data: Buffer }> = [];
  let sof: { marker: number; header: JpegHeader } | null = null;

  let pos = 2;
  while (pos < buf.length) {
    if (buf[pos] !== 0xff) break;
    while (pos < buf.length && buf[pos] === 0xff) pos++;
    if (pos >= buf.length) break;

    const marker = buf[pos++];
    if (marker === 0x00 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) continue;
    if (marker === 0xd9 || marker === 0xda) break;
    if (pos + 2 > buf.length) break;
    const segLen = buf.readUInt16BE(pos);
    if (segLen < 2 || pos + segLen > buf.length) break;
    const body = buf.subarray(pos + 2, pos + segLen);

    if (SOF_MARKERS.has(marker) && sof === null) {
      if (body.length < 6) return null;
      const bitsPerComponent = body[0];
      const height = body.readUInt16BE(1);
      const width = body.readUInt16BE(3);
      const components = body[5];
      if (width <= 0 || height <= 0) return null;
      sof = { marker, header: { width, height, bitsPerComponent, components } };
    } else if (marker === 0xe1 && orientation === 1) {
      orientation = readExifOrientation(body);
    } else if (marker === 0xe2 && body.length > 14 && body.toString("latin1", 0, 12) === "ICC_PROFILE\0") {
      iccChunks.push({ seq: body[12], data: body.subarray(14) });
    }

    pos += segLen;
  }

  if (!sof) return null;
  const iccProfile =
    iccChunks.length > 0
      ? Buffer.concat(iccChunks.sort((a, b) => a.seq - b.seq).map((chunk) => chunk.data))
      : null;
  return { ...sof.header, sofMarker: sof.marker, orientation, iccProfile };
}

/** Extract dimensions and color channel info from a JPEG byte stream. */
export function parseJpegHeader(buf: Buffer): JpegHeader | null {
  const info = parseJpegInfo(buf);
  if (!info) return null;
  const { width, height, bitsPerComponent, components } = info;
  return { width, height, bitsPerComponent, components };
}

function asOrientation(value: number): Orientation {
  return (value >= 1 && value <= 8 ? value : 1) as Orientation;
}

/** Wrap a JPEG verbatim as a PDF page; null when PDF readers cannot decode it as-is. */
export function pdfImageFromJpeg(buf: Buffer): PdfImagePage | null {
  const info = parseJpegInfo(buf);
  if (!info || !PDF_SAFE_SOF_MARKERS.has(info.sofMarker) || info.bitsPerComponent !== 8) return null;
  if (info.components !== 1 && info.components !== 3 && info.components !== 4) return null;
  const components = info.components;
  const icc = components !== 4 && info.iccProfile ? info.iccProfile : null;
  return {
    width: info.width,
    height: info.height,
    colorSpace: { kind: "device", components, icc },
    image: { data: buf, filter: "DCTDecode", bitsPerComponent: 8, decodeParms: null },
    decode: components === 4 ? "[1 0 1 0 1 0 1 0]" : null,
    softMask: null,
    orientation: asOrientation(info.orientation),
  };
}

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

function unfilterPng(data: Buffer, height: number, rowBytes: number, bpp: number): Buffer | null {
  const out = Buffer.alloc(height * rowBytes);
  let src = 0;
  for (let y = 0; y < height; y++) {
    if (src + 1 + rowBytes > data.length) return null;
    const filter = data[src++];
    const row = y * rowBytes;
    const prev = row - rowBytes;
    for (let x = 0; x < rowBytes; x++) {
      const raw = data[src + x];
      const left = x >= bpp ? out[row + x - bpp] : 0;
      const up = y > 0 ? out[prev + x] : 0;
      const upLeft = y > 0 && x >= bpp ? out[prev + x - bpp] : 0;
      let value: number;
      switch (filter) {
        case 0: value = raw; break;
        case 1: value = raw + left; break;
        case 2: value = raw + up; break;
        case 3: value = raw + ((left + up) >> 1); break;
        case 4: value = raw + paeth(left, up, upLeft); break;
        default: return null;
      }
      out[row + x] = value & 0xff;
    }
    src += rowBytes;
  }
  return out;
}

/** Apply per-row adaptive PNG filtering so Flate + /Predictor 15 compresses like a PNG. */
function filterPngRows(raw: Buffer, height: number, rowBytes: number, bpp: number): Buffer {
  const out = Buffer.alloc(height * (rowBytes + 1));
  const candidate = Buffer.alloc(rowBytes);
  for (let y = 0; y < height; y++) {
    const row = y * rowBytes;
    const prev = row - rowBytes;
    let bestScore = Number.POSITIVE_INFINITY;
    const dst = y * (rowBytes + 1);
    for (let filter = 0; filter <= 4; filter++) {
      let score = 0;
      for (let x = 0; x < rowBytes; x++) {
        const cur = raw[row + x];
        const left = x >= bpp ? raw[row + x - bpp] : 0;
        const up = y > 0 ? raw[prev + x] : 0;
        const upLeft = y > 0 && x >= bpp ? raw[prev + x - bpp] : 0;
        let value: number;
        switch (filter) {
          case 0: value = cur; break;
          case 1: value = cur - left; break;
          case 2: value = cur - up; break;
          case 3: value = cur - ((left + up) >> 1); break;
          default: value = cur - paeth(left, up, upLeft); break;
        }
        value &= 0xff;
        candidate[x] = value;
        score += value < 128 ? value : 256 - value;
      }
      if (score < bestScore) {
        bestScore = score;
        out[dst] = filter;
        candidate.copy(out, dst + 1);
      }
    }
  }
  return out;
}

function predictorParms(colors: number, bitsPerComponent: number, columns: number): string {
  return `<< /Predictor 15 /Colors ${colors} /BitsPerComponent ${bitsPerComponent} /Columns ${columns} >>`;
}

function flateStream(raw: Buffer, width: number, height: number, channels: number, depth: number): PdfImageStream {
  const bpp = Math.max(1, (channels * depth) / 8);
  const rowBytes = width * channels * (depth / 8);
  const filtered = filterPngRows(raw, height, rowBytes, bpp);
  return {
    data: zlib.deflateSync(filtered, { level: 9 }),
    filter: "FlateDecode",
    bitsPerComponent: depth,
    decodeParms: predictorParms(channels, depth, width),
  };
}

/**
 * Embed a PNG losslessly. Opaque gray/RGB/palette images reuse the PNG's compressed
 * IDAT stream via /Predictor 15; alpha images split into color + /SMask streams.
 * Returns null for interlaced PNGs and tRNS transparency, which need a re-encode first.
 */
export function pdfImageFromPng(buf: Buffer): PdfImagePage | null {
  if (buf.length < 33 || !buf.subarray(0, 8).equals(PNG_SIGNATURE)) return null;

  let width = 0;
  let height = 0;
  let depth = 0;
  let colorType = -1;
  let interlace = 0;
  let palette: Buffer | null = null;
  let hasTrns = false;
  let icc: Buffer | null = null;
  const idat: Buffer[] = [];

  let pos = 8;
  while (pos + 8 <= buf.length) {
    const length = buf.readUInt32BE(pos);
    const type = buf.toString("latin1", pos + 4, pos + 8);
    const start = pos + 8;
    const end = start + length;
    if (end + 4 > buf.length) return null;
    const chunk = buf.subarray(start, end);
    if (type === "IHDR") {
      width = chunk.readUInt32BE(0);
      height = chunk.readUInt32BE(4);
      depth = chunk[8];
      colorType = chunk[9];
      interlace = chunk[12];
    } else if (type === "PLTE") {
      palette = Buffer.from(chunk);
    } else if (type === "tRNS") {
      hasTrns = true;
    } else if (type === "iCCP") {
      const nul = chunk.indexOf(0);
      if (nul > 0 && nul + 2 <= chunk.length) {
        try {
          icc = zlib.inflateSync(chunk.subarray(nul + 2));
        } catch {
          icc = null;
        }
      }
    } else if (type === "IDAT") {
      idat.push(chunk);
    } else if (type === "IEND") {
      break;
    }
    pos = end + 4;
  }

  if (width <= 0 || height <= 0 || idat.length === 0 || interlace !== 0 || hasTrns) return null;
  const compressed = Buffer.concat(idat);

  if (colorType === 0 || colorType === 2) {
    const components = colorType === 0 ? 1 : 3;
    if (![1, 2, 4, 8, 16].includes(depth)) return null;
    return {
      width,
      height,
      colorSpace: { kind: "device", components, icc },
      image: {
        data: compressed,
        filter: "FlateDecode",
        bitsPerComponent: depth,
        decodeParms: predictorParms(components, depth, width),
      },
      decode: null,
      softMask: null,
      orientation: 1,
    };
  }

  if (colorType === 3) {
    if (!palette || palette.length % 3 !== 0 || ![1, 2, 4, 8].includes(depth)) return null;
    return {
      width,
      height,
      colorSpace: { kind: "indexed", palette, entries: palette.length / 3, icc },
      image: {
        data: compressed,
        filter: "FlateDecode",
        bitsPerComponent: depth,
        decodeParms: predictorParms(1, depth, width),
      },
      decode: null,
      softMask: null,
      orientation: 1,
    };
  }

  if (colorType !== 4 && colorType !== 6) return null;
  if (depth !== 8 && depth !== 16) return null;
  const channels = colorType === 4 ? 2 : 4;
  const colorChannels = channels - 1;
  const sampleBytes = depth / 8;
  const pixelBytes = channels * sampleBytes;
  const rowBytes = width * pixelBytes;

  let inflated: Buffer;
  try {
    inflated = zlib.inflateSync(compressed);
  } catch {
    return null;
  }
  const raw = unfilterPng(inflated, height, rowBytes, pixelBytes);
  if (!raw) return null;

  const colorRaw = Buffer.alloc(width * height * colorChannels * sampleBytes);
  const alphaRaw = Buffer.alloc(width * height * sampleBytes);
  const colorPixelBytes = colorChannels * sampleBytes;
  let opaque = true;
  for (let i = 0, px = 0; i < raw.length; i += pixelBytes, px++) {
    raw.copy(colorRaw, px * colorPixelBytes, i, i + colorPixelBytes);
    raw.copy(alphaRaw, px * sampleBytes, i + colorPixelBytes, i + pixelBytes);
    if (opaque) {
      for (let b = 0; b < sampleBytes; b++) {
        if (raw[i + colorPixelBytes + b] !== 0xff) {
          opaque = false;
          break;
        }
      }
    }
  }

  return {
    width,
    height,
    colorSpace: { kind: "device", components: colorChannels === 1 ? 1 : 3, icc },
    image: flateStream(colorRaw, width, height, colorChannels, depth),
    decode: null,
    softMask: opaque ? null : flateStream(alphaRaw, width, height, 1, depth),
    orientation: 1,
  };
}

/** Fit pixel dimensions into print-friendly PDF points without upscaling. */
export function computePageDimensionsPt(
  widthPx: number,
  heightPx: number,
  maxPagePt = MAX_PAGE_PT,
): { readonly widthPt: number; readonly heightPt: number } {
  const longest = Math.max(widthPx, heightPx);
  if (longest <= maxPagePt) {
    return { widthPt: widthPx, heightPt: heightPx };
  }
  const scale = maxPagePt / longest;
  return {
    widthPt: Math.round(widthPx * scale * 100) / 100,
    heightPt: Math.round(heightPx * scale * 100) / 100,
  };
}

/** Content-stream matrix that draws the unit-square image upright for an EXIF orientation. */
export function orientationMatrix(orientation: Orientation, w: number, h: number): readonly number[] {
  switch (orientation) {
    case 2: return [-w, 0, 0, h, w, 0];
    case 3: return [-w, 0, 0, -h, w, h];
    case 4: return [w, 0, 0, -h, 0, h];
    case 5: return [0, -h, -w, 0, w, h];
    case 6: return [0, -h, w, 0, 0, h];
    case 7: return [0, h, w, 0, 0, 0];
    case 8: return [0, h, -w, 0, w, 0];
    default: return [w, 0, 0, h, 0, 0];
  }
}

function deviceName(components: number): string {
  if (components === 1) return "/DeviceGray";
  if (components === 4) return "/DeviceCMYK";
  return "/DeviceRGB";
}

function pdfNumber(value: number): string {
  return Number.isInteger(value) ? String(value) : String(Math.round(value * 100) / 100);
}

interface PdfObject {
  readonly parts: ReadonlyArray<string | Buffer>;
}

function streamObject(dict: string, data: Buffer): PdfObject {
  return { parts: [`<< ${dict} /Length ${data.length} >>\nstream\n`, data, "\nendstream"] };
}

function imageDict(stream: PdfImageStream): string {
  const parms = stream.decodeParms ? ` /DecodeParms ${stream.decodeParms}` : "";
  return `/Type /XObject /Subtype /Image /BitsPerComponent ${stream.bitsPerComponent} /Filter /${stream.filter}${parms}`;
}

/** Assemble a valid PDF embedding each page's image streams without re-encoding. */
export function buildPdfFromImages(pages: readonly PdfImagePage[]): Buffer {
  if (pages.length === 0) {
    throw new Error("Cannot build PDF with zero pages");
  }

  const objects: PdfObject[] = [];
  const reserve = (): number => {
    objects.push({ parts: [] });
    return objects.length;
  };
  const set = (id: number, obj: PdfObject): void => {
    objects[id - 1] = obj;
  };

  const catalogId = reserve();
  const pagesId = reserve();
  const pageIds: number[] = [];
  const needsPdf15 = pages.some(
    (page) => page.image.bitsPerComponent === 16 || page.softMask?.bitsPerComponent === 16,
  );

  for (const page of pages) {
    let colorSpace: string;
    const iccRef = (components: number, icc: Buffer | null): string | null => {
      if (!icc) return null;
      const id = reserve();
      set(id, streamObject(`/N ${components} /Alternate ${deviceName(components)}`, icc));
      return `[/ICCBased ${id} 0 R]`;
    };
    if (page.colorSpace.kind === "indexed") {
      const base = iccRef(3, page.colorSpace.icc) ?? "/DeviceRGB";
      colorSpace = `[/Indexed ${base} ${page.colorSpace.entries - 1} <${page.colorSpace.palette.toString("hex")}>]`;
    } else {
      colorSpace = iccRef(page.colorSpace.components, page.colorSpace.icc) ?? deviceName(page.colorSpace.components);
    }

    let smaskRef = "";
    if (page.softMask) {
      const smaskId = reserve();
      set(
        smaskId,
        streamObject(
          `${imageDict(page.softMask)} /Width ${page.width} /Height ${page.height} /ColorSpace /DeviceGray`,
          page.softMask.data,
        ),
      );
      smaskRef = ` /SMask ${smaskId} 0 R`;
    }

    const imageId = reserve();
    const decode = page.decode ? ` /Decode ${page.decode}` : "";
    set(
      imageId,
      streamObject(
        `${imageDict(page.image)} /Width ${page.width} /Height ${page.height} /ColorSpace ${colorSpace}${decode}${smaskRef}`,
        page.image.data,
      ),
    );

    const rotated = page.orientation >= 5;
    const displayW = rotated ? page.height : page.width;
    const displayH = rotated ? page.width : page.height;
    const { widthPt, heightPt } = computePageDimensionsPt(displayW, displayH);
    const matrix = orientationMatrix(page.orientation, widthPt, heightPt).map(pdfNumber).join(" ");
    const content = Buffer.from(`q ${matrix} cm /Im0 Do Q\n`, "latin1");
    const contentId = reserve();
    set(contentId, streamObject("", content));

    const pageId = reserve();
    set(pageId, {
      parts: [
        `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 ${pdfNumber(widthPt)} ${pdfNumber(heightPt)}] ` +
          `/Resources << /XObject << /Im0 ${imageId} 0 R >> >> /Contents ${contentId} 0 R >>`,
      ],
    });
    pageIds.push(pageId);
  }

  set(catalogId, { parts: [`<< /Type /Catalog /Pages ${pagesId} 0 R >>`] });
  set(pagesId, {
    parts: [`<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${pages.length} >>`],
  });

  const chunks: Buffer[] = [];
  let offset = 0;
  const push = (data: Buffer | string): void => {
    const buf = typeof data === "string" ? Buffer.from(data, "latin1") : data;
    chunks.push(buf);
    offset += buf.length;
  };

  // Header with binary comment bytes per PDF spec
  push(`%PDF-${needsPdf15 ? "1.5" : "1.4"}\n`);
  push(Buffer.from([0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a]));

  const offsets: number[] = [];
  objects.forEach((obj, idx) => {
    offsets.push(offset);
    push(`${idx + 1} 0 obj\n`);
    for (const part of obj.parts) push(part);
    push("\nendobj\n");
  });

  const xrefOffset = offset;
  push(`xref\n0 ${objects.length + 1}\n`);
  push("0000000000 65535 f \n");
  for (const objOffset of offsets) {
    push(`${String(objOffset).padStart(10, "0")} 00000 n \n`);
  }
  push(`trailer\n<< /Size ${objects.length + 1} /Root ${catalogId} 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`);

  return Buffer.concat(chunks);
}

/** Assemble a PDF embedding JPEG streams verbatim via /DCTDecode. */
export function buildPdfFromJpegs(pages: readonly JpegPage[]): Buffer {
  return buildPdfFromImages(
    pages.map((page) => {
      const parsed = pdfImageFromJpeg(page.jpegBytes);
      const components = page.components === 1 || page.components === 4 ? page.components : 3;
      return {
        width: page.width,
        height: page.height,
        colorSpace: { kind: "device", components, icc: parsed?.colorSpace.kind === "device" ? parsed.colorSpace.icc : null },
        image: { data: page.jpegBytes, filter: "DCTDecode", bitsPerComponent: page.bitsPerComponent, decodeParms: null },
        decode: components === 4 ? "[1 0 1 0 1 0 1 0]" : null,
        softMask: null,
        orientation: parsed?.orientation ?? 1,
      } satisfies PdfImagePage;
    }),
  );
}
