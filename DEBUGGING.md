

## Internal architecture

The code is divided into two parts: a Gtk4/libadwaita program that manages and draws the desktop, with `app/ding.js` and its supporting classes, and a small GNOME Shell extension. The extension starts the application, identifies its desktop windows, integrates them with Mutter, and passes monitor geometry and margins to the application. Adw-DING now requires a Wayland session.

The GNOME Shell extension has these roles:

* Launch the desktop program at startup, restart it if necessary, and stop it when the extension is disabled.
* Identify the windows belonging to the application and arrange for Mutter to manage them as desktop windows, rather than ordinary application windows.
* Detect changes to the monitor configuration, desktop geometry and margins, and notify the application.
* Provide the GNOME Shell integration needed for drag and drop with supported shell actors, including docks.

This separation matters on Wayland. The application cannot simply declare or manipulate every property of its windows itself; the privileged extension has access to the corresponding GNOME Shell and Mutter APIs. The extension must identify its own application windows rather than acting on arbitrary windows, preserving Wayland's security model.

The desktop program and the extension communicate through D-Bus interfaces and actions. The application maintains the file and icon state and draws the desktop, while the extension supplies the shell-specific information it cannot obtain on its own.

Desktop-state mutations now pass through one FIFO asynchronous queue. File and geometry updates are coalesced separately before entering the queue, so each update sees a stable state and an error in one operation does not stop subsequent work. GTK icon actors are initialized lazily once usable placement geometry exists.

### Layout Manager

The Layout Manager is intended to preserve a recognizable desktop when monitors disconnect or return, resolutions change, or usable areas and margins are adjusted. It is not just a matter of scaling every coordinate: a desktop also has groups of files, edge positions and spaces that the user expects to find again.

Profiles are stored in the application-owned `layouts.json` file. They contain the monitor configuration and monitor-local icon and widget placements. Monitor correspondence uses the available hardware identity information, rather than treating GNOME's current monitor indices as permanent identifiers. A familiar configuration can restore its saved positions; an unfamiliar configuration can use the selected adaptation stages.

The pipeline can restore positions, apply affine coordinate mapping, refine spatial relationships with the bundled WebCoLa library, and assign icons to distinct grid cells using Hungarian assignment. The existing sequential placement is still the final step for bounds, conflicts and snapping. These stages are selected for the particular transition; they are not all unconditional. Free placement and grid snapping have different needs.

For the rationale, profile format, stage selection and current limitations, see [Layout_Manager_Design.md](Layout_Manager_Design.md).

### Desktop widgets and processes

The desktop widget layer uses WebKit WebViews for HTML widgets. Each widget has its own view, while the widget host shares a WebKit context and network session. Bundled resources are served through the confined `ding-widget://` scheme. Widgets can have a native backend described in `widget.json`, communicating with the host using JSON messages; such backends run with the user's privileges and must be treated as trusted programs.

The main application runs in its own systemd slice and scope, with widget backends in separate scopes. This keeps the desktop application and widget processes independent of the GNOME Shell scope and makes CPU, memory and process accounting easier. WebKit processes may account for a substantial part of widget memory use; distinguish them from the main GJS application when investigating resources.

For widget installation, the bridge and security model, see [Desktop_Widgets.md](Desktop_Widgets.md), [Widget_API.md](Widget_API.md), and [Widget_CSP_Profiles.md](Widget_CSP_Profiles.md).

### Application classes

The main application classes divide responsibilities as follows:

* `DesktopManager` initializes the application components and coordinates
  desktop updates, icon placement and selection.
* `WindowManager` manages desktop windows and monitor geometry.
* `DesktopMonitor` watches desktop files, metadata and mounted volumes,
  maintaining the current icon list.
* `DisplayGrid` handles grid geometry and placement; `DrawGrid` adds drawing;
  `ControlGrid` adds drag-and-drop controllers; `WidgetGrid` adds widget
  placement; `DesktopGrid` adds animated desktop transitions.
* `DragManager` coordinates dragging, while `DesktopDropOperations` handles
  drop actions and `DropSession` tracks an individual drop.
* `ClipboardManager` handles clipboard transfers, and `ShortcutManager`
  manages keyboard shortcuts.
* `DesktopBackgroundMenu` builds the desktop context menu, and
  `DesktopActions` implements desktop actions.
* `FileItemMenu` builds file context menus, and `FileItemActions` implements
  their actions. `TemplatesScriptsManager` supplies template and script menus.
* `DesktopIconItem` provides the shared icon UI; `FileItemIcon` adds file
  metadata and behavior. `IconCreator` selects the appropriate icon class.
* `SymLinkIcon`, `SpecialFolderIcon`, `AppImageFileIcon`, `DesktopFileIcon`
  and `VolumeIcon` handle symlinks, home/trash folders, AppImages, desktop
  launchers and mounted volumes, respectively.
* `Preferences` manages settings and reacts to preference changes.
* `WidgetRegistry` discovers widget definitions; `WidgetManager` manages
  widget instances, saved state and placement.
* `HtmlWidgetHost` displays HTML widgets; `HtmlWidgetHostWithBackend` adds
  native backend communication. `WebWidgetContext` manages shared WebKit
  resources and widget content loading.
