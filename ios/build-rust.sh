#!/bin/bash
# Run by Xcode before it links: builds the Rust application for the chosen device.
# Works with a clean environment, because Xcode's own settings would confuse tools that run on the Mac itself.
set -euo pipefail
IOS=$(cd "$(dirname "$0")" && pwd); ROOT=$(dirname "$IOS")
W=${PLOS_TOOLS:-"$HOME/Library/Caches/plos-iphone"}
PLATFORM=${PLATFORM_NAME:-iphoneos}
case "$PLATFORM" in
  iphoneos) T=aarch64-apple-ios ;;
  iphonesimulator) if [ "$(uname -m)" = arm64 ]; then T=aarch64-apple-ios-sim; else T=x86_64-apple-ios; fi ;;
  *) echo "error: unknown platform $PLATFORM"; exit 1 ;;
esac
P="$W/node/bin:$W/cargo/bin:$HOME/.cargo/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
E=(HOME="$HOME" USER="${USER:-}" LANG=en_US.UTF-8 PATH="$P" DEVELOPER_DIR="${DEVELOPER_DIR:-$(xcode-select -p)}"
  IPHONEOS_DEPLOYMENT_TARGET="${IPHONEOS_DEPLOYMENT_TARGET:-16.4}" CARGO_TARGET_DIR="$W/target" CARGO_PROFILE_RELEASE_STRIP=false)
if [ -x "$W/cargo/bin/cargo" ]; then E+=(CARGO_HOME="$W/cargo" RUSTUP_HOME="$W/rustup"); fi
run() { env -i "${E[@]}" "$@"; }
cd "$ROOT"
[ -d node_modules ] || run npm ci --no-audit --no-fund
[ -f dist/index.html ] || run npm run build
run rustup target add "$T"
cd src-tauri
touch app/src/lib.rs # the interface in dist is part of this file
run cargo rustc --locked --release -p personal-life-os --lib --target "$T" --crate-type staticlib
mkdir -p "$IOS/lib/$PLATFORM"
cp "$W/target/$T/release/libplos_app.a" "$IOS/lib/$PLATFORM/libplos_app.a"
