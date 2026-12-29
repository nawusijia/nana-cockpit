#!/usr/bin/env bash
set -euo pipefail

PORT="${1:-8876}"
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
mkdir -p "$SCRIPT_DIR/data"

echo "Starting Review Bench at http://127.0.0.1:${PORT} ..."
exec python3 "$SCRIPT_DIR/server.py" --port "$PORT"
