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

PKG_NAME="${PKG_NAME:-gnome-shell-extension-dding}"
VERSION="${VERSION:-$(default_version)}"
if [ -z "$VERSION" ]; then
  echo "Could not derive package VERSION from environment or metadata.json" >&2
  exit 1
fi
# RPM macro to set dist
RELEASE="${RELEASE:-1%{?dist}}"
DEFAULT_SUMMARY="DDING, David's Desktop Icons NG: a GNOME Shell extension that displays icons on the desktop"
SUMMARY="${SUMMARY:-$DEFAULT_SUMMARY}"
LICENSE_TEXT="${LICENSE_TEXT:-GPL-3.0-or-later}"
URL="${URL:-https://github.com/LordDavidDev/dding}"
PREFIX="${PREFIX:-/usr}"
NOARCH="${NOARCH:-1}"
LOCALE_DOMAIN="${LOCALE_DOMAIN:-dding}"
DIST_DIR="${DIST_DIR:-$PWD/dist}"

REQUIRES="${REQUIRES:-gnome-shell >= 50, \
         gnome-shell < 52, \
         gjs, \
         nautilus >= 3.38, \
         gsettings-desktop-schemas}"

TOPDIR="$PWD/rpmbuild"
SOURCEDIR="$TOPDIR/SOURCES"
SPECDIR="$TOPDIR/SPECS"
BUILDDIR="$TOPDIR/BUILD"
BUILDROOT="$TOPDIR/BUILDROOT"
RPMDIR="$TOPDIR/RPMS"
SRPMDIR="$TOPDIR/SRPMS"
RPMDBDIR="$TOPDIR/RPMDB"
TMPDIR_RPM="$TOPDIR/TMP"
SPECFILE="$SPECDIR/${PKG_NAME}.spec"

mkdir -p "$SOURCEDIR" "$SPECDIR" "$BUILDDIR" "$BUILDROOT" "$RPMDIR" "$SRPMDIR" "$RPMDBDIR" "$TMPDIR_RPM"
mkdir -p "$DIST_DIR"

rpmdb --dbpath "$RPMDBDIR" --initdb >/dev/null 2>&1 || :

BUILD_DIR="${BUILD_DIR:-build}"

if [ ! -d "$BUILD_DIR" ]; then
  meson setup "$BUILD_DIR" "$REPO_ROOT" --prefix="$PREFIX" --buildtype=release
fi

meson dist -C "$BUILD_DIR" --allow-dirty

DISTDIR="$BUILD_DIR/meson-dist"
shopt -s nullglob
tarballs=( "$DISTDIR"/*.tar.xz )
shopt -u nullglob
if [ ${#tarballs[@]} -eq 0 ]; then
  echo "No dist tarballs found in $DISTDIR" >&2
  exit 1
fi

TARBALL_SRC="$(ls -t "$DISTDIR"/*.tar.xz | head -n1)"
EXTRACT_ENTRY="$(tar -tf "$TARBALL_SRC" | sed -n '1p')"
EXTRACT_DIR="${EXTRACT_ENTRY%%/*}"
TARBALL_BASENAME="$(basename "$TARBALL_SRC")"
cp -f "$TARBALL_SRC" "$SOURCEDIR/$TARBALL_BASENAME"


cat >"$SPECFILE" <<EOF
Name:           ${PKG_NAME}
Version:        ${VERSION}
Release:        ${RELEASE}
Summary:        ${SUMMARY}
License:        ${LICENSE_TEXT}
$( [ -n "$URL" ] && echo "URL:            $URL" )
Source0:        ${TARBALL_BASENAME}
$( [ "$NOARCH" = "1" ] && echo "BuildArch:      noarch" )
BuildRequires:  meson, ninja-build, gettext
Requires:       ${REQUIRES}

%description
${SUMMARY}

%prep
%setup -q -n ${EXTRACT_DIR}

%build
meson setup _build --prefix=%{_prefix} --buildtype=release
meson compile -C _build

%install
rm -rf %{buildroot}
meson install -C _build --destdir %{buildroot}

find "%{buildroot}%{_prefix}" -xtype f -o -type f -o -type l | sed "s|%{buildroot}||" > filelist || :

# Restart AppArmor if present and active
%post
if command -v systemctl >/dev/null 2>&1; then
  if systemctl is-active --quiet apparmor.service; then
    echo 'Reloading AppArmor profiles...'
    systemctl restart apparmor.service >/dev/null 2>&1 || :
  fi
fi

%postun
if command -v systemctl >/dev/null 2>&1; then
  if systemctl is-active --quiet apparmor.service; then
    echo 'Reloading AppArmor profiles (postun)...'
    systemctl restart apparmor.service >/dev/null 2>&1 || :
  fi
fi

%files -f filelist
%defattr(-,root,root,-)
%attr(0644,root,root) %config(noreplace) /etc/apparmor.d/dding
%license  COPYING*
%doc README*  HISTORY*

%changelog
* $(date +"%a %b %d %Y") LordDavidDev <341224562+LordDavidDev@users.noreply.github.com> - ${VERSION}-${RELEASE}
- Initial RPM build
EOF

rpmbuild -bb --nodeps "$SPECFILE" \
  --define "_topdir $TOPDIR" \
  --define "_sourcedir $SOURCEDIR" \
  --define "_specdir $SPECDIR" \
  --define "_builddir $BUILDDIR" \
  --define "_buildrootdir $BUILDROOT" \
  --define "_rpmdir $RPMDIR" \
  --define "_srcrpmdir $SRPMDIR" \
  --define "_dbpath $RPMDBDIR" \
  --define "_tmppath $TMPDIR_RPM" \
  --define "_prefix $PREFIX" \
  --define "LOCALE_DOMAIN $LOCALE_DOMAIN"

echo "RPMS => $TOPDIR/RPMS/*/*.rpm"
mv "$TOPDIR"/RPMS/*/*.rpm "$DIST_DIR"/
