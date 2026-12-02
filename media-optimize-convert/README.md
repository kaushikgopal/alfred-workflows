# Media Optimize & Convert

Non-destructive image and video optimization and format conversion from Finder via Alfred 6 Universal Actions.

Automatically detects your installed local tools (`sips`, `cwebp`, `ffmpeg`, `oxipng`, ImageMagick), suggests what's missing, and opens a native Alfred 6 UI when you want fine-grained control over format, quality, or metadata.

## Usage

Optimize or convert selected image or video files via the Universal Actions:

![Convert and Optimize Media UI in Alfred 6](images/media-convert.png)
*[Watch demo video](images/media-convert.mp4)*

- **Images:** WebP, JPEG, PNG, PDF (single or combined multi-page with optional max MB target), AVIF, HEIC, TIFF, GIF
- **Videos:** WebM, MP4, MOV, GIF, animated WebP (plus MKV optimization)

Select one or more image or video files in Finder and open Alfred Universal Actions:

1. **Optimize** — Runs immediately with visually near-lossless defaults (`WebP q=86`, `JPEG q=85`, `HEIC/AVIF q=82`, lossless `PNG`, `MP4/MOV/WebM q=80`). Saves copies beside originals (`name-optimized.ext`, collision-safe `-2`, `-3`, …). Skips files that are already optimal.
2. **Convert** — Modeled on Raycast’s [Image Modification (`sips`)](https://www.raycast.com/HelloImSteven/sips) workflow:
   - Opens a searchable format list right inside Alfred, automatically filtered to valid formats for the selected media (images → **WebP, JPEG, PNG, PDF, AVIF, HEIC, GIF, TIFF, Optimize**; videos → **WebM, GIF, MP4, WebP, MOV, Optimize**; mixed → **WebP, GIF, Optimize**).
   - Type a format (e.g. `pdf`, `webm`, `gif`, `webp`, `jpg`) and press **`↩︎`** to convert immediately with a macOS notification. Selecting multiple images and choosing **PDF** combines them into a single multi-page PDF beside the first image.
   - Press **`⌘↩`** to convert lossless (when supported).
   - Press **`⌥↩`** to open the native Alfred 6 UI (`convert.alfredui`) pre-selected to that format for custom **Quality**, **Max MB** (for PDF, splitting the target size across all `n` images), **Keep Metadata**, and **`⌘P`** size measurement before saving.

## Setup

- **Built-in macOS (`sips`):** Handles JPEG, PNG, HEIC, AVIF, TIFF, and GIF images.
- **WebP (`brew install webp`):** Required for WebP image encoding (`cwebp`, `gif2webp`), because macOS ImageIO only reads WebP.
- **FFmpeg (`brew install ffmpeg`):** Required for video conversion and optimization (`MP4`, `MOV`, `WebM`, `MKV`, video → `GIF` / animated `WebP`).
- **ImageMagick (`brew install imagemagick`):** Optional; enables SVG input, clean white-background flattening for alpha → JPEG, animated WebP, and fallback PNG compression.
- **oxipng (`brew install oxipng`):** Optional; used automatically when installed for stronger lossless PNG optimization.

If a required tool is missing on another Mac, the workflow reports the exact `brew install` command instead of failing silently.

## Install locally (symlink)

```fish
ln -s ~/dev/oss/alfred-workflows/media-optimize-convert/workflow \
  "$HOME/Library/Application Support/Alfred/Alfred.alfredpreferences/workflows/user.workflow.kaush-media-optimize-convert"
```

## Run tests

```fish
node --test ~/dev/oss/alfred-workflows/media-optimize-convert/tests/media_optimize_convert.test.ts
```
