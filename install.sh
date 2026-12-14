#!/bin/bash
# MMM-OpenSky-Weather installer — run it from this folder (install OpenSky first):   ./install.sh
# Safe to run again (that's also how you update: git pull && ./install.sh). `opensky update` needs nothing extra.
#
#   ./install.sh                 install / update, then restart OpenSky
#   ./install.sh --yes           no questions (restarts OpenSky without asking)
#   ./install.sh --no-services   link the module + settings only: no systemd override, no restart
#   ./install.sh --opensky DIR   where OpenSky is (default ~/OpenSky)
#   ./install.sh --home DIR      OpenSky's runtime (default ~/.local/share/opensky)
#   ./install.sh --uninstall     remove the Weather page (config/weather.json is kept)
#
# What it puts where (no OpenSky file is changed, so `opensky update` keeps working):
#   <OpenSky>/modules/MMM-OpenSky-Weather    a link to this folder (OpenSky links every MMM-OpenSky-* into MagicMirror)
#   <OpenSky>/config/weather.json            YOUR Weather settings: cities, sections… (from weather.example.json)
#   ~/.config/systemd/user/opensky.service.d/weather.conf
#                                            loads OpenSky's config through mm-config.js, which adds the button
set -euo pipefail

REPO="$(cd "$(dirname "$(readlink -f "$0")")" && pwd)"
OPENSKY="$HOME/OpenSky"
RUNTIME="$HOME/.local/share/opensky"
YES=0; SERVICES=1; UNINSTALL=0
while [ $# -gt 0 ]; do
  case "$1" in
    --yes|-y) YES=1 ;;
    --no-services) SERVICES=0 ;;
    --opensky) OPENSKY="$2"; shift ;;
    --home) RUNTIME="$2"; shift ;;
    --uninstall) UNINSTALL=1 ;;
    -h|--help) sed -n 2,16p "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "Unknown option: $1 (try --help)"; exit 1 ;;
  esac
  shift
done
[ -t 0 ] || YES=1

MODULE="MMM-OpenSky-Weather"
MM="$RUNTIME/MagicMirror"
CONFIG="$OPENSKY/config"
OVERRIDE="$HOME/.config/systemd/user/opensky.service.d/weather.conf"
WRAPPER_LINK="$MM/config/opensky-weather.js"

say()  { printf '\n\033[1;34m▸ %s\033[0m\n' "$*"; }
ok()   { printf '  \033[32m✓\033[0m %s\n' "$*"; }
warn() { printf '  \033[33m⚠ %s\033[0m\n' "$*"; }
die()  { printf '\n\033[31m✗ %s\033[0m\n' "$*"; exit 1; }
ask()  { # ask "Question?" default(y/n) → 0 for yes
  [ $YES = 1 ] && { [ "$2" = y ]; return; }
  local a; read -r -p "  $1 [$( [ "$2" = y ] && echo Y/n || echo y/N )] " a; a="${a:-$2}"; [[ "$a" =~ ^[Yy] ]]
}
restart_opensky() {
  if ! systemctl --user cat opensky.service >/dev/null 2>&1; then warn "No opensky.service (OpenSky installed with --no-services?): restart it yourself"; return; fi
  if ask "Restart OpenSky now?" y; then
    if command -v opensky >/dev/null 2>&1; then opensky restart; else systemctl --user restart opensky.service; fi
    ok "Restarting — the screen comes back in a few seconds"
  else
    echo "  Later: opensky restart"
  fi
}

# ---------------------------------------------------------------- uninstall
if [ $UNINSTALL = 1 ]; then
  say "Removing the Weather page"
  rm -f "$OVERRIDE" && rmdir "$(dirname "$OVERRIDE")" 2>/dev/null || true
  systemctl --user daemon-reload 2>/dev/null || true
  [ -L "$OPENSKY/modules/$MODULE" ] && rm -f "$OPENSKY/modules/$MODULE"
  [ -L "$MM/modules/$MODULE" ] && rm -f "$MM/modules/$MODULE"
  rm -f "$WRAPPER_LINK"
  ok "Removed (your settings stay in $CONFIG/weather.json; delete it if you like)"
  restart_opensky
  exit 0
fi

# ---------------------------------------------------------------- checks
say "Checking OpenSky"
[ -d "$OPENSKY/modules" ] && [ -f "$OPENSKY/config/config.js" ] || die "No OpenSky at $OPENSKY. Install OpenSky first, or use --opensky DIR."
[ -f "$MM/js/electron.js" ] || die "No MagicMirror at $MM. Run OpenSky's ./install.sh first, or use --home DIR."
[ -f "$MM/modules/opensky-lib/weather.js" ] || warn "OpenSky's shared library isn't linked into MagicMirror yet (run OpenSky's ./install.sh)"
ok "OpenSky in $OPENSKY, MagicMirror in $MM"

# ---------------------------------------------------------------- module
say "Connecting the Weather page to OpenSky"
if [ "$(readlink -f "$OPENSKY/modules/$MODULE" 2>/dev/null || true)" != "$REPO" ]; then
  [ -e "$OPENSKY/modules/$MODULE" ] && [ ! -L "$OPENSKY/modules/$MODULE" ] && die "$OPENSKY/modules/$MODULE exists and isn't a link. Move it away first."
  ln -sfn "$REPO" "$OPENSKY/modules/$MODULE"
fi
ln -sfn "$OPENSKY/modules/$MODULE" "$MM/modules/$MODULE"
ok "Linked $OPENSKY/modules/$MODULE → $REPO"

# ---------------------------------------------------------------- settings
say "Your settings ($CONFIG/weather.json)"
if [ -f "$CONFIG/weather.json" ]; then
  ok "Already there (left as it is)"
else
  cp "$REPO/weather.example.json" "$CONFIG/weather.json"
  ok "Created from weather.example.json: add your cities there"
fi

# ---------------------------------------------------------------- service override
if [ $SERVICES = 0 ]; then
  say "Done (no systemd override, no restart: --no-services)"
  echo "  To show the button, start MagicMirror with MM_CONFIG_FILE=$WRAPPER_LINK"
  echo "  after:  ln -sfn $REPO/mm-config.js $WRAPPER_LINK"
  exit 0
fi

say "Adding the Weather button (systemd override for opensky.service)"
mkdir -p "$(dirname "$OVERRIDE")"
cat > "$OVERRIDE" <<EOF
# Added by MMM-OpenSky-Weather's install.sh: load OpenSky's config through the Weather page's wrapper.
# MagicMirror only accepts a config file inside its own folder, so the link is re-made on every start.
# To go back to OpenSky's plain config:  $REPO/install.sh --uninstall
[Service]
Environment=MM_CONFIG_FILE=$WRAPPER_LINK
ExecStartPre=/bin/ln -sfn $REPO/mm-config.js $WRAPPER_LINK
EOF
ln -sfn "$REPO/mm-config.js" "$WRAPPER_LINK"
systemctl --user daemon-reload
ok "$OVERRIDE"

restart_opensky

say "All set!"
cat <<EOF
  Settings:  $CONFIG/weather.json      (README.md explains every setting)
  Layout:    $REPO/MMM-OpenSky-Weather.css
  Update:    cd $REPO && git pull && ./install.sh
  Remove:    $REPO/install.sh --uninstall
EOF
