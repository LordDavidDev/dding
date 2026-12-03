#!/bin/bash

rm -rf ~/.local/share/gnome-shell/extensions/dding@lorddaviddev.github.io/*
rm -rf .build
mkdir .build
meson setup --prefix=$HOME/.local/ ./ .build
ninja -C .build install
rm -rf .build

if [ -f /etc/lsb-release ]; then
    . /etc/lsb-release
fi

# Local Distribution specefic methods can be coded here

if  [ "$DISTRIB_ID" = "Ubuntu" ] && (($(bc <<< "$DISTRIB_RELEASE > 22"))); then
    echo "Installing Locally for Ubuntu Jammy and later...."
    rm -rf ~/.local/share/gnome-shell/extensions/ddingubuntu@lorddaviddev.github.io
    mv ~/.local/share/gnome-shell/extensions/dding@lorddaviddev.github.io ~/.local/share/gnome-shell/extensions/ddingubuntu@lorddaviddev.github.io
    sed -i "s#dding@lorddaviddev#ddingubuntu@lorddaviddev#" ~/.local/share/gnome-shell/extensions/ddingubuntu@lorddaviddev.github.io/metadata.json
    echo "Completed"
    echo "System install recommended for full functionality, please see AppArmor information on web site"
fi
