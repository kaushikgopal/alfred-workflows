#!/bin/sh
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
case "$0" in */*) d="${0%/*}" ;; *) d="." ;; esac
exec "$d/../../bin/media-optimize-convert" ui "$@"
