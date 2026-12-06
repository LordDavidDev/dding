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

# ---- configurable ----
BUILD_DIR="${BUILD_DIR:-build}"
PREFIX="${PREFIX:-/usr}"
PKG_NAME="${PKG_NAME:-gnome-shell-extension-dding}"
VERSION="${VERSION:-$(default_version)}"
if [ -z "$VERSION" ]; then
  echo "Could not derive package VERSION from environment or metadata.json" >&2
  exit 1
fi
MAINTAINER="${MAINTAINER:-LordDavidDev <341224562+LordDavidDev@users.noreply.github.com>}"
SECTION="${SECTION:-gnome}"
PRIORITY="${PRIORITY:-optional}"
DEFAULT_DESCRIPTION="DDING, David's Desktop Icons NG: a GNOME Shell extension that displays icons on the desktop"
DESCRIPTION="${DESCRIPTION:-$DEFAULT_DESCRIPTION}"
LICENSE="${LICENSE:-GPL-3+}"
DEPENDS="${DEPENDS:-gir1.2-gnomeautoar-0.1,
         gir1.2-gnomedesktop-4.0,
         gir1.2-gtk-4.0,
         gir1.2-adw-1,
         gnome-shell (>= 50~),
         gnome-shell (<< 52~),
         gjs,
         nautilus (>= 3.38)}"
HOMEPAGE="https://github.com/LordDavidDev/dding"
ARCH="all"
STAMP="$(date -u +%Y%m%d%H%M)"
WORKDIR="$(pwd)/debian"
ROOT="$WORKDIR/${PKG_NAME}_${VERSION}_${ARCH}"
DESTDIR="$ROOT"
DIST_DIR="${DIST_DIR:-$PWD/dist}"

rm -rf "$WORKDIR"
mkdir -p "$DESTDIR" "$ROOT/DEBIAN"
mkdir -p "$DIST_DIR"

# Configure/Build
if [ ! -d "$BUILD_DIR" ]; then
  meson setup "$BUILD_DIR" "$REPO_ROOT" --prefix="$PREFIX" --buildtype=release
fi
meson compile -C "$BUILD_DIR"

# Stage install
meson install -C "$BUILD_DIR" --destdir "$DESTDIR"

{
  echo "Package: $PKG_NAME"
  echo "Version: $VERSION"
  echo "Section: $SECTION"
  echo "Priority: $PRIORITY"
  echo "Architecture: $ARCH"
  echo "Maintainer: $MAINTAINER"
  [ -n "$DEPENDS" ] && echo "Depends: $DEPENDS"
  echo "License: $LICENSE"
  echo "Homepage: $HOMEPAGE"
  echo "Description: $DESCRIPTION"
} > "$ROOT/DEBIAN/control"

 cat >"$ROOT/DEBIAN/postinst" <<'EOS'
#!/bin/bash

echo 'Checking apparmor status..'

if systemctl status apparmor > /dev/null ; then
    echo 'Reloading apparmor rules...';
    systemctl restart apparmor;
else
    echo 'Apparmor not running, skipping'
fi
EOS

find "$ROOT" -type d -exec chmod 0755 {} +
find "$ROOT/DEBIAN" -type f ! -name "control" -exec chmod 0755 {} +
chmod 0644 "$ROOT/DEBIAN/control"
find "$DESTDIR$PREFIX" -type f ! -name "adw-ding.js" -exec chmod 0644 {} +
find "$DESTDIR$PREFIX" -type f -name "adw-ding.js" -exec chmod 0755 {} +
if [ -d "$DESTDIR/etc" ]; then
  find "$DESTDIR/etc" -type f -exec chmod 0644 {} +
fi

# Build .deb
package="${PKG_NAME}_${VERSION}-${STAMP}_${ARCH}.deb"
OUT="$DIST_DIR/$package"
dpkg-deb --build --root-owner-group "$ROOT" "$OUT"
echo "Built: $OUT"
