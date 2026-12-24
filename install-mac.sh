#!/bin/bash
# Builds Personal Life OS on this Mac and puts it in Applications.
# Run it from the source folder, or on its own: it then downloads the latest source from GitHub.
# Build tools go into one temporary folder that is removed after success. No administrator password is used.
set -euo pipefail
REPO=Personal-life-os1/Personal-life-os
say() { printf '\n\033[1m%s\033[0m\n' "$*"; }
fail() { printf '\n\033[1;31m%s\033[0m\n' "$*"; exit 1; }
# The application itself runs this with PLOS_STAGE set: it then only builds, into that folder.
STAGE=${PLOS_STAGE:-}
LOG=${PLOS_LOG:-"$HOME/Desktop/PLOS-build-log.txt"}
trap 'printf "\n\033[1;31mکار ونه شو. دا فایل راولېږئ / Failed. Please send this file:\n%s\033[0m\n" "$LOG"' ERR

[ "$(uname -s)" = Darwin ] || fail "دا یوازې پر میک چلېږي / This only runs on a Mac."
V=$(sw_vers -productVersion); MAJ=${V%%.*}; REST=${V#*.}; MIN=${REST%%.*}
if [ "$MAJ" -lt 13 ] || { [ "$MAJ" -eq 13 ] && [ "$MIN" -lt 3 ]; }; then fail "macOS 13.3 یا نوی پکار دی / macOS 13.3 or newer is needed (this is $V)."; fi
FREE=$(df -g "$HOME" | awk 'NR==2{print $4}'); [ "$FREE" -ge 8 ] || fail "لږ تر لږه 8 GB خالي ځای پکار دی / At least 8 GB of free space is needed."
: > "$LOG"; echo "macOS $V $(uname -m)" >> "$LOG"

if ! xcode-select -p >/dev/null 2>&1; then
  say "1/4  په راښکاره شوې کړکۍ کې Install کېکاږئ او تمه وکړئ / Click Install in the window that opened, then wait."
  xcode-select --install >/dev/null 2>&1 || true
  until xcode-select -p >/dev/null 2>&1 && xcrun --find clang >/dev/null 2>&1; do sleep 10; done
fi

W="$HOME/Library/Caches/plos-build"; mkdir -p "$W"
HERE=$(cd "$(dirname "$0")" 2>/dev/null && pwd || pwd)
if [ -f "$HERE/src-tauri/app/tauri.conf.json" ]; then cd "$HERE"; else
  rm -rf "$W/src"; mkdir -p "$W/src"
  curl -fsSL --retry 3 "https://codeload.github.com/$REPO/tar.gz/refs/heads/main" -o "$W/src.tar.gz"
  tar -xzf "$W/src.tar.gz" -C "$W/src" --strip-components 1; cd "$W/src"
fi
# Later signed releases are offered inside the application.
printf '{"plugins":{"updater":{"endpoints":["https://github.com/%s/releases/latest/download/latest.json"]}}}' "$REPO" > "$W/updates.json"
export CARGO_HOME="$W/cargo" RUSTUP_HOME="$W/rustup" npm_config_cache="$W/npm" CARGO_TARGET_DIR="$W/target"
export PATH="$W/node/bin:$CARGO_HOME/bin:$PATH"

say "2/4  د جوړولو وسایل ښکته کېږي / Downloading build tools"
if [ ! -x "$W/node/bin/node" ]; then
  case "$(uname -m)" in arm64) A=arm64 ;; *) A=x64 ;; esac
  B=https://nodejs.org/dist/latest-v22.x
  curl -fsSL --retry 3 "$B/SHASUMS256.txt" -o "$W/sums.txt"
  F=$(awk -v a="darwin-$A.tar.gz" 'index($2,a){print $2}' "$W/sums.txt")
  curl -fL --retry 3 --progress-bar "$B/$F" -o "$W/$F"
  (cd "$W" && grep " $F\$" sums.txt | shasum -a 256 -c - >> "$LOG")
  rm -rf "$W/node" "$W/node.part"; mkdir "$W/node.part"
  tar -xzf "$W/$F" -C "$W/node.part" --strip-components 1; mv "$W/node.part" "$W/node"; rm "$W/$F"
fi
if [ ! -x "$CARGO_HOME/bin/cargo" ]; then
  curl --proto '=https' --tlsv1.2 -fsSL --retry 3 https://sh.rustup.rs -o "$W/rustup.sh"
  sh "$W/rustup.sh" -y --no-modify-path --profile minimal >> "$LOG" 2>&1
fi

say "3/4  پروګرام جوړېږي. دا اوږد کار دی؛ کړکۍ مه تړئ / Building. This takes a while; keep this window open."
npm ci --no-audit --no-fund >> "$LOG" 2>&1
npx tauri build --bundles app --config "$W/updates.json" >> "$LOG" 2>&1 &
PID=$!
while kill -0 "$PID" 2>/dev/null; do printf '.'; sleep 5; done
wait "$PID"

SRC="$CARGO_TARGET_DIR/release/bundle/macos/Personal Life OS.app"
if [ -n "$STAGE" ]; then ditto "$SRC" "$STAGE/Personal Life OS.app"; cd "$HOME"; rm -rf "$W"; exit 0; fi

say "4/4  نصبېږي / Installing"
APP="Personal Life OS.app"
[ -d "$SRC" ]
D=/Applications; [ -w "$D" ] || { D="$HOME/Applications"; mkdir -p "$D"; }
osascript -e 'tell application id "com.personallifeos.desktop" to quit' >/dev/null 2>&1 || true; sleep 2
rm -rf "$D/$APP.new"; ditto "$SRC" "$D/$APP.new"; rm -rf "${D:?}/$APP"; mv "$D/$APP.new" "$D/$APP"
trap - ERR
cd "$HOME"; rm -rf "$W" "$LOG"
say "بشپړ شو! پروګرام په دې ځای کې دی / Done. The app is in: $D"
open "$D/$APP"
