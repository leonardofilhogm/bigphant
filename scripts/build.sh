#!/usr/bin/env bash
#
# build.sh — produce distributable Bigphant builds.
#
#   macOS  : Apple Silicon (darwin/arm64) .app
#   Windows: x64 (windows/amd64) .exe
#
# Usage:
#   scripts/build.sh                    # build both targets, version 0.5.0
#   scripts/build.sh mac                # build macOS arm64 only
#   scripts/build.sh windows 0.5.1      # build Windows amd64 only, version 0.5.1
#   scripts/build.sh all 0.5.1          # build both targets, version 0.5.1
#
# VERSION defaults to 0.5.0 (kept in sync with build/linux/build-deb.sh's
# default). It's written into wails.json's info.productVersion for the
# duration of the build so it lands in the shipped app/exe version metadata
# (CFBundleVersion/CFBundleShortVersionString on macOS, file_version on
# Windows), then wails.json is restored to its original contents.
#
# Notes:
#   - Run from the repo root (or anywhere; the script cd's to the repo root).
#   - Cross-compiling to Windows works from macOS because Wails uses a
#     pure-Go WebView2 binding on Windows (no CGO toolchain needed).
#   - Outputs land in build/bin/, named bigphant-mac-v<VERSION>.app and
#     bigphant-windows-v<VERSION>.exe.
#
set -euo pipefail

# Resolve repo root (parent of this script's dir) and cd there.
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
cd "$ROOT_DIR"

TARGET="${1:-all}"
VERSION="${2:-0.5.0}"
WAILS_JSON="wails.json"
WAILS_JSON_BACKUP="$(mktemp)"

if ! command -v wails >/dev/null 2>&1; then
  echo "error: wails CLI not found. Install with:" >&2
  echo "  go install github.com/wailsapp/wails/v2/cmd/wails@latest" >&2
  exit 1
fi

if ! command -v node >/dev/null 2>&1; then
  echo "error: node not found (needed to set wails.json's productVersion)." >&2
  exit 1
fi

cp "$WAILS_JSON" "$WAILS_JSON_BACKUP"
restore_wails_json() {
  cp "$WAILS_JSON_BACKUP" "$WAILS_JSON"
  rm -f "$WAILS_JSON_BACKUP"
}
trap restore_wails_json EXIT

echo "==> Setting version $VERSION in ${WAILS_JSON}…"
node -e '
  const fs = require("fs");
  const path = process.argv[1];
  const version = process.argv[2];
  const config = JSON.parse(fs.readFileSync(path, "utf8"));
  config.info = { ...config.info, productVersion: version };
  fs.writeFileSync(path, JSON.stringify(config, null, 2) + "\n");
' "$WAILS_JSON" "$VERSION"

# Wipe previous artifacts once. (We can't use `wails build -clean` per-target:
# it empties build/bin, so the 2nd build would erase the 1st target's output.)
rm -rf build/bin
mkdir -p build/bin

# Baked into the binary so GetAppVersion()/device_meta.app_version match the
# shipped bundle version (docs/specs/update-check.md §4.1) — same $VERSION
# already written into wails.json above.
VERSION_LDFLAGS="-X bigphant/internal/version.Version=${VERSION}"

build_mac() {
  echo "==> Building macOS (darwin/arm64)…"
  wails build -platform darwin/arm64 -ldflags "$VERSION_LDFLAGS"
  local out="build/bin/bigphant-apple-silicon-v${VERSION}.app"
  mv build/bin/bigphant.app "$out"
  echo "    -> $out"
}

build_windows() {
  echo "==> Building Windows (windows/amd64)…"
  # -nsis would produce an installer but requires makensis (not bundled);
  # the plain .exe is the portable artifact.
  wails build -platform windows/amd64 -ldflags "$VERSION_LDFLAGS"
  local out="build/bin/bigphant-winx64-v${VERSION}.exe"
  mv build/bin/bigphant.exe "$out"
  echo "    -> $out"
}

case "$TARGET" in
  mac|macos|darwin)   build_mac ;;
  win|windows)        build_windows ;;
  all)                build_mac; build_windows ;;
  *)
    echo "error: unknown target '$TARGET' (expected: mac | windows | all)" >&2
    exit 1
    ;;
esac

echo
echo "Done. Artifacts in build/bin/:"
ls -1 build/bin 2>/dev/null || true
