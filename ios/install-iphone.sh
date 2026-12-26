#!/bin/bash
# Builds the iPhone application on this Mac and puts it on the connected iPhone.
# Needs the full Xcode, signed in with an Apple account. No password is asked for or stored here.
# Build tools stay in one cache folder, so the next installation is quick.
set -euo pipefail
REPO=Personal-life-os1/Personal-life-os
W=${PLOS_TOOLS:-"${HOME:?}/Library/Caches/plos-iphone"}
LOG="${HOME:?}/Desktop/PLOS-iPhone-log.txt"
say() { printf '\n\033[1m%s\033[0m\n' "$*"; }
stop() { trap - ERR; printf '\n\033[1;33m%s\033[0m\n\n' "$*"; exit 1; }
trap 'printf "\n\033[1;31mکار ونه شو. دا فایل راولېږئ / Failed. Please send this file:\n%s\033[0m\n" "$LOG"' ERR
[ "$(uname -s)" = Darwin ] || stop "دا یوازې پر مک چلېږي / This only runs on a Mac."
: > "$LOG"; echo "macOS $(sw_vers -productVersion) $(uname -m)" >> "$LOG"

say "1/5  Xcode کتل کېږي / Checking Xcode"
X=$(ls -d /Applications/Xcode*.app 2>/dev/null | head -1 || true)
if [ -z "$X" ]; then
  open "macappstore://apps.apple.com/app/xcode/id497799835" || true
  stop "لومړی Xcode له App Store څخه نصب کړئ، یو ځل یې پرانیزئ، بیا دا کار له سره پیل کړئ.
Install Xcode from the App Store, open it once, then start this again."
fi
export DEVELOPER_DIR="$X/Contents/Developer"
if ! xcodebuild -checkFirstLaunchStatus >> "$LOG" 2>&1 || ! xcodebuild -version >> "$LOG" 2>&1; then
  open "$X"; stop "Xcode خلاص شو. Agree او Install ووهئ، تمه وکړئ چې بشپړ شي، بیا دا کار له سره پیل کړئ.
Xcode is open. Press Agree and Install, wait until it is ready, then start this again."
fi
if ! xcrun --sdk iphoneos --show-sdk-path >> "$LOG" 2>&1; then
  say "د iOS برخه ښکته کېږي / Downloading the iOS platform"; xcodebuild -downloadPlatform iOS >> "$LOG" 2>&1
fi
FREE=$(df -g "$HOME" | awk 'NR==2{print $4}'); [ "$FREE" -ge 12 ] || stop "لږ تر لږه 12 GB خالي ځای پکار دی / At least 12 GB of free space is needed (now $FREE)."

say "2/5  پروګرام او وسایل ښکته کېږي / Downloading the application and tools"
mkdir -p "$W"
HERE=$(cd "$(dirname "$0")" 2>/dev/null && pwd || pwd)
if [ -f "$HERE/../src-tauri/app/tauri.conf.json" ]; then S=$(cd "$HERE/.." && pwd); else
  S="$W/src"; rm -rf "${W:?}/src.new"; mkdir -p "$W/src.new"
  curl -fsSL --retry 3 "https://codeload.github.com/$REPO/tar.gz/refs/heads/main" -o "$W/src.tar.gz"
  tar -xzf "$W/src.tar.gz" -C "$W/src.new" --strip-components 1
  if [ -d "$S/node_modules" ] && cmp -s "$S/package-lock.json" "$W/src.new/package-lock.json"; then mv "$S/node_modules" "$W/src.new/node_modules"; fi
  rm -rf "${W:?}/src"; mv "$W/src.new" "$S"
