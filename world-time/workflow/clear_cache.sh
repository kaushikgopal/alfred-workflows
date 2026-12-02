#!/bin/sh
set -eu

cache_dir="${alfred_workflow_cache:-$HOME/Library/Caches/com.runningwithcrayons.Alfred/Workflow Data/kau.sh.alfred.worldtime}"

if [ -d "$cache_dir" ]; then
  rm -rf \
    "$cache_dir/images" \
    "$cache_dir/weather" \
    "$cache_dir/pollen" \
    "$cache_dir/previews" \
    "$cache_dir/.schema_version"
  rm -f "$cache_dir"/.lock-*
fi

printf 'Cleared World Time cache\n'
