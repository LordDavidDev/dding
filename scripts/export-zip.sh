#!/usr/bin/env bash

# Export extension as zip file for extensions.gnome.org
# ----------------------------------------------------
#
# Usage:
# ./scripts/export-zip.sh - builds extension & creates zip inside dist/

set -euo pipefail

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
BUILD_DIR="${REPO_DIR}/builddir"
UUID="dding@lorddaviddev.github.io"
LOCAL_PREFIX="${REPO_DIR}/${UUID}"
EXTENSIONS_DIR="${LOCAL_PREFIX}/share/gnome-shell/extensions/${UUID}"
SCHEMADIR="${LOCAL_PREFIX}/share/glib-2.0/schemas"
DIST_DIR="${DIST_DIR:-$REPO_DIR/dist}"

cleanup() {
  rm -rf "${BUILD_DIR}" "${LOCAL_PREFIX}"
}
trap cleanup EXIT

mkdir -p "${DIST_DIR}"

# Clean any leftover build or staging directories
rm -rf "${BUILD_DIR}" "${LOCAL_PREFIX}"

# Meson build
echo "# -------------------"
echo "# Building with meson"
echo "# -------------------"

meson setup --prefix="${LOCAL_PREFIX}" --localedir=locale "${BUILD_DIR}" "${REPO_DIR}"
ninja -C "${BUILD_DIR}"
ninja -C "${BUILD_DIR}" install

# Create distribution ZIP file
echo -e "\\n# --------------------------"
echo "# Create extension ZIP file"
echo "# --------------------------"
rm -rf "${REPO_DIR}/${UUID}.zip" "${LOCAL_PREFIX}/${UUID}.zip"
cd "${LOCAL_PREFIX}"
cp -r "${SCHEMADIR}" .
rm -f "./schemas/gschemas.compiled"
cp -r "${EXTENSIONS_DIR}"/* .
zip -qr "${UUID}.zip" ./*.js ./*.json ./locale ./schemas ./app ./utils ./dependencies
mv -f "${UUID}.zip" "${DIST_DIR}/"
cd "${REPO_DIR}"
