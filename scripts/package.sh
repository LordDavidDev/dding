#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="${REPO_ROOT:-$(cd "$SCRIPT_DIR/.." && pwd)}"

default_version() {
  local metadata="$REPO_ROOT/metadata.json"
  local ver=""
  if [ -f "$metadata" ]; then
    ver="$(sed -nE 's/.*"version-name"[[:space:]]*:[[:space:]]*"([^"]+)".*/\1/p' "$metadata" | head -n1)"
    if [ -z "$ver" ]; then
      ver="$(sed -nE 's/.*"version"[[:space:]]*:[[:space:]]*([0-9]+).*/\1/p' "$metadata" | head -n1)"
    fi
  fi
  printf '%s' "$ver"
}

RAW_VERSION="${VERSION:-$(default_version)}"
VERSION="$(printf '%s' "$RAW_VERSION" | sed -E 's|^refs/tags/||; s|^[Gg]tk4-||; s|^v||')"
COMMIT_SHA="${COMMIT_SHA:-$(git rev-parse HEAD)}"
DIST_DIR="${DIST_DIR:-$PWD/dist}"

if [ -z "$VERSION" ]; then
  echo "Could not derive package VERSION from input or metadata.json: $RAW_VERSION" >&2
  exit 1
fi

mkdir -p "$DIST_DIR"
find "$DIST_DIR" -maxdepth 1 -type f -delete

export VERSION COMMIT_SHA DIST_DIR

"$SCRIPT_DIR/make-rpm.sh"
"$SCRIPT_DIR/make-deb.sh"
"$SCRIPT_DIR/make-arch.sh"
"$SCRIPT_DIR/export-zip.sh"
