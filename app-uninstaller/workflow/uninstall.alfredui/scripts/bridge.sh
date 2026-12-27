#!/bin/sh
case "$0" in */*) d="${0%/*}" ;; *) d="." ;; esac
exec "$d/../../bin/app-uninstaller" ui "$@"
