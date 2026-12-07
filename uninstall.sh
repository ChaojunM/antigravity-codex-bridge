#!/usr/bin/env bash
set -euo pipefail

TARGET_DIR="$HOME/.gemini/config/plugins/codex-bridge"
DATA_DIR="$HOME/.gemini/antigravity/plugin_data/codex-bridge"

if [ -d "$TARGET_DIR" ]; then
  rm -rf "$TARGET_DIR"
  echo "[OK] Removed plugin directory: $TARGET_DIR"
else
  echo "[INFO] Plugin directory not found: $TARGET_DIR"
fi

read -r -p "Also remove saved per-conversation preferences in $DATA_DIR? [y/N] " ans
if [[ "${ans:-}" =~ ^[Yy]$ ]] && [ -d "$DATA_DIR" ]; then
  rm -rf "$DATA_DIR"
  echo "[OK] Removed data directory: $DATA_DIR"
fi

echo "[DONE] Codex Bridge uninstalled."
