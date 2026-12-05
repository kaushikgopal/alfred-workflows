#!/bin/sh
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
exec /bin/sh "${SCRIPT_DIR}/../../bin/run_node.sh" "${SCRIPT_DIR}/../../bin/ui_bridge.ts" "$@"
