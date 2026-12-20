#!/bin/sh
set -eu

cache_dir="${alfred_workflow_cache:-$HOME/Library/Caches/com.runningwithcrayons.Alfred/Workflow Data/kau.sh.alfred.worldtime}"
workflow_dir=$(CDPATH= cd "$(dirname "$0")" && pwd)
contract="$workflow_dir/cache-contract.json"

if [ -d "$cache_dir" ]; then
  clear_paths=$(/usr/bin/plutil -extract clearPaths raw -o - "$contract")
  set -f
  set --
  for key in $clear_paths; do
    relative_path=$(/usr/bin/plutil -extract "paths.$key" raw -o - "$contract")
    set -- "$@" "$cache_dir/$relative_path"
  done
  set +f
  if ! rm -rf "$@" 2>/dev/null; then
    printf 'Could not clear World Time cache in %s\n' "$cache_dir"
    exit 0
  fi
  # Lock files must retain their inode while a background worker may hold it.
fi

printf 'Cleared cached photos, weather, and pollen\n'
