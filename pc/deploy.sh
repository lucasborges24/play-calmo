#!/usr/bin/env bash
# Copia o build do PC para ~/.local/share/play-calmo e (re)inicia o serviço de usuário play-calmo,
# que sobe sozinho quando você entra no PC. Antes: npm run pc:build.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
TARGET="$HOME/.local/share/play-calmo"
NODE_BIN="$(command -v node)"
UNIT_DIR="$HOME/.config/systemd/user"

[ -f "$ROOT/dist-web/index.html" ] || { echo "Falta o build: rode npm run pc:build"; exit 1; }
mkdir -p "$TARGET/pc" "$UNIT_DIR"
rm -rf "$TARGET/dist-web.new"
cp -r "$ROOT/dist-web" "$TARGET/dist-web.new"
rm -rf "$TARGET/dist-web"
mv "$TARGET/dist-web.new" "$TARGET/dist-web"
cp "$ROOT/pc/server.mjs" "$ROOT/pc/feed.mjs" "$TARGET/pc/"

cat > "$UNIT_DIR/play-calmo.service" <<UNIT
[Unit]
Description=Play Calmo (servidor local, http://127.0.0.1:8765)

[Service]
ExecStart=$NODE_BIN $TARGET/pc/server.mjs
Environment=PLAY_CALMO_WEB_DIR=$TARGET/dist-web
Restart=always
RestartSec=2

[Install]
WantedBy=default.target
UNIT

systemctl --user daemon-reload
systemctl --user enable play-calmo.service >/dev/null
systemctl --user restart play-calmo.service
sleep 1
systemctl --user is-active play-calmo.service
