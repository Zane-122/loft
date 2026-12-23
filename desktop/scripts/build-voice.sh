#!/bin/bash
# Builds the Mac app's speech helper (desktop/voice) for Apple silicon and Intel in one file: build/voice/loft-voice
# Needs Xcode 26 or later. Without it the app still builds, and Talk uses the computer's dictation instead.
set -euo pipefail
cd "$(dirname "$0")/.."
[ "$(uname)" = Darwin ] || { echo "Only for Macs, skipping"; exit 0; }
out=build/voice; tmp=$(mktemp -d); mkdir -p "$out"; trap 'rm -rf "$tmp"' EXIT
sdk=$(xcrun --sdk macosx --show-sdk-version); [ "${sdk%%.*}" -ge 26 ] || { echo "Xcode 26 or later is needed (this one has the macOS $sdk SDK)"; exit 1; }
for arch in arm64 x86_64; do xcrun --sdk macosx swiftc -O -swift-version 5 -target "$arch-apple-macos12.0" -o "$tmp/$arch" voice/loft-voice.swift & pids="${pids:-} $!"; done
for p in $pids; do wait "$p"; done
lipo -create -output "$out/loft-voice" "$tmp/arm64" "$tmp/x86_64"; chmod 755 "$out/loft-voice"
lipo -archs "$out/loft-voice"
