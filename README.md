# DDING — David's Desktop Icons NG

[![CI](https://github.com/LordDavidDev/dding/actions/workflows/ci.yml/badge.svg)](https://github.com/LordDavidDev/dding/actions/workflows/ci.yml)

<p style="text-align: center;">
    <img src="media/Screenshot7.png" width="800px"/>
</p>

DDING (David's Desktop Icons NG) shows file and folder icons on the GNOME desktop, with drag and drop, GNOME Files integration, a layout manager that remembers arrangements per monitor setup, and optional HTML desktop widgets.

DDING is a hard fork of [Gtk4 Desktop Icons NG (Adw-DING)](https://gitlab.com/smedius/desktop-icons-ng) 100.31 by Sundeep Mediratta, which is itself a fork of [Desktop Icons NG (DING)](https://gitlab.com/rastersoft/desktop-icons-ng) by Sergio Costas. The full history of both projects is kept in this repository.

## How DDING differs from Gtk4 Desktop Icons NG

- **Its own identity.** UUID `dding@lorddaviddev.github.io`, settings schema `org.gnome.shell.extensions.dding`, application ID `io.github.lorddaviddev.dding` and data folder `~/.local/share/io.github.lorddaviddev.dding`. It can be installed next to Gtk4 Desktop Icons NG, but only enable one of them at a time. Settings are not shared.
- **About sixty bug fixes** on top of 100.31, including:
  - A single file whose name is not valid UTF-8 no longer leaves the desktop empty.
  - Dropping files on the Trash icon or on an app launcher works again.
  - Drag and drop decides between copy and move by the destination's disk, not the Desktop's, so dragging to a folder link on another drive copies instead of moving.
  - A failed or cancelled archive extraction can no longer delete files through a symbolic link.
  - Home, Trash and drive icons are kept out of Ctrl+C/Ctrl+X and dock file operations.
  - "Email to…" can no longer be tricked by file names into moving files, and runs zip without freezing the desktop.
  - GNOME Shell no longer loads GTK4, libadwaita and WebKit through the extension.
  - Keep-stacked mode, unplugged monitors, slow thumbnails, keyboard shortcuts in text fields, the graphics-card launch option, D-Bus availability, shutdown saves and many smaller lifecycle problems are fixed.
  - Desktop widgets: backend consent is tied to a fingerprint of the backend, writes to backends no longer block, and bridge messages are checked against the sending view.
- **Widgets** downloaded with "Download Latest" come from the latest release of this repository.

## Install

Requirements are the same as for Gtk4 Desktop Icons NG (see [Requirements](#requirements)): GNOME Shell 50 or 51 on Wayland, GNOME Files, GJS, and Meson and Ninja to build.

```bash
git clone https://github.com/LordDavidDev/dding.git
cd dding
./scripts/local_install.sh
```

Disable any other desktop icons extension, log out and back in, then enable DDING:

```bash
gnome-extensions enable dding@lorddaviddev.github.io
```

Each [release](https://github.com/LordDavidDev/dding/releases) also has a ready-made extension ZIP. Unzip it into `~/.local/share/gnome-shell/extensions/dding@lorddaviddev.github.io` and run `glib-compile-schemas schemas/` in that folder.

### Updating

DDING is not on extensions.gnome.org, so it does not update itself. From your clone, run:

```bash
./scripts/update.sh
```

It pulls the latest version and reinstalls it; the new version loads after you log out and back in.

### Moving over from Gtk4 Desktop Icons NG

To keep your settings and icon layout, copy them over before enabling DDING:

```bash
dconf dump /org/gnome/shell/extensions/gtk4-ding/ | dconf load /org/gnome/shell/extensions/dding/
mkdir -p ~/.local/share/io.github.lorddaviddev.dding
cp -a ~/.local/share/com.desktop.ding/layouts.json ~/.local/share/io.github.lorddaviddev.dding/
```

## Issues

Report problems with DDING on [GitHub](https://github.com/LordDavidDev/dding/issues), not to the upstream projects.

## License and credits

DDING is free software under the GNU General Public License version 3, see [COPYING](COPYING). The copyright notices of the original authors are kept in the source files.

- Gtk4 Desktop Icons NG: Sundeep Mediratta
- Desktop Icons NG: Sergio Costas
- Desktop Icons: Carlos Soriano
- [WebCoLa](https://github.com/tgdwyer/WebCola): Tim Dwyer and contributors, MIT License

---

# Upstream documentation

The rest of this page is the README of Gtk4 Desktop Icons NG by Sundeep Mediratta. Installation paths, names and links were updated for DDING where they are instructions; where it says "I", that is the upstream author. "Adw-DING" in this text refers to the upstream project DDING is based on.

## What is it?

Gtk4 Desktop Icons NG (Adw-DING) is an extension and a program together for the GNOME Shell that renders icons on the desktop. It uses the Gtk4 toolkit and libadwaita, and now also includes a desktop widget layer and a Layout Manager to remember and adapt desktop arrangements across different monitor configurations.

Other than using Gtk4 and libadwaita, it has in addition several new features, fixes and enhancements. The application has been rewritten, cleaned up and restructured completely, with several new classes added for cleaner maintenance. It is now developed independently from the original DING project.

## Overview of capabilities

Adw-DING provides the familiar desktop file and folder functions, with additional integration with GNOME Shell and GNOME Files. Icons can be placed freely or snapped to a grid, and files can be copied, moved, linked, opened and dragged between the desktop, GNOME Files and supported docks.

- Drop or paste browser links, text, and images onto the desktop, with link titles and supplied custom icons. Use Paste as Link to create symbolic links to copied local files.
- Improved file drag actions, placement, and GNOME Shell drag completion, with Nautilus-style item count badges.
- Multiple-monitor desktop icons, customizable icon sizes and grid or free positioning, with a new Layout Manager to remember arrangements.
- HTML desktop widgets that can be placed on the desktop or pinned into floating windows.

New features and fixes are listed in [FEATURES.md](FEATURES.md), and the full release history is in [HISTORY.md](HISTORY.md).

## Layout Manager

I've been thinking about what happens to desktop icons when monitors are disconnected, resolutions change, or the usable area changes. A desktop is more than a collection of coordinates: I remember where groups of files are, which icons sit near an edge, and the space I've left between them. I want Adw-DING to preserve that familiar arrangement rather than make me reorganize it every time my desktop changes.

My starting principle is simple: **the positions the user chose matter more than positions calculated to accommodate a temporary change**. When a familiar monitor configuration returns, the Layout Manager can restore its remembered arrangement. When the configuration is new, it tries to adapt the positions without losing the recognizable layout or unnecessarily moving icons that are already in the right place. I don't want a separate interface for defining groups and anchors; the positions themselves should provide that information.

The Layout Manager keeps persistent profiles for different monitor configurations, with icon and widget positions stored together in an application-owned `layouts.json` file rather than relying only on individual GVfs position metadata. Monitor identity is kept separate from temporary changes in monitor ordering, primary monitor designation and margins. This also allows the application to distinguish between a familiar configuration returning and a new configuration that needs adaptation.

Affine coordinate mapping provides the initial placement when geometry changes. Where needed, WebCoLa refines the spatial relationships between icons, and Hungarian assignment finds suitable distinct grid cells while minimizing movement. The existing sequential placement still resolves any remaining conflicts. The stages are selected according to the type of change, rather than running every solver on every update; free positioning does not need grid assignment. Not every arrangement can be preserved exactly when the available space changes, but the aim is to disturb the familiar desktop as little as possible.

[WebCoLa](https://github.com/tgdwyer/WebCola) is a JavaScript library for constraint-based graph layout by Tim Dwyer and contributors. Version 3.4.0 is bundled with Adw-DING, so there is nothing extra to install. The upstream unminified library is used through its API, with its embedded source map removed, formatting for readability, and a wrapper for GJS ESM. The full attribution and license information are in the credits below.

See [Layout_Manager_Design.md](Layout_Manager_Design.md) for the design, profile structure, and details of the layout algorithms.

## Desktop Widgets

Added a desktop web-widget layer like KDE desklets for GNOME Desktop: HTML widgets run in WebKit WebViews (shared WebContext/UCM, jailed `ding-widget://` scheme) with per-monitor layers you can toggle above or below icons.

- The current widget set includes Today, Weather, World Clock, Metrics, Media Player, and Sticky Note widgets.
- Widgets support preferences via `widget.json` `prefs` paths (any subdirectory) and per-instance config (overwrites on save).
- Widgets can now be pinned out of the normal desktop widget container into floating widget windows and returned back again. Pinned widgets keep their monitor-relative placement when moved into the floating layer.
- Added an option in Settings/Tweaks to keep pinned widgets in windows below all applications, directly over the icon layer, instead of floating dock-like windows. A configurable shortcut moves pinned windows between the two layers.
- HTML widget hosts detect parent changes between the desktop container and floating windows and recover WebKit rendering by reloading the WebView when needed. Widget authors should therefore persist meaningful state outside transient page memory.
- The media widgets include on-widget MPRIS transport and volume controls, track multiple players, and display the last interacted player automatically.
- The Sticky Note widget has local config-backed note storage, rich-text editing, checklist support, links, color themes, and explicit pin/move controls for floating mode.
- The heavier widgets were tuned to reduce idle CPU use: weather animations are off by default, the Today calendar backend preserves event timezone semantics correctly for local display, and media widgets use a lighter DOM with signal-driven refreshes.
- The widget runtime is initialized lazily: if no widgets are enabled or instantiated, no WebKit processes are started, no additional resources are used, and there is no added widget attack surface beyond normal DING operation.

The new web-widget layer can optionally launch helper backends defined per widget via `widget.json`. `HtmlWidgetHostWithBackend` spawns those commands directly from the widget bundle and exchanges newline-delimited JSON so widgets can render data produced by applications written in any language. This gives widget authors the power to integrate local system information or custom services well beyond what WebKit alone can access, so treat backend-enabled widgets like local applications and install only from trusted sources.

Widgets can still be installed manually by copying folders into the widget directories described in the widget guide, or automatically by using the Add Widget dialog's `Download Latest` button.

Documentation: [Desktop_Widgets.md](Desktop_Widgets.md), [Widget_API.md](Widget_API.md), [Widget_CSP_Profiles.md](Widget_CSP_Profiles.md). An optional shared stylesheet is available in [Widget Helpers/ding-widget.css](Widget%20Helpers/ding-widget.css) and covered in [Widget_API.md](Widget_API.md#optional-helper-stylesheet-ding-widgetcss).

## Architecture and GNOME integration

The application is made up of two parts: a small GNOME Shell extension and a Gtk4/libadwaita program that manages and renders the desktop. The extension launches the application, handles GNOME Shell desktop-window integration, and passes changes in monitor geometry and margins to the application.

Desktop-state mutations now run through a single FIFO async queue, covering file updates, geometry changes, preferences, drag and drop, sorting, and other user-driven actions. File and geometry updates remain independently coalesced before entering the queue, preventing concurrent state races and stale icon positions while keeping the queue alive when a mutation fails.

Desktop icon GTK initialization is now lazy: the icon widget tree is only created once placement geometry exists. This reduces teardown churn and avoids building actors before they can be shown.

The main application now runs in its own systemd slice and scope. Widget backends run under their own scopes in that slice, independent of the GNOME Shell slice/scope, allowing independent CPU, memory and task accounting and future controls and limits.

The current GNOME Shell integration requires Wayland. The recent releases support GNOME Shell 49 and 50, with GNOME 51 also listed in the latest release history.

The internal architecture, integration with other extensions, and debugging are discussed in [DEBUGGING.md](DEBUGGING.md).

## Project history and independence

Desktop Icons NG (DING) by Sergio Costas itself is a fork/rewrite of the official 'Desktop Icons' extension, originally by Carlos Soriano.

This new Gtk4 extension was originally submitted upstream to the DING project as a merge request. It was not merged for quite some time with development continuing on both branches simultaneously. The branches started diverging significantly, and further, the new commits in the original DING branch were not easily adaptable to changes already made in this Gtk4 branch. That made it very difficult to rebase and merge all the new changes to the original branch. A mutual decision was therefore made to continue independent development of both branches.

Since then, Adw-DING has been substantially rewritten and restructured, with its own Layout Manager, desktop widgets and other features that go well beyond the original Gtk4 port. The two applications have now diverged to the point that integrating Adw-DING back into the original DING project is no longer practical. **Adw-DING is an independent project and is no longer developed as a fork intended for eventual upstream reintegration.**

There are therefore two independently developed extensions available: the original DING and Adw-DING, both now using Gtk4 (with Adw-DING also using libadwaita). Both can be installed together, but only one can be activated at a time in Extension Manager. They use different install directories and GSettings schemas, so preferences set in one will not carry through to the other. This is to avoid trampling on the other installation and to isolate errors between them.

The original authors and contributors remain acknowledged, and problems with Adw-DING should be reported to this project, not to the original DING project.

## Security

- **Backend-enabled widgets run native code.** If a widget declares a `backend` in `widget.json`, the host will spawn that command with the user’s privileges and pipe JSON over stdin/stdout. That process can read local files, access hardware, and reach the network outside the WebKit sandbox or CSP rules. Review widget bundles before installation and only deploy ones you trust as much as other desktop applications.
- **Per-widget isolation is at the UI layer, not the OS layer.** Widgets share the same user account and session; a malicious widget (or backend) can interfere with others.
- **Prefer least privilege.** Keep backend binaries small, audited, and limited to the capabilities they truly need. Forward only sanitized data between WebView and backend.
- **See** [Widget_API.md](Widget_API.md#htmlwidgethostwithbackend-json-protocol) **for protocol details and additional guidance.**

## Features, issues, and documentation

New features and fixes are listed in [FEATURES.md](FEATURES.md) in this folder. The version-by-version development history is in [HISTORY.md](HISTORY.md).

DDING issues are tracked on [GitHub](https://github.com/LordDavidDev/dding/issues). Please do a search through closed issues as well. All known important issues are listed in [ISSUES.md](ISSUES.md) in this folder.

For more information, see [DEBUGGING.md](DEBUGGING.md), [Desktop_Widgets.md](Desktop_Widgets.md), [Widget_API.md](Widget_API.md), [Widget_CSP_Profiles.md](Widget_CSP_Profiles.md), and [Layout_Manager_Design.md](Layout_Manager_Design.md).

## Requirements

Required:
* GNOME Shell 50 or 51 (on Wayland)
* Nautilus >= 3.38
* File-roller >= 3.38 or Gnome AutoAr (including gir1.2 files)
* Desktop folder already created (if missing, xdg-user-dirs/xdg-user-dirs-gtk can create it)
* Meson tooling is required for building

Optional:
* xdg-desktop-utils and xdg-mime (xdg-mimetypes) are required for desktop integration and MIME handling.
* xdg-email (from xdg-utils) is needed for emailing files.
* GJS (Nix OS specifically needs this installed separately)
* GIR files for cairo and poppler are optional. They are used for local thumbnailing if default GNOME thumbnailers are unavailable or not working with gnome-desktop-4 GIR files.
* WebKit is optional and used to display desktop widgets. The program works without it, but widgets will be unavailable and desktop functionality remains unaffected.
* GSConnect extension is optional; the program can connect to your phone through it for file transfers.
* Node.js is build-time tooling, optional for LibreTranslate automatic translations.

## Downloads and installation

The extensions.gnome.org listing, AUR and Manjaro packages and the upstream release downloads install Gtk4 Desktop Icons NG, not DDING. Install DDING from source as described in [Install](#install) at the top of this page, or with the manual and Meson instructions below.

## Manual installation

Build a ZIP file with `./scripts/export-zip.sh` (see below) and unzip it in `.local/share/gnome-shell/extensions/dding@lorddaviddev.github.io`.

Because this ZIP is built for upload to extensions.gnome.org, it does not include the compiled GSettings schema file `schemas/gschemas.compiled` generated from `schemas/org.gnome.shell.extensions.dding.gschema.xml`. After unzipping for a manual install, run:

```bash
cd ~/.local/share/gnome-shell/extensions/dding@lorddaviddev.github.io
glib-compile-schemas schemas/
```

SOURCE LOCAL INSTALL

The easiest way of installing DDING is to run the `scripts/local_install.sh` script from the source directory (after changing directory to the source directory). The script assumes that it is being called from the base of the source directory. It performs the build steps specified in the next sections. It installs in the local home directory of the user.

If there are special steps to build and install the extension and app on your distribution, please submit an MR to this Readme.md to help other users on the same distribution. Some NIX Os users were very helpful in doing that. Also, local_install.sh in the scripts directory does read /etc/lsb-release, and any variables set there are imported into the script. Any variations necessary to install the extension and app on a particular distribution can then be easily coded, based on those variables, at the end of the script (See the Ubuntu example there already). I will be happy to include all changes necessary for your distribution in that script. Please submit an MR for that.

SOURCE SYSTEM INSTALL

`scripts/system_install.sh` is included for system wide installation. It performs the meson setup and ninja build/install steps detailed in a following section. This will also install an AppArmor profile for DDING in the system /usr location and restarts apparmor. Superuser privileges will be required. This does allow userns for DDING, see ISSUES.md

<b><u>Ubuntu</b></u>

UBUNTU SYSTEM INSTALL

By default, Ubuntu does not allow userns privileges. Only apparmor rules in Ubuntu, can grant userns to specefied programs. These default rules are not defined for bwrap binary, Bubblewrap. This does not allow gnome-desktop library thumbnailFacotry to make thumbnails, and errors are logged. DDING bypasses this by creating thumbnails for common image formats and pdf files - dependencies include gdkpixbuf, cairo and poppler. However, other xdg-thumbnailers installed on the system, for example appimage, ffmpgeg, audio, files etc will not work to render thumbnails through the gnome-desktop library.

DDING will however, not write failure thumbnails, allowing other apps with appropriate AppArmor permissions like Gnome Files to render thumbnails if the desktop is opened in Gnome Files. These thumbnails will be displayed by DDING, if available.

A properly functioning version of apparmor-profiles that contains a new bwrap profile is still in the noble-proposed pocket. This should allow thumbnailing even for local installs. You can enable it by following the steps of this [wiki](https://wiki.ubuntu.com/Testing/EnableProposed).

See ISSUES.md for more information with app-armor.

System wide install for all users recommended as detailed in Manual install above, as Ubuntu has apparmor and userns restrictions enabled by default. The system install will install an AppArmor policy for DDING allowing userns. This allows full functionality. See manual build and install with meson below or manual install with `scripts/system_install.sh`. Apparmor issue is detailed in ISSUES.md.

UBUNTU LOCAL INSTALL

If you are not interested in displaying thumbnails, local install works. If you disable apparmor, local install works with full functionality. A properly functioning version of apparmor-profiles that contains a new bwrap profile is still in the noble-proposed pocket. you can enable it by following the steps of this [wiki](https://wiki.ubuntu.com/Testing/EnableProposed).

In Ubuntu Jammy and later, the Ubuntu session is locked and only the default Ubuntu extensions run. Ubuntu runs it's own Desktop Icon Extension which is based on the old Gtk3 branch. Therefore, locally installing the extension from extensions.gnome.org will not work directly. The local install script provided in the repository bypasses this and installs this as a manually installed local extension. The default Desktop Icons extension that ships with Ubuntu then needs to be deactivated, and this newly installed one activated. It shows up on top as a user installed extension in extension manager.

The other method to update to this newest version in Ubuntu is to install the "gnome-session" package using apt or other native tools. This enables the use of a standard, unlocked, non Ubuntu, gnome shell session. In that session install the following extensions from extensions.gnome.org:

* This Extension
* Dash to dock extension
* Appindicator and KstatusNotifierItem support extensions

That will recreate a desktop experience similar to the original Ubuntu desktop, but with the most recent versions of the extensions, and without the default Ubuntu Desktop Icons Extension. The session is also unlocked for other non Ubuntu extensions, so any other extensions can be easily installed using extension manager.

<b><u>Nix OS</b></u>

Manual Fix to enable extension (tested in NixOS 23.05, GNOME 44.2, gtk4-ding extension version 38). We need to add the following in the configs:

Install gjs-

```
environment.systemPackages = with pkgs; [
  gjs
  gdk-pixbuf 
  imagemagick # For converting jpg to png 
];
```
Expose schema of nautilus-


```
services.xserver.desktopManager.gnome.extraGSettingsOverridePackages = with pkgs; [
  gnome.nautilus
  #gnome.mutter # should not be needed
  #gtk4 # should not be needed
];
```

To create a thumbnailer for odt, unpack it using unzip. These files are just zip files with a special structure. The thumbnail should always be in the same directory and  have the same filename.

``` 
  (
  pkgs.writeTextFile {
    # For the Thumbnailer use unzip!
    # The name can be anything, it's just the name of the derivation in the nix store
      name = "odt-thumbnailer";
    # This is the important part, the path under which this will be installed
      destination = "/share/thumbnailers/odt.thumbnailer";
    # The contents of your thumbnailer, don't forget to specify the full path to executables
      text = ''
          [Thumbnailer Entry]
          Exec=sh -c "${pkgs.unzip}/bin/unzip -p %i Thumbnails/thumbnail.png > %o"
          MimeType=application/vnd.oasis.opendocument.text;
      '';
    }
  )

``` 
The same goes for docx files, only they only provide a jpg so you must convert to png8. In this solution, imagemagick does the trick.

``` 
  (
  pkgs.writeTextFile {
    # For the Thumbnailer use unzip!
    # The name can be anything, it's just the name of the derivation in the nix store
      name = "docx-thumb";
    # This is the important part, the path under which this will be installed
      destination = "/share/thumbnailers/doc.thumbnailer";
    # The contents of your thumbnailer, don't forget to specify the full path to executables
      text = ''
          [Thumbnailer Entry]
          Exec=sh -c "${pkgs.unzip}/bin/unzip -p %i word/media/image1.jpeg | magick - -thumbnail x%s png8:- > %o "
          MimeType=application/vnd.openxmlformats-officedocument.wordprocessingml.document;
      '';
    }
  )
  ```
  
You may need to clear your thumbnail cache before proceeding! 

$ rm -rf ~/.cache/thumbnails/
  
Logout and log back in. Enable the extension manually. For some reason, home-manager configs cannot enable the extension using dconf.settings.

## Build with Meson

The project uses a build system called [Meson](https://mesonbuild.com/). You can install in most Linux distributions as "meson". You also need "ninja" and xgettext.

It's possible to read more information in the Meson docs to tweak the configuration if needed.

For a regular use and local development these are the steps to build the project and install it:

```bash
meson setup --prefix=$HOME/.local/ ./ .build
ninja -C .build install
```

It is strongly recommended to delete the destination folder ($HOME/.local/share/gnome-shell/extensions/dding@lorddaviddev.github.io) before doing this, to ensure that no old data is kept. It is also recommended to delete the local .build folder after the build is finished to clean up.

For system install:

```bash
meson setup ./ .build
ninja -C .build install
```

meson will prompt for superuser privileges for system install.

## Installing with Puppet

If you want to install it in several machines using puppet, you must first create an installation folder in your local machine using:

```bash
mkdir install_folder
meson setup --prefix=`pwd`/install_folder --localedir=share/locale .build
ninja -C .build install
rm -f install_folder/share/glib-2.0/schemas/gschemas.compiled
rm -rf .build
```

The content of the `install_folder` needs to be copied to the destination computers at /usr install folder. After doing that, run `sudo glib-compile-schemas /usr/share/glib-2.0/schemas` in each of the installed computers to update the schemas for that system.

## Export extension ZIP file for extensions.gnome.org or manual install of the extension folder

To create a ZIP file with the extension, just run:

```bash
./scripts/export-zip.sh
```

This will create the zip file `dist/dding@lorddaviddev.github.io.zip` of the extension, following the publishing rules at extensions.gnome.org. Unzip it in `~/.local/share/gnome-shell/extensions/dding@lorddaviddev.github.io` to install manually.

Because this ZIP is built for upload to extensions.gnome.org, it does not include the compiled GSettings schema file `schemas/gschemas.compiled` generated from `schemas/org.gnome.shell.extensions.dding.gschema.xml`. After unzipping for a manual install, compile the schemas manually with:

```bash
cd ~/.local/share/gnome-shell/extensions/dding@lorddaviddev.github.io
glib-compile-schemas schemas/
```

If you install the extension system-wide instead, run:

```bash
sudo glib-compile-schemas /usr/share/gnome-shell/extensions/dding@lorddaviddev.github.io/schemas/
```

## Widget installation

Widgets are downloaded separately from the [`widgets`](widgets) folder of this repository and are discovered automatically when the app starts.

For a user-only install, download the widget folder you want and place it in:

`$XDG_DATA_HOME/io.github.lorddaviddev.dding/widgets/`

Typical path:

`~/.local/share/io.github.lorddaviddev.dding/widgets/`

## Contributing

Fixes are welcome. Please open a pull request or an issue on [GitHub](https://github.com/LordDavidDev/dding).

There are ESLint rules in the repository; if able, please run ESLint on all contributions so that they follow GJS/GNOME guidelines. The configuration is in `.eslintrc.json`, extending `lint/eslintrc-gjs.yml` and `lint/eslintrc-shell.yml`.

**Translations**

It is 2025, Machine Translation(MT) and LLM's are pretty good at translating. I have decided to leverage MT to translate all strings in the program into as many languages as supported by free tools to make the app useful to users in multiple languages.  The project uses gettext/ngetext, there are PO/POT files in the repository.

The project uses [LibreTranslate](https://libretranslate.org) to translate into all supported languages. Libretranslate is installed as a git sub-repository. The script `scripts/po-autofill.mjs` does the main job. The script `scripts/generate-autofill-po-files.sh` starts a Docker container running LibreTranslate and then invokes `scripts/po-autofill.mjs` (via Meson's `po-autofill` target), stopping the container at the end of the run. The script will not touch manually translated, confirmed strings, it only operates on fuzzy or manual-translation flagged strings.

The upside is most strings should be translated, needing less time and effort from users to complete than manual translation process. Most translation strings should appear, there should be a very few marked fuzzy.

The downside is that a lot of strings may have machine translation errors...

DDING uses the translations of Gtk4 Desktop Icons NG, which are maintained upstream. You can help translate Gtk4 Desktop Icons NG on [Hosted Weblate](https://hosted.weblate.org/projects/gtk4-desktop-icons-ng/gtk4-ding-pot/). Translations are only accepted from that web site, it is crowd sourced. Also direct translations accepted to PO/POT files have broken the app and extension in the past and sometimes do not merge cleanly, the Weblate web sites creates clean PO/POT files that don't break DDING and merge without problems. If manually translating, remove both the manual translation "MT: Libretranslate" comment, as well as the machine-translated flag, otherwise the script will autogenerate the flag if the comment is present. This is because msmerge removes the manual-translation flag and marks strings fuzzy as it does not recognize the flag, in which case translations may not show up.
<p style="text-align: center;">
<a href="https://hosted.weblate.org/engage/gtk4-desktop-icons-ng/">
<img src="https://hosted.weblate.org/widgets/gtk4-desktop-icons-ng/-/gtk4-ding-pot/horizontal-auto.svg" alt="Translation status" />
</a></p>
<p style="text-align: center;">
<a href="https://hosted.weblate.org/engage/gtk4-desktop-icons-ng/">
<img src="https://hosted.weblate.org/widgets/gtk4-desktop-icons-ng/-/gtk4-ding-pot/287x66-white.png" alt="Translation status" />
</a>
</p>

## Upstream authors

Please report problems with DDING on [GitHub](https://github.com/LordDavidDev/dding/issues), not to the authors below.

Gtk4 Desktop Icons NG (the project DDING is forked from)-

Sundeep Mediratta  
<https://gitlab.com/smedius/desktop-icons-ng>  
smedius@gmail.com

Sergio Costas is the author for the Original Desktop Icons NG. His project and contact information is here, however any errors in Adw-DING are all mine; please do not report problems with this project to him.

Sergio Costas  
<https://gitlab.com/rastersoft/desktop-icons-ng>  
rastersoft@gmail.com

The original GNOME Desktop Icons extension was developed by Carlos Soriano, whose work also forms part of the history of this project.

**WebCoLa** — The Layout Manager uses [WebCoLa](https://github.com/tgdwyer/WebCola) 3.4.0, a JavaScript constraint-based graph layout library by Tim Dwyer and contributors. The upstream unminified bundle is included with its embedded source map removed and formatting for readability, wrapped for GJS ESM, and used through its published API. The library logic is unchanged.

WebCoLa is licensed under the MIT License (Copyright © 2013 Tim Dwyer), which is compatible with Adw-DING's GPL license. The bundled file includes the original copyright and MIT license notice. The upstream package is available at [npm](https://registry.npmjs.org/webcola/-/webcola-3.4.0.tgz).
