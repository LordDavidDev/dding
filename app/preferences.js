/* DING: Desktop Icons New Generation for GNOME Shell
 *
 * Gtk4 Port Copyright (C) 2022, 2025 Sundeep Mediratta (smedius@gmail.com)
 * Copyright (C) 2019 Sergio Costas (rastersoft@gmail.com)
 * Based on code original (C) Carlos Soriano
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, version 3 of the License.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with this program.  If not, see <http://www.gnu.org/licenses/>.
 */
import {Adw, GLib, Gtk, Gio, Gdk, DesktopAppInfo} from '../dependencies/gi.js';
import {DesktopWidgetCapability} from '../dependencies/gi.js';
import {_} from '../dependencies/gettext.js';

export {Preferences};

const GioSSS = Gio.SettingsSchemaSource;

const Preferences = class {
    constructor(Data, AdwPreferencesWindow) {
        this._extensionPath = Data.extensionPath;
        this._programVersion = Data.programversion;
        this._mainApp = Data.mainApp;
        this._Enums = Data.Enums;
        let schemaSource = GioSSS.get_default();
        this._desktopManager = null;
        this._widgetState = null;
        this._widgetStateSaving = false;
        this._pendingWidgetStateSave = null;
        this._terminalGioDesktopAppInfoList = [];
        this._xdgTerminalMonitors = [];
        this._cssColorProviderSelection = null;
        this.desktopWidgetCapability = DesktopWidgetCapability;

        // Adw Style Manager
        this._adwStyleManager =
            Adw.StyleManager.get_default();

        try {
            if (this._adwStyleManager.get_system_supports_accent_colors()) {
                console.log('System supports accent colors');
                this.accentColorsAvailable = true;
            }
        } catch (e) {
            console.log('System does not support accent colors');
            this.accentColorsAvailable = false;
        }

        // Gtk
        const schemaGtk = schemaSource.lookup(this._Enums.SCHEMA_GTK, true);
        this.gtkSettings = new Gio.Settings({settings_schema: schemaGtk});

        // Gnome Files
        const schemaObj =
            schemaSource.lookup(this._Enums.SCHEMA_NAUTILUS, true);

        if (!schemaObj) {
            this.nautilusSettings = null;
            this.CLICK_POLICY_SINGLE = false;
            this.openFolderOnDndHover = false;
        } else {
            this.nautilusSettings =
                new Gio.Settings({settings_schema: schemaObj});
        }

        this._gnomeFilesAppInfo =
            DesktopAppInfo.new('org.gnome.Nautilus.desktop');


        this._fileManagerMonitor = Gio.AppInfoMonitor.get();

        this._fileManagerMonitor.connect('changed', () => {
            this._updateFileManager();
        });

        this._updateFileManager();

        // Compression
        const compressionSchema =
            schemaSource.lookup(this._Enums.SCHEMA_NAUTILUS_COMPRESSION, true);

        if (!compressionSchema) {
            this.nautilusCompression = null;
        } else {
            this.nautilusCompression =
                new Gio.Settings({settings_schema: compressionSchema});
        }

        // Depreciated Gnome Default Terminal Settings
        const schemaTerminalSettings =
            schemaSource.lookup(this._Enums.TERMINAL_SCHEMA, true);

        if (schemaTerminalSettings) {
            this.schemaTerminalSettings =
                new Gio.Settings({settings_schema: schemaTerminalSettings});
        } else {
            this.schemaTerminalSettings = null;
        }

        // Our Settings
        this.desktopSettings = this._get_schema(this._Enums.SCHEMA);

        this._cacheInitialSettings();

        // Gnome Theme settings for fallback for older
        // Adw and Gnome versions accent colors
        const schemaGnomeSettings =
            schemaSource.lookup(this._Enums.SCHEMA_GNOME_SETTINGS, true);

        if (schemaGnomeSettings) {
            this.schemaGnomeThemeSettings =
                new Gio.Settings({settings_schema: schemaGnomeSettings});
            this._gnomeAccentColor =
                schemaGnomeSettings.has_key?.('accent-color')
                    ? this.schemaGnomeThemeSettings.get_string('accent-color')
                    : null;
        } else {
            this._gnomeAccentColor = null;
        }

        this._adwPreferencesWindow =
            new AdwPreferencesWindow.AdwPreferencesWindow(
                this.desktopSettings,
                this.nautilusSettings,
                this.gtkSettings,
                this._programVersion,
                this._mainApp
            );
    }

    _get_schema(schema) {
        // check if this extension was built with "make zip-file", and thus
        // has the schema files in a subfolder
        // otherwise assume that extension has been installed in the
        // same prefix as gnome-shell (and therefore schemas are available
        // in the standard folders)
        let schemaSource;

        const schemaFile =
            Gio.File.new_build_filenamev(
                [this._extensionPath, 'schemas', 'gschemas.compiled']
            );

        if (schemaFile.query_exists(null)) {
            schemaSource =
                GioSSS.new_from_directory(
                    GLib.build_filenamev([this._extensionPath, 'schemas']),
                    GioSSS.get_default(),
                    false
                );
        } else {
            schemaSource = GioSSS.get_default();
        }


        let schemaObj = schemaSource.lookup(schema, true);
        if (!schemaObj) {
            console.log('schemaObj does not exist!');
            console.log('Current extension path:', this._extensionPath);
            console.log('Current schemaFile:', schemaFile.get_path());
            console.log('Schema File exists:', schemaFile.query_exists(null));

            throw new Error(
                `Schema ${schema} could not be found for extension.` +
                ' Please check your installation.'
            );
        }

        return new Gio.Settings({settings_schema: schemaObj});
    }

    _cacheInitialSettings() {
        this._updateIconSize();

        this._StartCorner =
            this._Enums.START_CORNER[
                this.desktopSettings.get_string('start-corner')
            ];

        this._UnstackList = this.desktopSettings.get_strv('unstackedtypes');

        this.sortOrder =
            this.desktopSettings.get_enum(this._Enums.SortOrder.ORDER);

        this.addVolumesOpposite =
            this.desktopSettings.get_boolean('add-volumes-opposite');

        this.showHidden = this.gtkSettings.get_boolean('show-hidden');

        this._showDropPlace =
            this.desktopSettings.get_boolean('show-drop-place');

        this.showLinkEmblem =
            this.desktopSettings.get_boolean('show-link-emblem');

        this.darkText = this.desktopSettings.get_boolean('dark-text-in-labels');
        this.keepStacked = this.desktopSettings.get_boolean('keep-stacked');
        this.keepArranged = this.desktopSettings.get_boolean('keep-arranged');

        this.sortSpecialFolders =
            this.desktopSettings.get_boolean('sort-special-folders');

        this.showOnSecondaryMonitor =
            this.desktopSettings.get_boolean('show-second-monitor');

        this.freePositionIcons =
            this.desktopSettings.get_boolean('free-position-icons');

        this.desktopWidgetsEnabled =
            this.desktopSettings.get_boolean('show-desktop-widgets');

        this._keepPinnedWidgetsBelowApps =
            this.desktopSettings.get_boolean('keep-pinned-widgets-below-apps');
        this._showHome = this.desktopSettings.get_boolean('show-home');
        this._showTrash = this.desktopSettings.get_boolean('show-trash');
        this._showVolumes = this.desktopSettings.get_boolean('show-volumes');
        this._showNetworkVolumes =
            this.desktopSettings.get_boolean('show-network-volumes');
        this._terminalExec = this.schemaTerminalSettings?.get_string(
            this._Enums.DCONF_TERMINAL_EXEC_KEY
        ) ?? null;

        // GNOME Files settings may be missing; DesktopManager then reports it.
        this.CLICK_POLICY_SINGLE =
            this.nautilusSettings?.get_string('click-policy') === 'single';

        this.openFolderOnDndHover =
            this.nautilusSettings?.get_boolean('open-folder-on-dnd-hover') ??
            false;

        this.showImageThumbnails = this.nautilusSettings
            ? this.nautilusSettings
                .get_string('show-image-thumbnails') !== 'never'
            : true;

        this.darkmode = this._adwStyleManager.get_dark();

        // Gtk Theme and animation Changes
        this._gtkSettings =
            Gtk.Settings.get_for_display(Gdk.Display.get_default());
        this._refreshAnimations();
    }

    getAdwPreferencesWindow(parentWindow = null) {
        this.AdwPreferencesWindow =
            this._adwPreferencesWindow.getAdwPreferencesWindow(
                null,
                parentWindow
            );

        return this.AdwPreferencesWindow;
    }

    // Updaters
    _updateIconSize() {
        let iconSize = this.desktopSettings.get_string('icon-size');
        this.IconSize = this._Enums.ICON_SIZE[iconSize];
        this.DesiredWidth = this._Enums.ICON_WIDTH[iconSize];
        this.DesiredHeight = this._Enums.ICON_HEIGHT[iconSize];
    }

    _classifyIconSizeChange(previous, current) {
        const supportedSizes = Object.values(this._Enums.ICON_SIZE);
        if (!supportedSizes.includes(previous) || !supportedSizes.includes(current))
            throw new Error('Invalid icon size in settings change');
        if (previous === current)
            return null;
        return current > previous ? 'increased' : 'decreased';
    }

    _snapshotSettingsVariants(settings) {
        const variants = new Map();
        const keys = settings?.settings_schema?.list_keys?.();
        if (!keys || typeof settings.get_value !== 'function')
            return variants;

        for (const key of keys)
            variants.set(key, settings.get_value(key));

        return variants;
    }

    _hasSettingVariantChanged(settings, variants, key) {
        if (!variants || typeof settings?.get_value !== 'function')
            return true;

        const current = settings.get_value(key);
        const previous = variants.get(key);
        variants.set(key, current);

        if (!previous || typeof previous.equal !== 'function')
            return true;

        return !previous.equal(current);
    }

    _strvEqual(a, b) {
        if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length)
            return false;

        return a.every((value, index) => value === b[index]);
    }

    // Monitoring
    _updateFileManager() {
        this._fileManagerAppInfo =
            Gio.AppInfo.get_default_for_type('inode/directory', false);

        this._mainApp.lookup_action('openInNewWindow')
            ?.set_enabled(this.isGnomeFiles);
    }

    init(desktopManager) {
        this._desktopManager = desktopManager;
        this._desktopIconsUtil = desktopManager.DesktopIconsUtil;

        this._configureSelectionColor();
        this._configureHoverColor();
        this._setCSSColors();
        this._initLocalCSSprovider();
        this._monitorDesktopSettings();
        this._monitorTerminalSettings();
        this._loadInitialWidgetState();
    }

    _loadInitialWidgetState() {
        if (!this._desktopIconsUtil)
            return;

        this._loadWidgetState()
        .catch(e => {
            console.log(
                'Error loading widget state from widgets.json:',
                e.message ?? e
            );
            this._widgetState = null;
            this._applyWidgetStateToManager()
            .catch(err => console.error(err));
        });
    }


    _monitorDesktopSettings() {
        if (!this._desktopManager)
            return;

        this._desktopSettingVariants =
            this._snapshotSettingsVariants?.(this.desktopSettings) ?? null;

        // Desktop Settings
        // GSettings can emit "changed" for every key without any value change
        // (e.g. `dconf update` during system upgrades broadcasts a root path
        // change). Ignore no-op notifications so external reloads cannot sort,
        // snap or overwrite the saved desktop layout.
        this.desktopSettings.connect('changed', (obj, key) => {
            if (this._hasSettingVariantChanged?.(
                this.desktopSettings,
                this._desktopSettingVariants,
                key
            ) === false)
                return;

            if (key === 'keep-pinned-widgets-below-apps') {
                const keepBelow = this.desktopSettings.get_boolean(
                    'keep-pinned-widgets-below-apps'
                );
                if (keepBelow === this._keepPinnedWidgetsBelowApps)
                    return;

                this._keepPinnedWidgetsBelowApps = keepBelow;
                this._desktopManager.widgetManager?.refreshPinnedWindowStacking();
                return;
            }

            if (key === 'dark-text-in-labels')  {
                const darkText =
                    this.desktopSettings.get_boolean('dark-text-in-labels');
                if (darkText === this.darkText)
                    return;

                this.darkText = darkText;

                this._desktopManager.redrawDesktop()
                .catch(e => {
                    console.log(
                        'Exception while updating desktop after "Dark Text"' +
                        ` changed: ${e.message}\n${e.stack}`
                    );
                });

                return;
            }

            if (key === 'show-link-emblem') {
                const showLinkEmblem =
                    this.desktopSettings.get_boolean('show-link-emblem');
                if (showLinkEmblem === this.showLinkEmblem)
                    return;

                this.showLinkEmblem = showLinkEmblem;

                this._desktopManager.redrawDesktop()
                .catch(e => {
                    console.log(
                        'Exception while updating desktop after ' +
                        `"Show Emblems" changed: ${e.message}\n${e.stack}`
                    );
                });

                return;
            }

            if (key === 'sort-special-folders') {
                this.sortSpecialFolders =
                    this.desktopSettings.get_boolean('sort-special-folders');

                return;
            }

            if (key === 'add-volumes-opposite') {
                this.addVolumesOpposite =
                    this.desktopSettings.get_boolean('add-volumes-opposite');

                return;
            }

            if (key === 'show-second-monitor') {
                this.showOnSecondaryMonitor =
                    this.desktopSettings.get_boolean('show-second-monitor');

                // Prefer this monitor for new icons without a position and
                // as the starting monitor for explicit Arrange/Clean Up.
                // Toggling does not transfer existing icons or create a
                // profile. Known icons recover their remembered positions;
                // explicit drop destinations continue to take precedence.
                return;
            }

            if (key === 'icon-size') {
                const previousIconSize = this.IconSize;
                const iconSize = this._Enums.ICON_SIZE[
                    this.desktopSettings.get_string('icon-size')
                ];
                const direction = this._classifyIconSizeChange(previousIconSize, iconSize);
                if (!direction)
                    return;
                this._updateIconSize();
                this._desktopManager.onIconSizeChanged(direction)
                .catch(e => {
                    console.log('Exception while updating desktop after ' +
                        `icon size changed: ${e.message}\n${e.stack}`);
                });

                return;
            }

            if (key === this._Enums.SortOrder.ORDER) {
                const nextSortOrder =
                    this.desktopSettings.get_enum(this._Enums.SortOrder.ORDER);
                if (nextSortOrder === this.sortOrder)
                    return;

                this.sortOrder = nextSortOrder;

                const nextOrderName =
                    this.desktopSettings.get_string(this._Enums.SortOrder.ORDER);
                const value = GLib.Variant.new_string(nextOrderName);
                const mainApp = this._desktopManager.mainApp;

                if (this.keepArranged || this.keepStacked) {
                    mainApp?.activate_action('arrangeaction', value);
                } else {
                    // In manual layout mode, sync the menu radio state without
                    // sorting and overwriting the user's arranged positions.
                    // Explicit menu/shortcut commands activate arrangeaction
                    // directly.
                    const arrangeAction = mainApp?.lookup_action?.('arrangeaction');
                    if (arrangeAction &&
                        arrangeAction.get_state?.()?.deep_unpack?.() !== nextOrderName)
                        arrangeAction.set_state(value);
                }

                return;
            }

            if (key === 'unstackedtypes') {
                const nextUnstackList =
                    this.desktopSettings.get_strv('unstackedtypes');
                if (this._strvEqual?.(this._UnstackList, nextUnstackList))
                    return;

                this._UnstackList = nextUnstackList;

                this._desktopManager.onUnstackedTypesChanged()
                .catch(e => {
                    console.log('Exception while updating desktop after ' +
                        `unstacked types changed: ${e.message}\n${e.stack}`);
                });

                return;
            }

            if (key === 'keep-stacked') {
                const keepStacked =
                    this.desktopSettings.get_boolean('keep-stacked');
                if (keepStacked === this.keepStacked)
                    return;

                this.keepStacked = keepStacked;

                this._desktopManager.onkeepStackedChanged()
                .catch(e => {
                    console.log('Exception while updating desktop after ' +
                        `keep stacked changed: ${e.message}\n${e.stack}`);
                });

                return;
            }

            if (key === 'keep-arranged') {
                const keepArranged =
                    this.desktopSettings.get_boolean('keep-arranged');
                if (keepArranged === this.keepArranged)
                    return;

                this.keepArranged = keepArranged;

                this._desktopManager.onKeepArrangedChanged()
                .catch(e => {
                    console.log('Exception while updating desktop after ' +
                        `keep arranged changed: ${e.message}\n${e.stack}`);
                });

                return;
            }

            if (key === 'show-drop-place') {
                this._showDropPlace =
                    this.desktopSettings.get_boolean('show-drop-place');

                return;
            }

            if (key === 'start-corner') {
                this._StartCorner =
                    this._Enums.START_CORNER[
                        this.desktopSettings.get_string('start-corner')
                    ];

                return;
            }

            if (key === 'free-position-icons') {
                const freePositionIcons =
                    this.desktopSettings.get_boolean('free-position-icons');
                if (freePositionIcons === this.freePositionIcons)
                    return;

                this.freePositionIcons = freePositionIcons;
                this._desktopManager.onFreePositionChanged().catch(error => {
                    console.error(error, 'Failed to change icon placement mode');
                });

                return;
            }

            // Shortcut keys are applied by the ShortcutManager and by the
            // extension, they do not change the desktop contents.
            if (key === 'shortcutoverrides' || key === 'togglevisibility')
                return;

            if (key === 'show-desktop-widgets') {
                const desktopWidgetsEnabled =
                    this.desktopSettings.get_boolean('show-desktop-widgets');
                if (desktopWidgetsEnabled === this.desktopWidgetsEnabled)
                    return;

                this.desktopWidgetsEnabled = desktopWidgetsEnabled;
                this._desktopManager.onWidgetDisplayChanged()
                .catch(e => {
                    console.error(
                        e,
                        'Exception while updating desktop widgets visibility'
                    );
                });

                return;
            }

            if (key === 'show-home') {
                const showHome = this.desktopSettings.get_boolean('show-home');
                if (showHome === this._showHome)
                    return;

                this._showHome = showHome;
            } else if (key === 'show-trash') {
                const showTrash = this.desktopSettings.get_boolean('show-trash');
                if (showTrash === this._showTrash)
                    return;

                this._showTrash = showTrash;
            } else if (key === 'show-volumes') {
                const showVolumes =
                    this.desktopSettings.get_boolean('show-volumes');
                if (showVolumes === this._showVolumes)
                    return;

                this._showVolumes = showVolumes;
            } else if (key === 'show-network-volumes') {
                const showNetworkVolumes =
                    this.desktopSettings.get_boolean('show-network-volumes');
                if (showNetworkVolumes === this._showNetworkVolumes)
                    return;

                this._showNetworkVolumes = showNetworkVolumes;
            }

            // fallthrough
            this._desktopManager.reLoadDesktop()
            .catch(e => {
                console.log('Exception while updating Desktop after the' +
                    ` settings changed: ${e.message}\n${e.stack}`
                );
            });
        });

        // Gtk Settings
        this.gtkSettings.connect('changed', (obj, key) => {
            if (key === 'show-hidden') {
                const showHidden = this.gtkSettings.get_boolean('show-hidden');
                if (showHidden === this.showHidden)
                    return;

                this.showHidden = showHidden;

                this._desktopManager.onGtkSettingsChanged()
                .catch(e => {
                    console.log('Exception while updating desktop after' +
                        ` "Show Hidden" changed: ${e.message}\n${e.stack}`
                    );
                });
            }
        });

        // Gnome Files Settings
        this.nautilusSettings?.connect('changed', (obj, key) => {
            if (key === 'show-image-thumbnails') {
                const showImageThumbnails =
                    this.nautilusSettings
                    .get_string('show-image-thumbnails') !== 'never';
                if (showImageThumbnails === this.showImageThumbnails)
                    return;

                this.showImageThumbnails = showImageThumbnails;

                this._desktopManager.redrawDesktop()
                .catch(e => {
                    console.log('Exception while updating Desktop after the' +
                       ` GNOME Files settings changed: ${e.message}\n${e.stack}`
                    );
                });

                return;
            }

            if (key === 'click-policy') {
                this.CLICK_POLICY_SINGLE =
                    this.nautilusSettings
                    .get_string('click-policy') === 'single';
            }

            if (key === 'open-folder-on-dnd-hover') {
                this.openFolderOnDndHover =
                    this.nautilusSettings
                    .get_boolean('open-folder-on-dnd-hover');
            }
        });

        // Icon Theme Changes
        this._gtkIconTheme =
            Gtk.IconTheme.get_for_display(Gdk.Display.get_default());

        this._gtkIconTheme.connect('changed', () => {
            this._refreshDesktopAndColors();
        });

        this._gtkSettings.connect('notify', (actor, paramSpec) => {
            if (paramSpec.name === 'gtk-theme-name')
                this._refreshDesktopAndColors();
            if (paramSpec.name === 'gtk-enable-animations')
                this._refreshAnimations();
        });

        // Callback to handle accent color changes
        this._adwStyleManager.connect('notify::accent-color', () => {
            this._refreshBackgroundColor();
        });

        // Callback to handle theme (color scheme) changes
        this._adwStyleManager.connect('notify::dark', () => {
            this.darkmode = this._adwStyleManager.get_dark();
            this._refreshBackgroundColor();
        });

        // Terminal settings Changes
        this.schemaTerminalSettings?.connect('changed', (obj, key) => {
            if (key !== this._Enums.DCONF_TERMINAL_EXEC_KEY)
                return;

            const terminalExec = this.schemaTerminalSettings.get_string(
                this._Enums.DCONF_TERMINAL_EXEC_KEY
            );
            if (terminalExec === this._terminalExec)
                return;

            this._terminalExec = terminalExec;
            this._updateTerminalSettings()
            .catch(e => logError(e));
        });

        if (this.accentColorsAvailable)
            return;

        // Gnome Theme Settings monitoring for older gnome and Adw versions
        this.schemaGnomeThemeSettings?.connect('changed', (obj, key) => {
            if (key === 'accent-color') {
                const accentColor =
                    this.schemaGnomeThemeSettings.get_string('accent-color');
                if (accentColor === this._gnomeAccentColor)
                    return;

                this._gnomeAccentColor = accentColor;

                // Color changes do not seem to be applied immediately, wait..
                if (this.cssColorDefinitionChangeID)
                    GLib.source_remove(this.cssColorDefinitionChangeID);

                this.cssColorDefinitionChangeID =
                    GLib.timeout_add(GLib.PRIORITY_DEFAULT, 500, () => {
                        this._refreshDesktopAndColors();
                        this.cssColorDefinitionChangeID = 0;

                        return GLib.SOURCE_REMOVE;
                    });
            }
        });
    }

    _configureHoverColor() {
        // Adwaita defines accent foreground as white across palettes; use a
        // plain Gdk.RGBA without touching deprecated Gtk.StyleContext APIs.
        this.hoverColor = new Gdk.RGBA({
            red: 1.0,
            green: 1.0,
            blue: 1.0,
            alpha: 1.0,
        });
    }

    _configureSelectionColor() {
        try {
            if (this.accentColorsAvailable) {
                this.selectColor =
                    this._adwStyleManager.get_accent_color_rgba();
            } else if (typeof Adw.AccentColor?.to_rgba === 'function') {
                this.selectColor =
                    Adw.AccentColor.to_rgba(Adw.AccentColor.BLUE);
            } else {
                this.selectColor = new Gdk.RGBA({
                    red: 0.21,
                    green: 0.52,
                    blue: 0.89,
                    alpha: 1.0,
                });
            }
        } catch (e) {
            console.log(e.message);
            console.log('Setting default accent color to blue');
            this.selectColor = new Gdk.RGBA({
                red: 0,
                green: 0,
                blue: 0.9,
                alpha: 1.0,
            });
        }
    }

    _setCSSColors() {
        const cssColorDefinition =
        `@define-color desktop_icons_fg_color ${this.hoverColor.to_string()};
        @define-color desktop_icons_bg_color ${this.selectColor.to_string()};`;

        if (!this._cssColorProviderSelection) {
            this._cssColorProviderSelection = new Gtk.CssProvider();
            Gtk.StyleContext.add_provider_for_display(
                Gdk.Display.get_default(),
                this._cssColorProviderSelection,
                Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION
            );
        }

        this._cssColorProviderSelection.load_from_string(cssColorDefinition);
    }

    _refreshColors() {
        this._configureSelectionColor();
        this._configureHoverColor();
        this._setCSSColors();
    }

    _refreshBackgroundColor() {
        this._configureSelectionColor();
        this._setCSSColors();
        this._desktopManager?.onDarkModeChanged();
    }

    _refreshDesktopAndColors() {
        this._refreshColors();

        this._desktopManager.redrawDesktop()
        .catch(e => {
            console.log(
                'Exception while updating desktop after an GTK icon-theme' +
                ` change: ${e.message}\n${e.stack}`
            );
        });
    }

    _refreshAnimations() {
        this.globalAnimations =
            this._gtkSettings.gtk_enable_animations ?? false;
        const enabled = this.globalAnimations ? 'enabled' : 'disabled';
        console.log('System animations are', enabled);
        this._desktopManager?.onAnimationChanged();
    }

    _initLocalCSSprovider() {
        const cssProvider = new Gtk.CssProvider();
        const resourcePath = this._mainApp.get_resource_base_path();

        cssProvider.load_from_resource(`${resourcePath}/stylesheet.css`);

        // Load user-local stylesheet override from config directory
        this._cssOverrideProvider = new Gtk.CssProvider();
        this._loadCSSOverride();

        Gtk.StyleContext.add_provider_for_display(
            Gdk.Display.get_default(),
            cssProvider,
            Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION
        );

        Gtk.StyleContext.add_provider_for_display(
            Gdk.Display.get_default(),
            this._cssOverrideProvider,
            Gtk.STYLE_PROVIDER_PRIORITY_USER
        );

        this._createReloadCSSAction();
    }

    _loadCSSOverride() {
        const configDir = GLib.get_user_config_dir();

        const cssOverridePath = GLib.build_filenamev([
            configDir,
            this._mainApp.get_application_id(),
            'stylesheet-override.css',
        ]);

        const overrideFile = Gio.File.new_for_path(cssOverridePath);
        const overrideExists = overrideFile.query_exists(null);

        if (!overrideExists) {
            this._cssOverrideProvider.load_from_string('');
            return;
        }

        try {
            this._cssOverrideProvider.load_from_path(cssOverridePath);
            console.info('Loaded CSS override file');
        } catch (e) {
            console.error(`Failed to load CSS override: ${e}`);
        }
    }

    _createReloadCSSAction() {
        const reloadCSSAction = Gio.SimpleAction.new('reloadCSS', null);
        reloadCSSAction.connect('activate', this._loadCSSOverride.bind(this));
        this._mainApp.add_action(reloadCSSAction);
    }

    _cleanupTerminalMonitors() {
        if (!this._xdgTerminalMonitors)
            return;

        for (const entry of this._xdgTerminalMonitors) {
            if (entry.signalId)
                entry.monitor.disconnect(entry.signalId);
            entry.monitor.cancel();
        }
        this._xdgTerminalMonitors = [];
    }

    _setupTerminalMonitors() {
        this._cleanupTerminalMonitors();
        const systemFiles = this._xdgSystemConf.concat(this._xdgSystemData);
        const userFiles = [this._xdgUserConf, this._xdgUserData];
        const filesToMonitor = userFiles.concat(systemFiles);

        filesToMonitor.forEach(f => {
            const fileMonitor =
                f.monitor(
                    Gio.FileMonitorFlags.WATCH_MOVES,
                    null
                );

            fileMonitor.set_rate_limit(1000);

            const signalId = fileMonitor.connect('changed', () => {
                this._updateTerminalSettings()
                .catch(e => {
                    console.log(
                        'Exception while updating entries in System Terminal' +
                        ` monitor: ${e.message}\n${e.stack}`
                    );
                });
            });

            this._xdgTerminalMonitors.push({monitor: fileMonitor, signalId});
        });
    }

    _monitorTerminalSettings() {
        this._xdgUserConf = this._desktopIconsUtil.getUserTerminalConfFile();

        this._xdgSystemConf =
            this._desktopIconsUtil.getSystemTerminalConfFile();

        this._xdgUserData = this._desktopIconsUtil.getUserDataTerminalDir();

        this._xdgSystemData =
            this._desktopIconsUtil.getSystemDataTerminalDirs();

        this._setupTerminalMonitors();

        this._updateTerminalSettings().catch(e => logError(e));
    }

    _updateTerminalDconfSettings() {
        let defaultTerminal = null;

        if (this.schemaTerminalSettings) {
            defaultTerminal =
                this.schemaTerminalSettings
                .get_string(this._Enums.DCONF_TERMINAL_EXEC_KEY);
        }

        let terminal;
        let terminalappinfo;

        switch (defaultTerminal) {
        case 'gnome-terminal':
            terminal = 'org.gnome.Terminal.desktop';
            terminalappinfo = DesktopAppInfo.new(terminal);
            if (!terminalappinfo) {
                terminal = 'org.gnome.Ptyxis.desktop';
                terminalappinfo = DesktopAppInfo.new(terminal);
            }

            break;
        case 'gnome-console':
        default:
            terminal = 'org.gnome.Console.desktop';
            terminalappinfo = DesktopAppInfo.new(terminal);
        }

        return  terminalappinfo ? [terminalappinfo] : [];
    }

    async _updateTerminalXdgConf() {
        let userfileList = [];
        let systemfileList = [];

        if (this._xdgUserConf.query_exists(null)) {
            let userfilecontents;

            try {
                userfilecontents =
                    await this._readTerminalListFile(this._xdgUserConf);

                if (userfilecontents) {
                    userfileList =
                        this._desktopIconsUtil
                        .parseTerminalList(userfilecontents);
                }
            } catch (e) {
                console.error(e);
            }
        }

        for (let f of this._xdgSystemConf) {
            if (f.query_exists(null)) {
                const systemFileContent =
                    // eslint-disable-next-line no-await-in-loop
                    await this._readTerminalListFile(f);

                if (!systemFileContent)
                    continue;

                const x =
                    this._desktopIconsUtil.parseTerminalList(systemFileContent);

                systemfileList = systemfileList.concat(x);
            }
        }

        return userfileList.concat(systemfileList);
    }

    async _updateTerminalXdgData() {
        let xdgDataFiles = [];
        const scanFiles = [this._xdgUserData, ...this._xdgSystemData];

        for (let f of scanFiles) {
            if (f.query_exists(null)) {
                const systemFileContent =
                    // eslint-disable-next-line no-await-in-loop
                    await this._readTerminalListFile(f);

                if (!systemFileContent)
                    continue;

                const x =
                    this._desktopIconsUtil.parseTerminalList(systemFileContent);

                xdgDataFiles = xdgDataFiles.concat(x);
            }
        }

        return xdgDataFiles;
    }

    _readTerminalListFile(file) {
        // An empty or unreadable list contributes no terminals.
        return this._desktopIconsUtil.readFileContentsAsync(file)
        .catch(e => {
            console.log(
                `Skipping terminal list ${file.get_path()}: ${e.message}`
            );
            return null;
        });
    }

    async _updateTerminalSettings() {
        const updateToken = {};
        this._terminalUpdateToken = updateToken;

        const [a, b] = await Promise.all([
            this._updateTerminalXdgConf().catch(e => {
                console.error(e);
                return [];
            }),
            this._updateTerminalXdgData().catch(e => {
                console.error(e);
                return [];
            }),
        ]);

        if (this._terminalUpdateToken !== updateToken)
            return;

        const c = this._updateTerminalDconfSettings();
        const terminals = (a ?? []).concat(b ?? [], c);

        this._terminalGioDesktopAppInfoList = terminals;
        this._terminal = terminals[0] ?? null;
    }

    /*
     * Load widget layout/config state from widgets.json into _widgetState.
     */
    async _loadWidgetState(cancellable = null) {
        if (!this._desktopIconsUtil)
            return;

        const file = this._desktopIconsUtil.getWidgetsStateFile();
        this._widgetState =
            await this._desktopIconsUtil.readJsonFile(file, cancellable)
            .catch(e => {
                console.log(
                    'Error reading widget state from widgets.json:',
                    e.message ?? e
                );
                return null;
            });

        await this._applyWidgetStateToManager();
    }

    async _applyWidgetStateToManager() {
        if (!this._desktopManager?.widgetManager)
            return;

        const state =
            this._widgetState ??
            {
                version: 1,
                instances: [],
            };

        await this._desktopManager.widgetManager.loadState(state);
        this._desktopManager.reconcileLayout();
    }

    /*
     * Save widget layout/config state back to widgets.json.
     *
     * @param {object|null} state plain JSON-serializable object
     *                            (or null to just clear cache)
     */
    _saveWidgetState(state, cancellable = null) {
        if (!this._desktopIconsUtil || !state)
            return Promise.resolve();

        this._pendingWidgetStateSave = {state, cancellable};

        // A save loop is already running; it will write this newest snapshot.
        if (this._widgetStateSaving)
            return this._widgetStateSaveLoop;

        this._widgetStateSaving = true;

        this._widgetStateSaveLoop = (async () => {
            try {
                while (this._pendingWidgetStateSave) {
                    const pending = this._pendingWidgetStateSave;

                    const file = this._desktopIconsUtil.getWidgetsStateFile();

                    // Always write the latest queued full snapshot.
                    // If more changes arrive while writing, the loop will save
                    // the newest one next.
                    // eslint-disable-next-line no-await-in-loop
                    await this._desktopIconsUtil.writeJsonFile(
                        file,
                        pending.state,
                        pending.cancellable
                    );

                    if (this._pendingWidgetStateSave === pending)
                        this._pendingWidgetStateSave = null;
                }
            } finally {
                this._widgetStateSaving = false;
            }
        })();

        return this._widgetStateSaveLoop;
    }

    /**
     * Resolves once any in-flight widgets.json save has finished, so that
     * shutdown does not cut a write short (leaving .goutputstream-* files).
     */
    whenWidgetStateSaved() {
        return (this._widgetStateSaveLoop ?? Promise.resolve())
            .catch(() => {});
    }

    // Setters
    /**
     * @param {any} order
     */
    set SortOrder(order) {
        this.desktopSettings.set_enum(this._Enums.SortOrder.ORDER, order);
        this.sortOrder = order;
    }

    set UnstackList(array) {
        this.desktopSettings.set_strv('unstackedtypes', array);
        this._UnstackList = [...array];
    }

    set widgetState(state = null) {
        if (!state)
            return;

        this._widgetState = state;
        this._saveWidgetState(state).catch(e => {
            console.log(
                'Error saving widget state to widgets.json:',
                e.message ?? e
            );
        });
    }

    // Getters
    get fileManagerAppInfo() {
        return this._fileManagerAppInfo;
    }

    get isGnomeFiles() {
        return this._fileManagerAppInfo?.get_id() ===
            'org.gnome.Nautilus.desktop';
    }

    get StartCorner() {
        // Return a shallow copy that can be mutated without affecting other
        //  icons with cornerinversion in DesktopGrid
        return [...this._StartCorner];
    }

    get UnstackList() {
        // Return a shallow copy that can be mutated without
        // affecting the original
        return [...this._UnstackList];
    }

    get Terminal() {
        return this._terminal ?? null;
    }

    get TerminalGioList() {
        return this._terminalGioDesktopAppInfoList;
    }

    get TerminalName() {
        if (this._terminal)
            return this._terminal.get_locale_string('Name');
        else
            return _('Console');
    }

    get NautilusName() {
        return this._gnomeFilesAppInfo?.get_locale_string('Name') ??
            _('Files');
    }

    get showDropPlace() {
        return this._showDropPlace && !this.freePositionIcons;
    }

    get widgetState() {
        return this._widgetState;
    }

    get showDesktopWidgets() {
        return this.desktopWidgetsEnabled && this.desktopWidgetCapability;
    }

    get desktopDir() {
        // The folder the desktop shows, once the DesktopManager is running.
        try {
            return this._desktopManager?.desktopDir ?? null;
        } catch (e) {
            return null;
        }
    }

    get dropOperations() {
        return this._desktopManager?.dropOperations ?? null;
    }

    get keepPinnedWidgetsBelowApps() {
        return this.desktopSettings.get_boolean('keep-pinned-widgets-below-apps');
    }
};
