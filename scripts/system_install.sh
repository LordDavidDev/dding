#!/usr/bin/env bash
set -euo pipefail

repo_root="$(cd "$(dirname "$0")/.." && pwd)"
build_dir="$(mktemp -d "${TMPDIR:-/tmp}/dding-build.XXXXXX")"
cleanup() {
    rm -rf "$build_dir"
}
trap cleanup EXIT

meson setup "$repo_root" "$build_dir"
ninja -C "$build_dir"
ninja -C "$build_dir" install
