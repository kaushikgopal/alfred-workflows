#!/bin/sh
# Package any <slug>/workflow/ directory into an importable .alfredworkflow archive.
# Usage: ./scripts/pack.sh [--universal] <workflow-dir> [output-name.alfredworkflow]
set -e

mode=""
if [ "$1" = "--universal" ]; then
  mode=--universal
  shift
fi

if [ "$#" -lt 1 ] || [ "$#" -gt 2 ]; then
  echo "Usage: $0 [--universal] <workflow-dir> [output-file.alfredworkflow]" >&2
  exit 1
fi

REPO="$(cd "$(dirname "$0")/.." && pwd)"
DIR="$(cd "$1" && pwd)"
SLUG="$(basename "$DIR")"
WF_DIR="$DIR/workflow"
if [ ! -f "$WF_DIR/info.plist" ]; then
  echo "Error: $WF_DIR/info.plist not found" >&2
  exit 1
fi

if [ -f "$DIR/src-blood/package.blood" ]; then
  bin="$WF_DIR/bin/$SLUG"
  archs=""
  if [ -x "$bin" ] && [ "${REBUILD_BLOOD:-0}" != "1" ]; then
    archs="$(/usr/bin/lipo -archs "$bin" 2>/dev/null || true)"
  fi
  case "$mode:$archs" in
    :arm64|"--universal:arm64 x86_64"|"--universal:x86_64 arm64") ;;
    *) "$REPO/scripts/build-blood.sh" ${mode:+"$mode"} "$SLUG" ;;
  esac
fi

NAME="${2:-$SLUG.alfredworkflow}"
case "$NAME" in
  /*) OUT="$NAME" ;;
  *)  OUT="$DIR/$NAME" ;;
esac

rm -f "$OUT"
(
  cd "$WF_DIR"
  zip -qr "$OUT" . -x "*/__pycache__/*" "*.pyc" ".DS_Store" "*/.DS_Store" "prefs.plist"
)
echo "Packed: $OUT"
