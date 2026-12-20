#!/bin/sh
# Resolve an XDG Base Directory variable name, create the directory if missing,
# and open it in Finder. Prints a user-facing message only when an action cannot
# be completed (e.g. $XDG_RUNTIME_DIR unset).
set -eu

VAR_INPUT="${1:-}"
OPEN_BIN="${XDG_OPEN_BIN:-/usr/bin/open}"

resolve_dir() {
  name="${1#\$}"
  case "$name" in
    XDG_BIN_HOME) override="${XDG_BIN_HOME:-}" ;;
    XDG_CACHE_HOME) override="${XDG_CACHE_HOME:-}" ;;
    XDG_CONFIG_HOME) override="${XDG_CONFIG_HOME:-}" ;;
    XDG_DATA_HOME) override="${XDG_DATA_HOME:-}" ;;
    XDG_STATE_HOME) override="${XDG_STATE_HOME:-}" ;;
    XDG_RUNTIME_DIR) override="${XDG_RUNTIME_DIR:-}" ;;
    *) return 1 ;;
  esac

  if [ -n "$override" ]; then
    printf '%s' "$override"
    return 0
  fi

  while IFS='|' read -r variable fallback description; do
    [ "$variable" = "$name" ] || continue
    if [ -n "$fallback" ]; then
      printf '%s/%s' "$HOME" "$fallback"
    fi
    return 0
  done < "$(/usr/bin/dirname "$0")/xdg_directories.psv"
  return 1
}

if ! TARGET="$(resolve_dir "$VAR_INPUT")"; then
  printf 'Unknown XDG variable: %s\n' "$VAR_INPUT"
  exit 0
fi

if [ -z "$TARGET" ]; then
  printf '%s is not set and has no default directory.\n' "$VAR_INPUT"
  exit 0
fi

case "$TARGET" in
  /*) ;;
  *)
    printf '%s must be an absolute path (got: %s).\n' "$VAR_INPUT" "$TARGET"
    exit 0
    ;;
esac

if [ -e "$TARGET" ] && [ ! -d "$TARGET" ]; then
  printf 'Cannot open %s: a file already exists at %s.\n' "$VAR_INPUT" "$TARGET"
  exit 0
fi

if [ ! -d "$TARGET" ]; then
  if [ "${VAR_INPUT#\$}" = XDG_RUNTIME_DIR ]; then
    umask 077
  fi
  if ! mkdir -p "$TARGET"; then
    printf 'Cannot create %s at %s. Check the path and permissions.\n' "$VAR_INPUT" "$TARGET"
    exit 0
  fi
fi

if ! "$OPEN_BIN" "$TARGET"; then
  printf 'Cannot open %s at %s in Finder.\n' "$VAR_INPUT" "$TARGET"
fi