* `PinnedWindowManager` manages pinned widget windows, represented by
  `WidgetWindow`.


## Integrating with other extensions

<b>Margins</b>

Other extensions can set margins with Gnome shell calls. gtk4-DING will track and set margins accordingly from the shell.

The issue however comes with 'intellihide' mode. No margin is set, the dock, and dock like margin extensions can slide over the icons on the desktop. Although this is OK with other windows, as at this point you are interacting with the 'intellihide' object, not with the underlying window. With gtk4-DING however, when you interact with any icon under the intellihide object, the object slides over the icons preventing interaction with the icons.

There is no central tracking for margins of intellihide objects in the Gnome Shell. A co-operative approach between extensions has so far been established to inform gtk4-ding to not put icons in an 'invisible' margin area. The file desktopIconsIntegration.js is extension independent and can be incorporated by any extension. Initializing the class in the file allows any extension to set 'invisible' margin areas that will be respected by gtk4-ding in addition to margins set by the gnome shell and prevent gtk4-ding from putting icons in that margin/area. This works currently with dash-to-dock, dash-to-panel and probably other extensions that incorporate this class.

<b>Transparency & 'Intellihide'</b>

Other extensions set transparency, and possibly intellihide behavior based on the window they are covering. gtk4-ding window extends across the entire monitor, edge to edge (yes, under the dock, dock-to-panel, and the top-bar as well). So any object on the margin above the desktop will always cover the gtk4-ding window.

To identify and exclude the gtk4-ding window from other overlapping windows for your object, and to set transparency and intellihide correctly, the following properties can be used on the Meta.Window
returned to see if it is the gtk4-desktop window-
* property Meta.WindowType.DESKTOP is true - with all the latest iterations of gtk4-ding with any language call. Same with get_window_type() on all latest versions of the extension and app.
* Older releases used JavaScript overrides to emulate desktop window types. Current releases use Mutter desktop-window integration.
* In javascript shell code, the window has a javascript over-ride object, 'customJS_ding', ie window.customJS_ding will always return true.
* Will also have property skip_taskbar TRUE. Same for get_skip_taskbar() in any language.
* get_application_id() will return the app-id 'com.desktop.ding'.

Of all these methods, the first is the most important and should work with all newer versions of gtk4-ding, however is more generic as other windows can also be of type 'DESKTOP', and the last is the most specific.

## Launching the Desktop Icons application stand-alone

It is possible to launch the desktop icons application in stand-alone mode to do debugging and testing, but, of course, it will behave as a classic Gtk program: there will be a window with its title bar, and the background won't be transparent (it could be, but since the idea is to do debug, it is better this way). To do so, just launch 'app/ding.js' from the base repository directory. If it can't find the schemas file, just enter the 'schemas' folder and type 'glib-compile-schemas .', and retry.

It accepts the following command line parameters:

* -P: specifies the working path. If not set, it will default to './', which means that all the other
files must be in the current path.
* -D: specifies a monitor. It is followed by another parameter in the form: X:Y:W:H:Z being each letter
      a number with, respectively:
  * X: the X coordinate of this monitor
  * Y: the Y coordinate of this monitor
  * W: the width in pixels of this monitor
  * H: the height in pixels of this monitor
  * Z: the zoom value for this monitor
  you can set several -D parameters in the same command line, one for each monitor. A single window
  will be created for each monitor. If no -D parameter is specified, it will create a single monitor
  with a size of 1280x720 pixels.
  * -M: specifies which monitor is the primary index, Any new file icons are added there first.
  * -V: pass the gnome shell version to the program, used internally in the program for older versions of gnome to tailor behavior.
  * -v: Pass the program version shown in preferences, independent of the version on extensions.gnome.org.
  * -U: Pass the uuid to use as the gtk app-id.

See `app/ding.js` for the available command line parameters.

The current regression tests also use Node.js; see the repository test scripts and CI configuration for the supported test commands.

## Using the diagnostics branch

For more detailed startup, desktop, widget, clipboard and drag-and-drop diagnostics, use the separate `debug/startup-branch` branch. This branch is rebased onto `main` frequently, so it contains the current application with additional tracing that is not included in `main`. Save or commit any local changes before switching branches.

```sh
git fetch origin
git switch debug/startup-branch
```

If the branch is not checked out locally, use `git switch --track origin/debug/startup-branch` instead. Check `metadata.json` for the version under test; the debug branch is not tied to a particular release. Install and run the extension using the normal project installation procedure, then reboot and log in if you need to capture startup behavior.

**Read the detailed “Startup debug branch” documentation on that branch before collecting logs.** It explains the `trace.json` selectors, runtime changes without restarting, journal capture commands and how to interpret the `DING-STARTUP` records. By default, tracing is fully enabled when `~/.config/com.desktop.ding/trace.json` is absent; a valid file selects specific operations, while `{"operations": []}` disables diagnostic tracing. Logs are written to the systemd journal, not to `trace.json`. The separate `dingtest` application uses `~/.config/com.desktop.dingtest/trace.json`.

When finished, switch back to `main` with `git switch main`. The diagnostics branch is maintained separately; its tracing code and documentation are not part of the normal `main` build.
