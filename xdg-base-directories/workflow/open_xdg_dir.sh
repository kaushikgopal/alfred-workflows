#!/bin/sh
# Resolve an XDG Base Directory variable name, create the directory if missing,
# and open it in Finder. Prints a user-facing message only when an action cannot
# be completed (e.g. $XDG_RUNTIME_DIR unset).
set -eu

VAR_INPUT="${1:-}"
OPEN_BIN="${XDG_OPEN_BIN:-/usr/bin/open}"

resolve_dir() {
  case "$1" in
    '$XDG_BIN_HOME'|'XDG_BIN_HOME')
      printf '%s' "${XDG_BIN_HOME:-$HOME/.local/bin}"
      ;;
    '$XDG_CACHE_HOME'|'XDG_CACHE_HOME')
      printf '%s' "${XDG_CACHE_HOME:-$HOME/.cache}"
      ;;
    '$XDG_CONFIG_HOME'|'XDG_CONFIG_HOME')
      printf '%s' "${XDG_CONFIG_HOME:-$HOME/.config}"
      ;;
    '$XDG_DATA_HOME'|'XDG_DATA_HOME')
      printf '%s' "${XDG_DATA_HOME:-$HOME/.local/share}"
      ;;
    '$XDG_STATE_HOME'|'XDG_STATE_HOME')
      printf '%s' "${XDG_STATE_HOME:-$HOME/.local/state}"
      ;;
    '$XDG_RUNTIME_DIR'|'XDG_RUNTIME_DIR')
      printf '%s' "${XDG_RUNTIME_DIR:-}"
      ;;
    *)
      return 1
      ;;
  esac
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
  mkdir -p "$TARGET"
fi

"$OPEN_BIN" "$TARGET"
