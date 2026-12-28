#!/bin/sh
# Update installed Alfred workflows in place from this repo, keeping each
# workflow's prefs.plist (your configuration). Alfred reloads the folder.
# Usage: ./scripts/install.sh [--universal] [<slug> ...]   (default: every workflow)
#
# Opening a .alfredworkflow can fail to replace an existing install on Alfred 6,
# and a symlinked install becomes a stale copy, so this copies files instead.
# A workflow that is not installed yet is opened for a normal first import.
set -eu

REPO="$(cd "$(dirname "$0")/.." && pwd)"
PREFS="${ALFRED_PREFERENCES:-$(/usr/bin/plutil -extract current raw -o - "$HOME/Library/Application Support/Alfred/prefs.json")}"
INSTALLED="$PREFS/workflows"
[ -d "$INSTALLED" ] || { echo "Error: no workflows folder at $INSTALLED" >&2; exit 1; }

mode=""
if [ "${1:-}" = "--universal" ]; then
  mode=--universal
  shift
fi

if [ "$#" -eq 0 ]; then
  set --
  for plist in "$REPO"/*/workflow/info.plist; do
    slug="${plist%/workflow/info.plist}"
    set -- "$@" "${slug##*/}"
  done
fi

for slug in "$@"; do
  src="$REPO/$slug/workflow"
  [ -f "$src/info.plist" ] || { echo "Error: $src/info.plist not found" >&2; exit 1; }
  if [ -f "$REPO/$slug/src-blood/package.blood" ]; then
    "$REPO/scripts/build-blood.sh" ${mode:+"$mode"} "$slug"
  fi
  bundle=$(/usr/bin/plutil -extract bundleid raw -o - "$src/info.plist")
  version=$(/usr/bin/plutil -extract version raw -o - "$src/info.plist")

  dest=""
  for plist in "$INSTALLED"/*/info.plist; do
    if [ "$(/usr/bin/plutil -extract bundleid raw -o - "$plist" 2>/dev/null || true)" = "$bundle" ]; then
      dest="${plist%/info.plist}"
      break
    fi
  done

  if [ -z "$dest" ]; then
    out="$(mktemp -d)/$slug.alfredworkflow"
    "$REPO/scripts/pack.sh" ${mode:+"$mode"} "$slug" "$out" >/dev/null
    open "$out"
    echo "$slug $version: not installed yet, opened for import"
    continue
  fi
  if [ -L "$dest" ]; then
    echo "Error: $dest is a symlink; remove it and import $slug once" >&2
    exit 1
  fi

  # Mirror the repo, but never delete or overwrite the user's configuration.
  /usr/bin/rsync -a --delete \
    --exclude prefs.plist --exclude .DS_Store --exclude __pycache__ --exclude '*.pyc' \
    "$src/" "$dest/"
  echo "$slug $version: updated"
done
