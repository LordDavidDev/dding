#!/bin/bash
set -euo pipefail

repo_root="$(cd "$(dirname "$0")/.." && pwd)"
build_dir="$(mktemp -d "${TMPDIR:-/tmp}/dding-build.XXXXXX")"
cleanup() {
    rm -rf "$build_dir"
}
trap cleanup EXIT

meson setup --prefix="$HOME/.local" "$repo_root" "$build_dir"
ninja -C "$build_dir"

ext_dir="$HOME/.local/share/gnome-shell/extensions/dding@lorddaviddev.github.io"
rm -rf -- "$ext_dir"
ninja -C "$build_dir" install

if [ -f /etc/lsb-release ]; then
    . /etc/lsb-release
fi

# Local Distribution specefic methods can be coded here

ubuntu_release="${DISTRIB_RELEASE:-0}"
if [ "${DISTRIB_ID:-}" = "Ubuntu" ] && [[ "${ubuntu_release%%.*}" =~ ^[0-9]+$ ]] && (( 10#${ubuntu_release%%.*} >= 22 )); then
    echo "Installing Locally for Ubuntu Jammy and later...."
    ubuntu_dir="$HOME/.local/share/gnome-shell/extensions/ddingubuntu@lorddaviddev.github.io"
    rm -rf -- "$ubuntu_dir"
    mv "$ext_dir" "$ubuntu_dir"
    sed -i "s#dding@lorddaviddev#ddingubuntu@lorddaviddev#" "$ubuntu_dir/metadata.json"
    echo "Completed"
    echo "System install recommended for full functionality, please see AppArmor information on web site"
fi