fi
export CARGO_HOME="$W/cargo" RUSTUP_HOME="$W/rustup" npm_config_cache="$W/npm" PATH="$W/node/bin:$W/cargo/bin:$PATH"
if [ ! -x "$W/node/bin/node" ]; then
  case "$(uname -m)" in arm64) A=arm64 ;; *) A=x64 ;; esac
  B=https://nodejs.org/dist/latest-v22.x
  curl -fsSL --retry 3 "$B/SHASUMS256.txt" -o "$W/sums.txt"
  F=$(awk -v a="darwin-$A.tar.gz" 'index($2,a){print $2}' "$W/sums.txt")
  curl -fL --retry 3 --progress-bar "$B/$F" -o "$W/$F"
  (cd "$W" && grep " $F\$" sums.txt | shasum -a 256 -c - >> "$LOG")
  rm -rf "${W:?}/node.part"; mkdir "$W/node.part"
  tar -xzf "$W/$F" -C "$W/node.part" --strip-components 1; mv "$W/node.part" "$W/node"
fi
if [ ! -x "$W/cargo/bin/cargo" ]; then
  curl --proto '=https' --tlsv1.2 -fsSL --retry 3 https://sh.rustup.rs -o "$W/rustup.sh"
  sh "$W/rustup.sh" -y --no-modify-path --profile minimal >> "$LOG" 2>&1
fi
cd "$S"
[ -d node_modules ] || npm ci --no-audit --no-fund >> "$LOG" 2>&1
npm run build >> "$LOG" 2>&1
V=$(node -p "require('./package.json').version")

say "3/5  Apple حساب کتل کېږي / Checking the Apple account"
team() { defaults export com.apple.dt.Xcode - 2>/dev/null | node ios/pick.mjs team || true; }
TEAM=$(team)
if [ -z "$TEAM" ]; then
  open "$X"
  stop "Xcode خلاص شو. په Xcode کې: Settings ← Accounts ← + ← Apple Account، خپل Apple حساب ننباسئ، بیا دا کار له سره پیل کړئ.
In Xcode open Settings, Accounts, press +, choose Apple Account and sign in. Then start this again."
fi
printf 'DEVELOPMENT_TEAM = %s\n' "$TEAM" > ios/Team.xcconfig

phone() { xcrun devicectl list devices --json-output "$W/devices.json" >> "$LOG" 2>&1 || true
  if [ -f "$W/devices.json" ]; then node ios/pick.mjs phone < "$W/devices.json" || true; fi; }
say "4/5  آیفون د کیبل سره ونښلوئ، خلاص یې کړئ او Trust ووهئ / Connect the iPhone with a cable, unlock it and press Trust"
D=""; for _ in $(seq 60); do D=$(phone); [ -n "$D" ] && break; printf '.'; sleep 5; done
[ -n "$D" ] || stop "آیفون ونه موندل شو. کیبل وګورئ، بیا له سره پیل کړئ / No iPhone was found. Check the cable and start again."
read -r ID MODE NAME <<< "$D"; echo "  $NAME"
if [ "$MODE" = disabled ]; then
  stop "پر آیفون: Settings ← Privacy & Security ← Developer Mode چالان کړئ، آیفون بیا چالانېږي، بیا دا کار له سره پیل کړئ.
On the iPhone turn on Settings, Privacy & Security, Developer Mode. It restarts; then start this again."
fi

say "5/5  جوړېږي او نصبېږي. لومړی ځل اوږد وخت نیسي / Building and installing. The first time takes long."
xcodebuild -quiet -project ios/Muhasaba.xcodeproj -scheme Muhasaba -configuration Release -destination "id=$ID" -derivedDataPath "$W/xcode" \
  -allowProvisioningUpdates -allowProvisioningDeviceRegistration MARKETING_VERSION="$V" build >> "$LOG" 2>&1 &
PID=$!
while kill -0 "$PID" 2>/dev/null; do printf '.'; sleep 5; done
wait "$PID"
xcrun devicectl device install app --device "$ID" "$W/xcode/Build/Products/Release-iphoneos/Muhasaba.app" >> "$LOG" 2>&1
trap - ERR
say "بشپړ شو! پر آیفون «محاسبة النفس» پرانیزئ / Done. Open it on the iPhone."
echo "که «Untrusted Developer» ووینئ: Settings ← General ← VPN & Device Management ← خپل حساب ← Trust"
