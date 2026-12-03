#!/usr/bin/env bash
# Generate and merge PO files, then sync zh aliases.

set -euo pipefail

if [[ ! -f build/build.ninja ]]; then
  meson setup build
fi

ninja -C build dding-pot
ninja -C build dding-update-po
bash scripts/sync-zh-aliases.sh
