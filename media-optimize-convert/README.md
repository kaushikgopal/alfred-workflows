# Media Optimize & Convert

Non-destructive image, video, and PDF optimization and format conversion from Finder via Alfred 6 Universal Actions.

Automatically detects your installed local tools (`sips`, `cwebp`, `ffmpeg`, `gs`, `pdftoppm`, `oxipng`, ImageMagick), suggests what's missing, and opens a native Alfred 6 UI when you want fine-grained control over format, quality, max PDF size, or metadata.

## Usage

Optimize or convert selected image, video, or PDF files via the Universal Actions:

![Convert and Optimize Media UI in Alfred 6](images/media-convert.png)
*[Watch demo video](images/media-convert.mp4)*

- **Images:** WebP, JPEG, PNG, PDF (single or combined multi-page), AVIF, HEIC, TIFF, GIF
- **Videos:** WebM, MP4, MOV, GIF, animated WebP (plus MKV optimization)
- **PDFs:** Combine several PDFs (and images) into one PDF losslessly, best-effort optimize (preserves selectable text & vectors), or export each page to PNG, JPEG, WebP, AVIF, HEIC, or TIFF

Select one or more image, video, or PDF files in Finder and open Alfred Universal Actions:

1. **Optimize** — Runs immediately with visually near-lossless defaults (`WebP q=86`, `JPEG q=85`, `HEIC/AVIF q=82`, lossless `PNG`, `MP4/MOV/WebM q=80`, best-effort `PDF` via Ghostscript). Saves copies beside originals (`name-optimized.ext`, collision-safe `-2`, `-3`, …). Skips files that are already optimal.
2. **Convert** — Modeled on Raycast’s [Image Modification (`sips`)](https://www.raycast.com/HelloImSteven/sips) workflow:
   - Opens a searchable format list right inside Alfred, automatically filtered to valid formats for the selected media (images → **WebP, JPEG, PNG, PDF, AVIF, HEIC, GIF, TIFF, Optimize**; videos → **WebM, GIF, MP4, WebP, MOV, Optimize**; one PDF → **Smaller PDF, PNG/JPEG/WebP/AVIF/HEIC/TIFF per page, Optimize PDF**; several PDFs or images + PDFs → **Combine into PDF** first; other mixes → compatible formats).
   - Type a format (e.g. `pdf`, `png`, `jpg`, `webm`, `gif`, `webp`) and press **`↩︎`** to convert immediately with a macOS notification. Selecting several images and/or PDFs and choosing **Combine into PDF** joins them, in selection order, into `combined-N.pdf` beside the first file. The join is lossless: PDF pages are copied as-is, JPEGs are embedded byte-for-byte, and other images keep full resolution. Selecting a PDF and choosing **PNG/JPEG/WebP** exports one numbered image per page (`name-page-01.png`, …).
   - Press **`⌘↩`** to convert lossless (when supported).
   - Press **`⌥↩`** to open the native Alfred 6 UI (`convert.alfredui`) pre-selected to that format for custom **Quality**, **Max MB** (for PDF, splitting the target size across all `n` pages), **Keep Metadata**, and **`⌘P`** size measurement before saving. On **Combine into PDF**, this is how you make a smaller PDF: set a quality such as `85` and, optionally, a Max MB limit. Pages render at their original image resolution, and any input that re-encoding would make larger stays as the original.

## Setup

- **Built-in macOS (`sips`):** Handles JPEG, PNG, HEIC, AVIF, TIFF, and GIF images.
- **WebP (`brew install webp`):** Required for WebP image encoding (`cwebp`, `gif2webp`), because macOS ImageIO only reads WebP.
- **FFmpeg (`brew install ffmpeg`):** Required for video conversion and optimization (`MP4`, `MOV`, `WebM`, `MKV`, video → `GIF` / animated `WebP`).
- **Ghostscript (`brew install ghostscript`):** Required for best-effort PDF optimization (`gs`); also serves as a fallback PDF page renderer.
- **Poppler (`brew install poppler`):** Provides lossless PDF joining (`pdfunite`), fast PDF page rendering (`pdftoppm`, `pdfimages`), and page-count probing (`pdfinfo`) for combining PDFs, PDF → Smaller PDF, and PDF → page images.
- **ImageMagick (`brew install imagemagick`):** Optional; enables SVG input, clean white-background flattening for alpha → JPEG, animated WebP, tighter PDF sizing, and fallback PNG compression.
- **oxipng (`brew install oxipng`):** Optional; used automatically when installed for stronger lossless PNG optimization.

If a required tool is missing on another Mac, the workflow reports the exact `brew install` command instead of failing silently.

## Install

Download [`media-optimize-convert.alfredworkflow`](https://github.com/kaushikgopal/alfred-workflows/releases/latest/download/media-optimize-convert.alfredworkflow) and double-click to import it into Alfred 6.

Or package locally from this repo:

```fish
./scripts/pack.sh media-optimize-convert
```

Or symlink for local development:

```fish
ln -s ~/dev/oss/alfred-workflows/media-optimize-convert/workflow \
  "$HOME/Library/Application Support/Alfred/Alfred.alfredpreferences/workflows/user.workflow.kaush-media-optimize-convert"
```

## Run tests

```fish
node --test ~/dev/oss/alfred-workflows/media-optimize-convert/tests/media_optimize_convert.test.ts
```
