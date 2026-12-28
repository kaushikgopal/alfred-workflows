#!/bin/sh
# Build, check, and test Blood workflows under <slug>/src-blood/.
# Usage: ./scripts/build-blood.sh [--universal] [--check] [--test] [<slug> ...]
set -eu

REPO="$(cd "$(dirname "$0")/.." && pwd)"
BLOOD="${BLOOD_BIN:-$(command -v blood 2>/dev/null || echo "$HOME/.blood/bin/blood")}"

if [ ! -x "$BLOOD" ]; then
  echo "Error: blood compiler not found (checked BLOOD_BIN, PATH, and \$HOME/.blood/bin/blood)" >&2
  exit 1
fi

UNIVERSAL=0
DO_CHECK=0
DO_TEST=0

while [ "$#" -gt 0 ]; do
  case "$1" in
    --universal) UNIVERSAL=1 ;;
    --check)     DO_CHECK=1 ;;
    --test)      DO_TEST=1 ;;
    -h|--help)
      echo "Usage: $0 [--universal] [--check] [--test] [<slug> ...]"
      exit 0
      ;;
    --) shift; break ;;
    -*) echo "Unknown flag: $1" >&2; exit 1 ;;
    *)  break ;;
  esac
  shift
done

if [ "$#" -eq 0 ]; then
  set --
  for pkg in "$REPO"/*/src-blood/package.blood; do
    [ -f "$pkg" ] || continue
    slug="${pkg%/src-blood/package.blood}"
    set -- "$@" "${slug##*/}"
  done
fi

extract_entry() {
  awk -F'"' '/^[[:space:]]*entry[[:space:]]*:/ { print $2; exit }' "$1"
}

for slug in "$@"; do
  src="$REPO/$slug/src-blood"
  pkg="$src/package.blood"
  if [ ! -f "$pkg" ]; then
    echo "Error: $pkg not found" >&2
    exit 1
  fi

  entry="$(extract_entry "$pkg")"
  if [ -z "$entry" ]; then
    echo "Error: could not determine entry in $pkg" >&2
    exit 1
  fi

  out_dir="$REPO/$slug/workflow/bin"
  out="$out_dir/$slug"
  mkdir -p "$out_dir"

  if [ "$DO_CHECK" -eq 1 ]; then
    echo "==> [$slug] blood check"
    (cd "$src" && "$BLOOD" check)
  fi

  if [ "$DO_TEST" -eq 1 ]; then
    echo "==> [$slug] blood test"
    (cd "$src" && "$BLOOD" test)
  fi

  if [ "$UNIVERSAL" -eq 1 ]; then
    echo "==> [$slug] blood build (universal arm64 + x86_64)"
    tmp_dir="$(mktemp -d)"
    trap 'rm -rf "$tmp_dir"' EXIT
    (cd "$src" && "$BLOOD" build "$entry" --target aarch64-apple-darwin -o "$tmp_dir/$slug-arm64")
    (cd "$src" && "$BLOOD" build "$entry" --target x86_64-apple-darwin -o "$tmp_dir/$slug-x86_64")
    /usr/bin/lipo -create "$tmp_dir/$slug-arm64" "$tmp_dir/$slug-x86_64" -output "$out"
    chmod +x "$out"
    rm -rf "$tmp_dir"
    trap - EXIT
  else
    echo "==> [$slug] blood build (arm64)"
    (cd "$src" && "$BLOOD" build "$entry" --target aarch64-apple-darwin -o "$out")
    chmod +x "$out"
  fi
done
