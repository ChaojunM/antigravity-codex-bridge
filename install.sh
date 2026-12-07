#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
TARGET_DIR="$HOME/.gemini/config/plugins/codex-bridge"

echo "=== Antigravity Codex Bridge Installer (v1.2.0) ==="

if ! command -v node >/dev/null 2>&1; then
  echo "[ERROR] Node.js not found. Please install Node.js 22+ first: https://nodejs.org/"
  exit 1
fi

NODE_VER="$(node -v)"
NODE_MAJOR="$(node -p "process.versions.node.split('.')[0]")"
echo "[OK] Detected Node.js $NODE_VER"
if [ "$NODE_MAJOR" -lt 22 ]; then
  echo "[ERROR] Node.js 22+ is required (built-in WebSocket). Current version: $NODE_VER"
  exit 1
fi

if command -v codex >/dev/null 2>&1 || [ -x "/Applications/Codex.app/Contents/Resources/codex" ] || ls "$HOME"/.vscode/extensions/openai.chatgpt-*/bin/*/codex >/dev/null 2>&1; then
  echo "[OK] Detected local OpenAI Codex installation."
else
  echo "[WARN] OpenAI Codex not detected yet. Make sure Codex Desktop, VS Code Codex extension, or 'npm i -g @openai/codex' is installed and logged in."
fi

for f in plugin.json mcp_config.json dist/server.mjs dist/app.html skills/codex-bridge/SKILL.md; do
  if [ ! -f "$SCRIPT_DIR/$f" ]; then
    echo "[ERROR] Missing required file: $SCRIPT_DIR/$f"
    exit 1
  fi
done

mkdir -p "$(dirname "$TARGET_DIR")"
rm -rf "$TARGET_DIR"
mkdir -p "$TARGET_DIR"

cp "$SCRIPT_DIR/plugin.json" "$TARGET_DIR/"
cp "$SCRIPT_DIR/mcp_config.json" "$TARGET_DIR/"
[ -f "$SCRIPT_DIR/README.md" ] && cp "$SCRIPT_DIR/README.md" "$TARGET_DIR/"
cp -R "$SCRIPT_DIR/assets" "$TARGET_DIR/"
cp -R "$SCRIPT_DIR/dist" "$TARGET_DIR/"
cp -R "$SCRIPT_DIR/skills" "$TARGET_DIR/"

echo ""
echo "[DONE] Installed Codex Bridge to: $TARGET_DIR"
echo "Next steps:"
echo "  1. Open Antigravity (auto-discovered, no manual config edit needed)."
echo "  2. Expand the right side pane -> click '+' -> select 'Codex Bridge'."
echo "  3. Optional live TUI viewer: codex --remote ws://127.0.0.1:4500"
