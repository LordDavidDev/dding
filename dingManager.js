/* eslint-disable no-undef */
/* DING: Desktop Icons New Generation for GNOME Shell
 *
 * Copyright(C) 2023, 2025 Sundeep Mediratta (smedius@gmail.com)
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
/* exported init, enable, disable */
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Clutter from 'gi://Clutter';
import Meta from 'gi://Meta';
import Mtk from 'gi://Mtk';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Config from 'resource:///org/gnome/shell/misc/config.js';
import * as BoxPointer from 'resource:///org/gnome/shell/ui/boxpointer.js';

import * as WindowTypeManager from './windowTypeManager.js';
import * as GnomeShellOverride from './gnomeShellOverride.js';
import * as VisibleArea from './visibleArea.js';
import * as FileUtils from './utils/fileUtils.js';
// Import these modules directly: dependencies/localFiles.js re-exports
// every app module and would load Gtk and Adw into GNOME Shell.
import * as Enums from './app/enums.js';
import {GlobalShortcuts} from './app/shortcuts.js';

const GnomeShellVersion = parseInt(Config.PACKAGE_VERSION.split('.')[0]);

// Same finish function GNOME Shell already uses for this prototype;
// readOutput() accepts both byte and string lines.
Gio._promisify(Gio.DataInputStream.prototype, 'read_line_async');
Gio._promisify(Gio.Subprocess.prototype, 'wait_async');
Gio._promisify(Gio.DBusConnection.prototype, 'call');

Gio._promisify(Gio.File.prototype, 'enumerate_children_async');
Gio._promisify(Gio.FileEnumerator.prototype, 'close_async');
Gio._promisify(Gio.FileEnumerator.prototype, 'next_files_async');
Gio._promisify(Gio.File.prototype, 'load_bytes_async');
Gio._promisify(Gio.File.prototype, 'query_info_async');

const appID = Enums.APP_ID;
const appPath = Enums.APP_PATH;

const ifaceXml = `
<node>
  <interface name="${appID}extension">
    <method name="updateDesktopGeometry"/>
    <method name="getDropTargetAppInfoDesktopFile">
      <arg type="ad" direction="in" name="Global Drop Coordinates"/>
      <arg type="s" direction="out" name=".desktop App File Path or 'null'"/>
    </method>
    <method name="getShellGlobalCoordinates">
        <arg type="ai" direction="out" name="Global pointer Coordinates"/>
    </method>
    <method name="setDragCursor">
    <arg type="s" direction="in" name="Set Shell Cursor"/>
    </method>
    <method name="showShellBackgroundMenu"/>
    <method name="setWidgetLayerRaised">
      <arg type="b" direction="in" name="Raised"/>
    </method>
  </interface>
</node>`;

// Only the desktop process spawned by this extension may call the D-Bus
// methods, and the desktop program's manual test mode (started by hand
// without -E), which owns this well-known name.
const testAppID = (typeof Enums !== 'undefined' && Enums.TEST_APP_ID) ||
    `${appID}test`;

// Relaunch delay for a desktop process that keeps dying within a second of
// starting: doubles from the minimum up to the maximum. A process that ran
// for at least RESET_US is relaunched at once, as before, and resets it.
const RELAUNCH_BACKOFF_MIN_MS = 1000;
const RELAUNCH_BACKOFF_MAX_MS = 60000;
const RELAUNCH_BACKOFF_RESET_US = 1000000;

// Time an old desktop process gets to exit before it is sent SIGKILL.
const OLD_PROCESS_KILL_GRACE_MS = 3000;
const OLD_PROCESS_POLL_MS = 100;

// PIDs of desktop processes already sent SIGTERM on disable. Kept at module
// level so the next enable lets them finish their graceful shutdown.
const terminatingDesktopPids = new Set();

export {DingManager};

const DingManager = class {
    constructor(extensionObject) {
        this._getSettings = extensionObject.getSettings.bind(extensionObject);
        this.path = extensionObject.path;
        this.metadata = extensionObject.metadata;
        this.version = this.metadata['version-name'];
        this.uuid = this.metadata.uuid;
        this._init();
    }

    /**
     * Inits the Class
     */
    _init() {
        this.launchDesktop = 0;
        this.waylandClient = null;
        this._desktopMarginUpdateId = 0;
        this.DesktopIconsUsableArea = null;
        this._layoutMode = 1;
        this._layoutModeCancellable = null;
        this._activationToken = null;
        this.dingExtensionServiceImplementation = null;
        this.dingExtensionServiceInterface = null;

        this.GnomeShellOverride = null;
        this.GnomeShellVersion = GnomeShellVersion;
        this.ShortcutManager = null;

        /* The constructor of the window manager class only initializes some
         * internal properties, but nothing else. In fact, it has its own
         * enable() and disable() methods. That's why it could have been
         * created here, in init(). But since the rule seems to be NO CLASS
         * CREATION IN INIT UNDER NO CIRCUMSTANCES...
         */
        this.windowTypeManager = null;
        this.visibleArea = null;

        /* Ensures that there aren't "rogue" processes.
         * This is a safeguard measure for the case of Gnome Shell being
         * relaunched (for example with Alt+F2 and R), to kill
         * any old DING instance before launching a new one.
         */
        this.killingProcess = false;
        this._killingPromise = null;
        this._startupKillWaitToken = null;
        // Pending old-process waits: timeout source id -> promise resolver
        this._killWaitSources = new Map();
        // Set by disable() to stop the old-process cleanup
        this._killAborted = false;

        this._relaunchBackoff = RELAUNCH_BACKOFF_MIN_MS;
        this._outputReadCancellables = new Set();
        this._dbusCallerPid = 0;
        this._dbusCallerSenders = new Set();
        this._dbusTestCallerPid = 0;
        this._dbusTestCallerSender = null;
    }


    /**
     * Enables the extension
     */
    enable() {
        if (typeof Meta.is_wayland_compositor === 'function' &&
            !Meta.is_wayland_compositor()
        ) {
            console.error('DDING extension requires a Wayland session');
            return;
        }

        if (!this.settings)
            this.settings = this._getSettings();

        if (!this.killingProcess) {
            this.killingProcess = true;
            this._killingPromise = this._doKillAllOldDesktopProcesses()
            .catch(e => console.error(e))
            .finally(() => (this.killingProcess = false));
        }

        if (!this.GnomeShellOverride) {
            this.GnomeShellOverride =
                new GnomeShellOverride.GnomeShellOverride();
        }

        this.GnomeShellOverride.enable();

        if (!this.windowTypeManager)
            this.windowTypeManager = new WindowTypeManager.WindowTypeManager();

        if (!this.DesktopIconsUsableArea) {
            this.DesktopIconsUsableArea = new VisibleArea.VisibleArea();
            this.visibleArea = this.DesktopIconsUsableArea;
        }

        this._activationToken = {};

        // If the desktop is still starting up, we wait until it is ready
        if (Main.layoutManager._startingUp) {
            this.startupPreparedId =
                Main.layoutManager.connect(
                    'startup-complete',
                    () => this._activateDelayedLaunch().catch(
                        e => console.error(e)
                    )
                );
        } else {
            this.startupPreparedId = null;
            this._activateDelayedLaunch().catch(e => console.error(e));
        }
    }

    /**
     * The true code that configures everything and launches the desktop program
     */
    async _activateDelayedLaunch() {
        const activationToken = this._activationToken;
        if (!activationToken)
            return;

        if (this.killingProcess) {
            // Wait for the old process cleanup without spinning the main
            // loop; disable() invalidates the token.
            const waitToken = {};
            this._startupKillWaitToken = waitToken;
            this._killingPromise.then(async () => {
                if (this._startupKillWaitToken !== waitToken ||
                    this._activationToken !== activationToken)
                    return;

                this._startupKillWaitToken = null;
                await this._activateDelayedLaunch();
            }).catch(e => console.error(e));

            return;
        }

        if (this.startupPreparedId) {
            Main.layoutManager.disconnect(this.startupPreparedId);
            this.startupPreparedId = null;
        }

        try {
            if (Main.layoutManager.monitors?.length) {
                const layoutMode = await this._getCurrentLayoutMode();
                if (this._activationToken !== activationToken)
                    return;
                this._layoutMode = layoutMode;
            }
        } catch (error) {
            if (error?.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                return;

            console.error(error, 'Failed to read Mutter layout mode');
        }

        if (this._activationToken !== activationToken || !this.windowTypeManager)
            return;

        this.windowTypeManager.enable();

        /*
         * If the desktop geometry changes (because a new monitor has
            been added, for example),
         */
        this.monitorsChangedId =
            Main.layoutManager.connect(
                'monitors-changed',
                async () => {
                    try {
                        const layoutMode = await this._getCurrentLayoutMode();
                        if (this._activationToken !== activationToken)
                            return;
                        this._layoutMode = layoutMode;
                    } catch (error) {
                        if (error?.matches?.(
                            Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED
                        ))
                            return;

                        console.error(error, 'Failed to read Mutter layout mode');
                    }
                    if (this._activationToken !== activationToken)
                        return;
                    this._updateDesktopGeometry();
                }
            );

        /*
         * Any change in the workareas must be detected too,
            for example if the used size changes.
         */
        this.workareasChangedId =
            global.display.connect(
                'workareas-changed',
                this._updateDesktopGeometry.bind(this, 'workareas-changed')
            );

        /*
         * This callback allows to detect a change in the
            working area (like when changing the Scale value)
         */
        this.visibleAreaId =
            this.visibleArea.connect(
                'updated-usable-area',
                this._updateDesktopGeometry.bind(this, 'updated-usable-area')
            );

        this.dbusConnectionId = this._acquireDBusName();

        this.lockSignalhandlerId =
            Gio.DBus.session.signal_subscribe(
                'org.gnome.ScreenSaver',
                'org.gnome.ScreenSaver',
                'ActiveChanged',
                '/org/gnome/ScreenSaver',
                null,
                Gio.DBusSignalFlags.NONE,
                this._onActiveChanged.bind(this)
            );


        if (this.launchDesktop)
            GLib.source_remove(this.launchDesktop);

        this._launchDesktop().catch(e => console.error(e));

        this.remoteDingActions = Gio.DBusActionGroup.get(
            Gio.DBus.session,
            appID,
            appPath
        );
        this.windowTypeManager.setRemoteActionGroup(this.remoteDingActions);

        this.remoteGeometryUpdateRequestedId =
            Gio.DBus.session.signal_subscribe(
                appID,
                appID,
                'updategeometry',
                appPath,
                null,
                Gio.DBusSignalFlags.NONE,
                this._updateDesktopGeometry.bind(this, null)
            );

        if (!this.ShortcutManager)
            this.ShortcutManager = new ShortcutManager(this);

        console.log('DDING enabled.');
    }

    /**
     * Disables the extension.
     *
     * For Gnome > 42 the extension runs with the
     * session mode 'unlock-dialog'. This allows the extension to keep running
     * when the lock screen comes on. This way, the programs spawned by
     * this extension keep running, rendering all the file icons on the desktop.
     * When the user logs back in the desktop is already rendered and running,
     * the desktop program is not killed on the lock-screen and then launced
     * again on unlock.
     *
     * If disable is called, it explictly kills the desktop program.
     * This will hapen on log out.
     */
    disable() {
        this._activationToken = null;
        this._layoutModeCancellable?.cancel();
        this._layoutModeCancellable = null;
        this._dbusTestCallerPid = 0;
        this._dbusTestCallerSender = null;

        this.DesktopIconsUsableArea = null;
        this._startupKillWaitToken = null;
        // Stop the old-process cleanup, and settle its pending waits so
        // it can finish instead of hanging
        this._killAborted = true;
        for (const [sourceId, resolve] of this._killWaitSources) {
            GLib.source_remove(sourceId);
            resolve();
        }
        this._killWaitSources.clear();
        if (this.startupPreparedId) {
            Main.layoutManager.disconnect(this.startupPreparedId);
            this.startupPreparedId = 0;
        }
        this._killCurrentProcess();
        if (this.monitorsChangedId) {
            Main.layoutManager.disconnect(this.monitorsChangedId);
            this.monitorsChangedId = 0;
        }
        if (this.workareasChangedId) {
            global.display.disconnect(this.workareasChangedId);
            this.workareasChangedId = 0;
        }
        if (this.visibleAreaId) {
            this.visibleArea?.disconnect(this.visibleAreaId);
            this.visibleAreaId = 0;
        }
        if (this.dbusConnectionId)
            this._stopDbusService();

        if (this.lockSignalhandlerId) {
            Gio.DBus.session.signal_unsubscribe(this.lockSignalhandlerId);
            this.lockSignalhandlerId = 0;
        }
        if (this.remoteGeometryUpdateRequestedId) {
            Gio.DBus.session
            .signal_unsubscribe(this.remoteGeometryUpdateRequestedId);

            this.remoteGeometryUpdateRequestedId = 0;
        }

        this._cancelDesktopMarginUpdate();

        this.ShortcutManager?.disable();
        this.ShortcutManager = null;
        this.visibleArea = null;
        this.windowTypeManager?.disable();
        this.windowTypeManager = null;
        this.GnomeShellOverride?.disable();
        this.GnomeShellOverride = null;
        this.remoteDingActions = null;
        this.settings = null;

        console.log('DDING disabled.');
    }

    /**
     * Acquire the DBus Name on the Session Bus
     *
     */
    _acquireDBusName() {
        const ID = Gio.bus_own_name(
            Gio.BusType.SESSION,
            `${appID}extension`,
            Gio.BusNameOwnerFlags.NONE,
            this._onBusAcquired.bind(this),
            (connection, name) => {
                console.log(`${name} DBus Name Acquired`);
                this.dbusConnectionName = name;
            },
            (connection, name) => {
                console.log(`${name} DBus and Name Lost`);
                this.dbusConnectionName = null;
            }
        );

        return ID;
    }

    /**
     * Start the Dbus Service
     *
     * @param {GObject} connection the Dbus Connection
     */
    _onBusAcquired(connection) {
        this.dingExtensionServiceImplementation =
            new DingExtensionService(
                this._updateDesktopGeometry.bind(this),
                this._setWidgetLayerRaised.bind(this)
            );

        this.dingExtensionServiceInterface =
            Gio.DBusExportedObject.wrapJSObject(
                ifaceXml,
                this._makeCheckedDBusHandlers()
            );

        this.dingExtensionServiceImplementation._impl =
            this.dingExtensionServiceInterface;

        this.dingExtensionServiceInterface.export(
            connection,
            `${appPath}extension`
        );
    }

    /**
     * Builds the async D-Bus handlers, so that every call can be checked
     * against its sender before reaching DingExtensionService.
     */
    _makeCheckedDBusHandlers() {
        const handlers = {};

        for (const [, methodName] of ifaceXml.matchAll(/<method name="(\w+)"/g)) {
            handlers[`${methodName}Async`] = (params, invocation) =>
                this._handleDBusMethodCall(methodName, params, invocation);
        }

        return handlers;
    }

    async _handleDBusMethodCall(methodName, params, invocation) {
        const sender = invocation.get_sender();

        if (!await this._isDesktopProcessCaller(sender) &&
            !await this._isTestAppCaller(sender)
        ) {
            invocation.return_dbus_error(
                'org.freedesktop.DBus.Error.AccessDenied',
                `${methodName} is only available to the desktop process`
            );
            return;
        }

        const service = this.dingExtensionServiceImplementation;
        if (!service) {
            invocation.return_dbus_error(
                'org.freedesktop.DBus.Error.Failed',
                'The desktop icons extension service has stopped'
            );
            return;
        }

        // Same return value packing as Gio.DBusExportedObject's sync handlers
        let ret;
        try {
            ret = service[methodName](...params);

            if (ret === undefined) {
                ret = new GLib.Variant('()', []);
            } else if (!(ret instanceof GLib.Variant)) {
                const outArgs = invocation.get_method_info().out_args;
                const outSignature =
                    `(${outArgs.map(arg => arg.signature).join('')})`;

                ret = new GLib.Variant(
                    outSignature,
                    outArgs.length === 1 ? [ret] : ret
                );
            }
        } catch (e) {
            // Like the sync handlers, answer with an error instead of
            // leaving the caller waiting for its timeout.
            console.error(e, `D-Bus method ${methodName} failed`);
            invocation.return_dbus_error(
                `org.gnome.gjs.JSError.${e?.name ?? 'Error'}`,
                `${e?.message ?? e}`
            );
            return;
        }

        invocation.return_value(ret);
    }

    /**
     * Checks that a D-Bus sender is a connection of the desktop process
     * spawned by this extension.
     *
     * @param {string} sender the unique bus name of the caller
     */
    async _isDesktopProcessCaller(sender) {
        const pid = Number(this.waylandClient?.query_pid_of_program());

        if (!sender || !pid)
            return false;

        if (this._dbusCallerPid !== pid) {
            this._dbusCallerPid = pid;
            this._dbusCallerSenders.clear();
        }

        if (this._dbusCallerSenders.has(sender))
            return true;

        try {
            const reply = await Gio.DBus.session.call(
                'org.freedesktop.DBus',
                '/org/freedesktop/DBus',
                'org.freedesktop.DBus',
                'GetConnectionUnixProcessID',
                new GLib.Variant('(s)', [sender]),
                new GLib.VariantType('(u)'),
                Gio.DBusCallFlags.NONE,
                -1,
                null
            );
            const [callerPid] = reply.deepUnpack();

            if (callerPid !== pid || this._dbusCallerPid !== pid)
                return false;

            this._dbusCallerSenders.add(sender);
            return true;
        } catch (e) {
            console.warn(`Could not verify D-Bus caller ${sender}: ${e.message}`);
            return false;
        }
    }

    /**
     * Checks that a D-Bus sender currently owns the name of the desktop
     * program's manual test mode and is actually this extension's adw-ding.js
     * running under GJS for the current user without -E.
     *
     * @param {string} sender the unique bus name of the caller
     */
    async _isTestAppCaller(sender) {
        if (!sender || !this.path)
            return false;

        try {
            const ownerReply = await Gio.DBus.session.call(
                'org.freedesktop.DBus',
                '/org/freedesktop/DBus',
                'org.freedesktop.DBus',
                'GetNameOwner',
                new GLib.Variant('(s)', [testAppID]),
                new GLib.VariantType('(s)'),
                Gio.DBusCallFlags.NONE,
                -1,
                null
            );
            const [owner] = ownerReply.deepUnpack();
            if (owner !== sender)
                return false;

            const pidReply = await Gio.DBus.session.call(
                'org.freedesktop.DBus',
                '/org/freedesktop/DBus',
                'org.freedesktop.DBus',
                'GetConnectionUnixProcessID',
                new GLib.Variant('(s)', [sender]),
                new GLib.VariantType('(u)'),
                Gio.DBusCallFlags.NONE,
                -1,
                null
            );
            const [callerPid] = pidReply.deepUnpack();
            if (!callerPid)
                return false;

            if (this._dbusTestCallerPid === callerPid &&
                this._dbusTestCallerSender === sender)
                return true;

            const pidStr = String(callerPid);
            const ownUid = new Gio.Credentials().get_unix_user();
            const scriptPath =
                GLib.build_filenamev([this.path, 'app', 'adw-ding.js']);

            if (!await this._isProcessOwnedBy(pidStr, ownUid) ||
                !await this._isGjsExecutable(pidStr) ||
                !await this._isTestDesktopProcess(pidStr, scriptPath))
                return false;

            if (this.dingExtensionServiceImplementation) {
                this._dbusTestCallerPid = callerPid;
                this._dbusTestCallerSender = sender;
            }
            return true;
        } catch (e) {
            // Usually NameHasNoOwner: the test mode is not running. Not
            // logged, so that other clients cannot fill the journal.
            return false;
        }
    }

    _stopDbusService() {
        this._dbusCallerPid = 0;
        this._dbusCallerSenders.clear();
        this._dbusTestCallerPid = 0;
        this._dbusTestCallerSender = null;
        if (this.dingExtensionServiceInterface)
            this.dingExtensionServiceInterface.unexport();

        this.dingExtensionServiceInterface = null;

        if (this.dingExtensionServiceImplementation)
            this.dingExtensionServiceImplementation.disable();

        this.dingExtensionServiceImplementation = null;

        Gio.bus_unown_name(this.dbusConnectionId);
        this.dbusConnectionId = 0;

        if (this.dbusConnectionName)
            console.log(`${this.dbusConnectionName} DBus Name Relinquished`);

        this.dbusConnectionName = null;
    }


    /**
     * Start stop needed functions with screen locks and unlocks
     *
     * @param {GObject} connection the Dbus Connection
     * @param {string} sender the numeric Dbus Sender address
     * @param {string} path the Dbus Sender path
     * @param {string} iface the Sender Dbus interface
     * @param {string} signal the signal name
     * @param {GLib.variant} params the GLib.variant with parameters
     */
    _onActiveChanged(connection, sender, path, iface, signal, params) {
        const value = params.get_child_value(0);
        const locked = value.get_boolean();

        if (!locked)
            this.windowTypeManager.refreshWindows();
    }

    _setWidgetLayerRaised(raised) {
        this.windowTypeManager?.setWindowsRaisedAsDock(raised);
    }

    /**
     * Sends updated geometry data to the DING desktop program over DBus
     *
     * @param {string|null} [marginSignal] Source of a margin notification.
     */
    _updateDesktopGeometry(marginSignal = null) {
        this._cancelDesktopMarginUpdate();

        if (!this.remoteDingActions || !Main.layoutManager.monitors.length)
            return;

        if (!marginSignal) {
            this.remoteDingActions.activate_action(
                'updateGridWindows', this._getDesktopGeometry()
            );
            return;
        }

        // Both margin signals feed the same timer. Read geometry after the
        // notifications settle so DING receives the latest work area.
        this._desktopMarginUpdateId = GLib.timeout_add(
            GLib.PRIORITY_DEFAULT, Enums.DESKTOP_MARGIN_COALESCE_MS, () => {
                this._desktopMarginUpdateId = 0;
                this._updateDesktopGeometry();
                return GLib.SOURCE_REMOVE;
            }
        );
    }

    _cancelDesktopMarginUpdate() {
        if (this._desktopMarginUpdateId) {
            GLib.source_remove(this._desktopMarginUpdateId);
            this._desktopMarginUpdateId = 0;
        }
    }

    async _getCurrentLayoutMode() {
        const displayConfig = 'org.gnome.Mutter.DisplayConfig';

        this._layoutModeCancellable?.cancel();
        const cancellable = new Gio.Cancellable();
        this._layoutModeCancellable = cancellable;

        const defaultTimeout = -1;

        let state;
        try {
            state = await Gio.DBus.session.call(
                displayConfig,
                '/org/gnome/Mutter/DisplayConfig',
                displayConfig,
                'GetCurrentState',
                null,
                null,
                Gio.DBusCallFlags.NONE,
                defaultTimeout,
                cancellable
            );
        } catch (error) {
            cancellable.set_error_if_cancelled();
            throw error;
        } finally {
            if (this._layoutModeCancellable === cancellable)
                this._layoutModeCancellable = null;
        }

        cancellable.set_error_if_cancelled();

        return state.get_child_value(3)
            .lookup_value('layout-mode', null)?.get_uint32() ?? 1;
    }

    /**
     * Gets current desktop Geometry from visibleArea.js
     */
    _getDesktopGeometry() {
        let desktopList = [];
        let ws = global.workspace_manager.get_workspace_by_index(0);
        const mutterLayoutMode = this._layoutMode ?? 1;
        const {scaleFactor} = St.ThemeContext.get_for_stage(global.stage);
        // Keep Mutter's logical grouping and physical specifications intact.
        // Monitor numbers only join this snapshot to the geometry below;
        // they are not persistent monitor identities.
        const monitorMembers = {};
        const monitorManager = global.backend.get_monitor_manager();
        for (const logical of monitorManager.get_logical_monitors() ?? []) {
            monitorMembers[logical.get_number()] = logical.get_monitors().map(
                monitor => ({
                    connector: new GLib.Variant('s', monitor.get_connector() ?? ''),
                    vendor: new GLib.Variant('s', monitor.get_vendor() ?? ''),
                    product: new GLib.Variant('s', monitor.get_product() ?? ''),
                    serial: new GLib.Variant('s', monitor.get_serial() ?? ''),
                })
            );
        }

        for (let monitorIndex = 0;
            monitorIndex < Main.layoutManager.monitors.length;
            monitorIndex++
        ) {
            let area = this.visibleArea.getMonitorGeometry(ws, monitorIndex);
            const geometry = {
                'x': area.x,
                'y': area.y,
                'width': area.width,
                'height': area.height,
                'zoom': area.scale,
                mutterLayoutMode,
                // For backward compatibility, send scaleFactor for older
                // DING versions.
                scaleFactor,
                'marginTop': area.marginTop,
                'marginBottom': area.marginBottom,
                'marginLeft': area.marginLeft,
                'marginRight': area.marginRight,
                monitorIndex,
                'primaryMonitor': Main.layoutManager.primaryIndex,
            };
            desktopList.push(new GLib.Variant('a{sd}', geometry));
        }

        // One atomic snapshot, two consumers: window geometry and future layout
        // correspondence. Current monitor indices join them, never array order.
        return new GLib.Variant('av', [
            new GLib.Variant('av', desktopList),
            new GLib.Variant('a{iaa{sv}}', monitorMembers),
        ]);
    }

    /**
     * Kills the current desktop program
     */
    _killCurrentProcess() {
        if (this.launchDesktop) {
            GLib.source_remove(this.launchDesktop);
            this.launchDesktop = 0;
        }

        // kill the desktop program. It will be reloaded automatically.
        if (this.waylandClient && this.waylandClient.subprocess) {
            const pid = this.waylandClient.subprocess.get_identifier();

            this.waylandClient.cancellable?.cancel();
            if (this.waylandClient.process_running) {
                this.waylandClient.subprocess.send_signal(15);

                if (pid)
                    terminatingDesktopPids.add(pid);
            }
        }

        // Only stop draining the output pipes when the extension shuts down
        for (const cancellable of this._outputReadCancellables)
            cancellable.cancel();
        this._outputReadCancellables.clear();

        this.waylandClient = null;
        this.windowTypeManager?.set_wayland_client(null);
    }

    /**
     * This function checks all the processes in the system and kills those
     * that are a desktop manager from the current user (but not others).
     * This allows to avoid having several ones in case gnome shell resets,
     * or other odd cases. It requires the /proc virtual filesystem, but
     * doesn't fail if it doesn't exist.
     */
    async _doKillAllOldDesktopProcesses() {
        const procFolder = Gio.File.new_for_path('/proc');
        const processes = await FileUtils.enumerateDirOrEmpty(
            procFolder,
            null,
            GLib.PRIORITY_DEFAULT,
            `${Gio.FILE_ATTRIBUTE_STANDARD_NAME},${Gio.FILE_ATTRIBUTE_UNIX_UID}`
        );
        const scriptPath =
            GLib.build_filenamev([this.path, 'app', 'adw-ding.js']);
        // Never kill the desktop process this instance has spawned
        const ownPid = this.waylandClient?.subprocess?.get_identifier() ?? null;
        // Only processes of the current user (system wide installs)
        const ownUid = new Gio.Credentials().get_unix_user();

        const killPromises = processes.map(async info => {
            const filename = info.get_name();

            if (!/^\d+$/.test(filename) || filename === ownPid)
                return;

            const hasUid = info.has_attribute?.(Gio.FILE_ATTRIBUTE_UNIX_UID);
            if (hasUid &&
                info.get_attribute_uint32(Gio.FILE_ATTRIBUTE_UNIX_UID) !== ownUid)
                return;

            try {
                if (!hasUid && !await this._isProcessOwnedBy(filename, ownUid))
                    return;

                if (await this._isDesktopProcess(filename, scriptPath) &&
                    await this._isProcessOwnedBy(filename, ownUid) &&
                    !this._killAborted)
                    await this._killOldDesktopProcess(filename, scriptPath);
            } catch (e) {
            }
        });

        await Promise.all(killPromises);
    }

    /**
     * Checks whether a command line runs the desktop program of this
     * extension: "gjs -m <path>", "gjs <path>" or an absolute gjs path.
     *
     * @param {string[]} args the NUL separated /proc command line
     * @param {string} scriptPath the path of app/adw-ding.js
     */
    _isDingCommandLine(args, scriptPath) {
        const interpreter = GLib.path_get_basename(args[0] || '.');

        if (interpreter !== 'gjs' && interpreter !== 'gjs-console')
            return false;

        let i = 1;
        while (args[i] === '-m' || args[i] === '--module')
            i++;

        return args[i] === scriptPath;
    }

    async _readProcessArgs(pid) {
        const cmdline = Gio.File.new_for_path(
            GLib.build_filenamev(['/proc', pid, 'cmdline'])
        );

        try {
            const [binaryData] = await cmdline.load_bytes_async(null);
            return new TextDecoder()
                .decode(binaryData.get_data() ?? new Uint8Array())
                .split('\0');
        } catch (e) {
            // The process is gone or its command line is not readable
            return null;
        }
    }

    async _isDesktopProcess(pid, scriptPath) {
        const args = await this._readProcessArgs(pid);
        return args ? this._isDingCommandLine(args, scriptPath) : false;
    }

    async _isGjsExecutable(pid) {
        try {
            const info = await Gio.File.new_for_path(
                GLib.build_filenamev(['/proc', pid, 'exe'])
            ).query_info_async(
                Gio.FILE_ATTRIBUTE_STANDARD_SYMLINK_TARGET,
                Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS,
                GLib.PRIORITY_DEFAULT,
                null
            );
            const target = info.get_symlink_target();
            if (!target)
                return false;

            const exeName = GLib.path_get_basename(target);
            return exeName === 'gjs' || exeName === 'gjs-console';
        } catch (e) {
            return false;
        }
    }

    async _isTestDesktopProcess(pid, scriptPath) {
        const args = await this._readProcessArgs(pid);
        if (!args)
            return false;

        const interpreter = GLib.path_get_basename(args[0] || '.');
        if (interpreter !== 'gjs' && interpreter !== 'gjs-console')
            return false;

        let i = 1;
        while (args[i] === '-m' || args[i] === '--module')
            i++;

        const argPath = args[i];
        if (!argPath || args.slice(i + 1).includes('-E'))
            return false;

        const canonicalScript = GLib.canonicalize_filename(scriptPath, null);
        if (GLib.path_is_absolute(argPath))
            return GLib.canonicalize_filename(argPath, null) === canonicalScript;

        try {
            const info = await Gio.File.new_for_path(
                GLib.build_filenamev(['/proc', pid, 'cwd'])
            ).query_info_async(
                Gio.FILE_ATTRIBUTE_STANDARD_SYMLINK_TARGET,
                Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS,
                GLib.PRIORITY_DEFAULT,
                null
            );
            const cwd = info.get_symlink_target();
            if (!cwd)
                return false;

            return GLib.canonicalize_filename(argPath, cwd) === canonicalScript;
        } catch (e) {
            return false;
        }
    }

    async _isProcessOwnedBy(pid, uid) {
        try {
            const info = await Gio.File.new_for_path(
                GLib.build_filenamev(['/proc', pid])
            ).query_info_async(
                Gio.FILE_ATTRIBUTE_UNIX_UID,
                Gio.FileQueryInfoFlags.NONE,
                GLib.PRIORITY_DEFAULT,
                null
            );

            return info.get_attribute_uint32(Gio.FILE_ATTRIBUTE_UNIX_UID) === uid;
        } catch (e) {
            // The process is gone
            return false;
        }
    }

    async _killOldDesktopProcess(pid, scriptPath) {
        // A process sent SIGTERM on disable is already shutting down
        // gracefully; a second SIGTERM would cut that short.
        if (!terminatingDesktopPids.has(pid)) {
            console.log(`Killing old DING process ${pid}`);

            // Stop if the signal could not be sent (gone, not ours...)
            if (!await this._signalProcess(pid, 'TERM') || this._killAborted)
                return;
        }

        for (let waited = 0;
            waited < OLD_PROCESS_KILL_GRACE_MS;
            waited += OLD_PROCESS_POLL_MS
        ) {
            // eslint-disable-next-line no-await-in-loop
            await this._waitForOldProcess(OLD_PROCESS_POLL_MS);
            if (this._killAborted)
                return;

            // eslint-disable-next-line no-await-in-loop
            if (!await this._isDesktopProcess(pid, scriptPath)) {
                terminatingDesktopPids.delete(pid);
                return;
            }

            if (this._killAborted)
                return;
        }

        console.log(`Old DING process ${pid} did not exit, sending SIGKILL`);
        if (!await this._signalProcess(pid, 'KILL') || this._killAborted)
            return;

        for (let waited = 0;
            waited < OLD_PROCESS_KILL_GRACE_MS;
            waited += OLD_PROCESS_POLL_MS
        ) {
            // eslint-disable-next-line no-await-in-loop
            await this._waitForOldProcess(OLD_PROCESS_POLL_MS);
            if (this._killAborted)
                return;

            // eslint-disable-next-line no-await-in-loop
            if (!await this._isDesktopProcess(pid, scriptPath))
                break;

            if (this._killAborted)
                return;
        }

        terminatingDesktopPids.delete(pid);
    }

    /**
     * Sends a signal with kill
     *
     * @param {string} pid the process id
     * @param {string} signal the signal name
     * @returns {Promise<boolean>} whether the signal was sent
     */
    async _signalProcess(pid, signal) {
        const proc =
            new Gio.Subprocess({argv: ['kill', '-s', signal, pid]});

        proc.init(null);
        await proc.wait_async(null);

        return proc.get_successful();
    }

    _waitForOldProcess(ms) {
        if (this._killAborted)
            return Promise.resolve();

        return new Promise(resolve => {
            const sourceId = GLib.timeout_add(GLib.PRIORITY_LOW, ms, () => {
                this._killWaitSources.delete(sourceId);
                resolve();
                return GLib.SOURCE_REMOVE;
            });

            this._killWaitSources.set(sourceId, resolve);
        });
    }

    /**
     * Returns the relaunch delay after the desktop process exited, backing
     * off while it keeps dying shortly after start.
     *
     * @param {number} runTime how long the process ran, in microseconds
     */
    _nextRelaunchDelay(runTime) {
        if (runTime >= RELAUNCH_BACKOFF_RESET_US) {
            // It ran fine for a while: reset the backoff and reload ASAP
            this._relaunchBackoff = RELAUNCH_BACKOFF_MIN_MS;
            return 1;
        }

        const delay = this._relaunchBackoff;
        this._relaunchBackoff =
            Math.min(delay * 2, RELAUNCH_BACKOFF_MAX_MS);

        return delay;
    }

    /**
     *
     * @param {integer} reloadTime Relaunch time after crash in ms
     * @param {LaunchSubprocess} client Process owner requesting the relaunch
     */
    _doRelaunch(reloadTime, client) {
        if (!client || this.waylandClient !== client)
            return;

        this.waylandClient = null;
        this.windowTypeManager.set_wayland_client(null);
        if (this.launchDesktop)
            GLib.source_remove(this.launchDesktop);

        this.launchDesktop =
            GLib.timeout_add(
                GLib.PRIORITY_DEFAULT,
                reloadTime,
                () => {
                    this.launchDesktop = 0;
                    this._launchDesktop().catch(e => console.error(e));
                    return false;
                }
            );
    }

    /**
     * Launches the desktop program, passing to it the current desktop geometry
     * for each monitor and the path where it is stored. It also monitors it,
     * to relaunch it in case it dies or is killed. Finally, it reads STDOUT
     * and STDERR and redirects them to the journal, to help debug it.
     */
    async _launchDesktop() {
        console.log('Launching DDING process');
        let argv = [];
        argv.push(GLib.build_filenamev([this.path, 'app', 'adw-ding.js']));
        // Specify that it must work as true desktop
        argv.push('-E');
        // The current Gnome Shell Version for correct operation of clipboard
        // with Gtk4.
        argv.push('-V');
        argv.push(`${this.GnomeShellVersion}`);
        // The current version of the Extension to show in preferences
        argv.push('-v');
        argv.push(`${this.version}`);
        // Give the uuid of the extension starting the app
        argv.push('-U');
        argv.push(`${this.uuid}`);

        const client = new LaunchSubprocess(
            0,
            'DDING',
            this._outputReadCancellables
        );
        this.waylandClient = client;
        client.set_cwd(GLib.get_home_dir());
        this.windowTypeManager.set_wayland_client(client);

        const launchTime = GLib.get_monotonic_time();

        let subprocess;

        try {
            subprocess = await client.spawnv(argv);
        } catch (e) {
            if (this.waylandClient !== client)
                return;

            if (!e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED)) {
                console.error(
                    e, `Error while trying to launch DING process: ${e.message}`
                );
                this._doRelaunch(this._nextRelaunchDelay(0), client);
            }

            return;
        }

        /*
        If the desktop process dies after running for a while, relaunch it
        ASAP. If it keeps dying shortly after start, back off: wait one
        second, then double the wait up to a minute. This avoids relaunching
        the desktop too fast if it has a bug that makes it fail continuously,
        avoiding filling the journal too fast.
        */
        const delta = GLib.get_monotonic_time() - launchTime;

        if (this.waylandClient !== client ||
            subprocess !== client.subprocess
        )
            return;

        this._doRelaunch(this._nextRelaunchDelay(delta), client);
    }
};

/**
 * This class encapsulates the code to launch a subprocess and detect whether
 * a window belongs to it.
 *
 * It is compatible with-
 * https://gitlab.gnome.org/GNOME/mutter/merge_requests/754 to simplify the code
 *
 * @param {int} flags Flags for the SubprocessLauncher class
 * @param {string} process_id An string id for the debug output
 */
var LaunchSubprocess = class {
    constructor(flags, processId, outputReaders = null) {
        this._processID = processId;
        // Set of cancellables of output pipes still being drained; the
        // owner cancels them when it shuts down.
        this._outputReaders = outputReaders;

        this._launcher =
            new Gio.SubprocessLauncher({
                flags:
                    flags |
                    Gio.SubprocessFlags.STDOUT_PIPE |
                    Gio.SubprocessFlags.STDERR_MERGE,
            });

        this.subprocess = null;
        this.process_running = false;

        this.isWayland = typeof Meta.is_wayland_compositor === 'function'
            ? Meta.is_wayland_compositor()
            : true;
    }

    makeWaylandClientSubprocess(argv) {
        if (!this.isWayland)
            throw new Error('Unsupported compositor: Wayland is required');

        let subprocess;

        // New API introduced in
        // https://gitlab.gnome.org/GNOME/mutter/-/merge_requests/4491
        if (typeof Meta.WaylandClient.new_subprocess === 'function') {
            this._waylandClient =
                Meta.WaylandClient.new_subprocess(
                    global.context, this._launcher, argv
                );
            subprocess = this._waylandClient.get_subprocess();
        } else {
            // Old APIs
            try {
                // Previous API
                this._waylandClient =
                    Meta.WaylandClient.new(global.context, this._launcher);
            } catch (e) {
                // Oldest API
                this._waylandClient = Meta.WaylandClient.new(this._launcher);
            }

            subprocess = this._waylandClient.spawnv(global.display, argv);
        }

        return subprocess;
    }

    async spawnv(argv) {
        let pid = null;
        try {
            this.subprocess = this.makeWaylandClientSubprocess(argv);
            pid = this.subprocess?.get_identifier() ?? null;
            try {
                const numericPid = Number(pid);

                if (numericPid)
                    this._movePidToDingScope(numericPid);
            } catch (e) {
                console.warn(`Failed to move ${this._processID} to systemd scope:`, e);
            }
        } catch (e) {
            this.subprocess = null;
            throw e;
        }

        if (this.cancellable)
            this.cancellable.cancel();

        const cancellable = new Gio.Cancellable();
        this.cancellable = cancellable;

        // This is for GLib 2.68 or greater
        if (this._launcher.close)
            this._launcher.close();

        this._launcher = null;

        /*
        This reads STDOUT and STDERR and sends it to the journal using
        global.log(). This allows to have any error from the desktop app in the
        same journal like other extensions. Every line from the desktop program
        is prepended with the "process_id" parameter sent in the constructor.
        The pipe is drained until EOF, even after the desktop program exits,
        as programs launched from the desktop inherit it as stdout/stderr.
         */
        const dataInputStream =
            Gio.DataInputStream.new(this.subprocess.get_stdout_pipe());
        const outputCancellable = new Gio.Cancellable();

        this._outputReaders?.add(outputCancellable);
        this.readOutput(dataInputStream, outputCancellable)
        .catch(e => console.error(e))
        .finally(() => this._outputReaders?.delete(outputCancellable));

        let waitedToExit = false;
        try {
            this.process_running = true;
            await this.subprocess.wait_async(cancellable);
            waitedToExit = true;
        } finally {
            cancellable.cancel();
            this.process_running = false;

            if (this.cancellable === cancellable)
                this.cancellable = null;

            if (pid) {
                if (waitedToExit) {
                    terminatingDesktopPids.delete(pid);
                } else {
                    const exitedSubprocess = this.subprocess;
                    exitedSubprocess?.wait_async(null)
                    .catch(() => {})
                    .finally(() => terminatingDesktopPids.delete(pid));
                }
            }
        }
        return this.subprocess;
    }

    set_cwd(cwd) {
        this._launcher.set_cwd(cwd);
    }

    async readOutput(dataInputStream, cancellable) {
        let textDecoder = new TextDecoder();

        try {
            // Read line by line until EOF (a null line) or until cancelled
            while (true) {
                let output;

                try {
                    // eslint-disable-next-line no-await-in-loop
                    [output] = await dataInputStream.read_line_async(
                        GLib.PRIORITY_DEFAULT,
                        cancellable
                    );
                } catch (e) {
                    if (e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                        return;

                    console.error(e, `${this._processID}_Error`);

                    // A line that is not valid text is skipped; any other read
                    // error is not recoverable.
                    if (e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.INVALID_DATA))
                        continue;

                    return;
                }

                if (output === null || output === undefined)
                    return;

                // Depending on the finish function, the line is bytes or a string
                const line = typeof output === 'string'
                    ? output : textDecoder.decode(output);

                if (line.length)
                    console.log(`${this._processID}: ${line}`);
            }
        } finally {
            try {
                dataInputStream.close(null);
            } catch (_e) {
                // Ignore errors while closing an already closed pipe
            }
        }
    }

    _movePidToDingScope(pid) {
        const bus = Gio.DBus.session;

        const properties = [
            ['Description',
                new GLib.Variant('s', `${appID} All process`)],

            ['Slice',
                new GLib.Variant('s', `app-${appID}.slice`)],

            ['PIDs',
                new GLib.Variant('au', [pid])],

            ['CollectMode',
                new GLib.Variant('s', 'inactive-or-failed')],

            ['CPUAccounting',
                new GLib.Variant('b', true)],

            ['MemoryAccounting',
                new GLib.Variant('b', true)],

            ['TasksAccounting',
                new GLib.Variant('b', true)],
        ];

        const params = new GLib.Variant('(ssa(sv)a(sa(sv)))', [
            `app-${appID}-main-${pid}.scope`,
            'replace',
            properties,
            [],
        ]);

        // Asynchronous, so that GNOME Shell never blocks on systemd. The
        // request is still sent right after the spawn, as before.
        bus.call(
            'org.freedesktop.systemd1',
            '/org/freedesktop/systemd1',
            'org.freedesktop.systemd1.Manager',
            'StartTransientUnit',
            params,
            null,
            Gio.DBusCallFlags.NONE,
            -1,
            null,
            (connection, result) => {
                try {
                    connection.call_finish(result);
                } catch (e) {
                    console.error(`Failed to move ${appID} to its own slice & scope:`, e);
                }
            }
        );
    }

    /**
     * Queries whether the passed window belongs to the launched subprocess.
     *
     * @param {MetaWindow} window The window to check.
     */
    query_window_belongs_to(window) {
        if (!this.isWayland)
            return false;

        if (!this.process_running)
            return false;

        try {
            return this._waylandClient.owns_window(window);
        } catch (e) {
            return false;
        }
    }

    query_pid_of_program() {
        if (!this.process_running)
            return false;

        return this.subprocess.get_identifier();
    }

    show_in_window_list(window) {
        if (!this.isWayland || !this.process_running)
            return;

        if (typeof window.show_in_window_list === 'function')
            // New Gnome 49 API
            window.show_in_window_list();
        else
            this._waylandClient?.show_in_window_list(window);
    }

    hide_from_window_list(window) {
        if (!this.isWayland || !this.process_running)
            return;

        if (typeof window.hide_from_window_list === 'function')
            // New Gnome 49 API
            window.hide_from_window_list();
        else
            this._waylandClient?.hide_from_window_list(window);
    }
};

/**
 * This class implements the Dbus Services Provided for the extension
 */
var DingExtensionService = class {
    constructor(updateDesktopGeometryCB, setWidgetLayerRaisedCB) {
        this.geometryUpdate = updateDesktopGeometryCB;
        this.setWidgetLayerRaisedCB = setWidgetLayerRaisedCB;
        this.synthesizeHover = new SynthesizeHover();
        this._shellDragCursorActorRef = null;
    }

    disable() {
        this.setDragCursor('default');
        this.synthesizeHover.disable();
    }

    updateDesktopGeometry() {
        this.geometryUpdate();
    }

    showShellBackgroundMenu() {
        // Never pop up a menu and grab over the lock screen
        if (Main.sessionMode.isLocked)
            return;

        const [X, Y] = global.get_pointer().slice(0, 2);
        const rect = new Mtk.Rectangle({x: X, y: Y, width: 1, height: 1});
        const monitorIndex = global.display.get_monitor_index_for_rect(rect);
        const backgroundManager = Main.layoutManager._bgManagers[monitorIndex];

        const backgroundMenu =
            backgroundManager?.backgroundActor?._backgroundMenu;

        if (!backgroundMenu)
            return;

        Main.layoutManager.setDummyCursorGeometry(X, Y, 0, 0);
        backgroundMenu.open(BoxPointer.PopupAnimation.FULL);
    }

    setWidgetLayerRaised(raised) {
        this.setWidgetLayerRaisedCB?.(raised);
    }

    getDropTargetAppInfoDesktopFile([dropX, dropY]) {
        let droptarget = null;
        let actor = null;

        // Missing coordinates, or the caller's [0, 0] default, mean "at the
        // pointer". A single 0 coordinate is a valid monitor edge position.
        if (!Number.isFinite(dropX) || !Number.isFinite(dropY) ||
            (dropX === 0 && dropY === 0))
            [dropX, dropY] = global.get_pointer().slice(0, 2);

        actor =
            global
            .get_stage()
            .get_actor_at_pos(Clutter.PickMode.REACTIVE, dropX, dropY);

        let i = 0;
        let checkactor;

        while (actor && (i < 10)) {
            if (actor._delegate)
                checkactor = actor._delegate;
            else
                checkactor = actor;

            if (checkactor?.app?.appInfo?.get_filename()) {
                droptarget = checkactor.app.appInfo.get_filename();
                break;
            }

            if (checkactor?.location?.get_uri()) {
                droptarget = checkactor.location.get_uri();
                break;
            }

            i += 1;
            actor = actor.get_parent();
        }

        if (droptarget) {
            this.synthesizeHover.hoverOver(checkactor);
            return droptarget;
        } else {
            return 'null';
        }
    }

    setDragCursor(cursor) {
        const currentGrabActor = global.get_stage().get_grab_actor();
        const CursorType = Clutter.CursorType;
        let cursorType;

        switch (cursor) {
        case 'dndMoveCursor':
            cursorType = CursorType.MOVE;
            break;
        case 'dndCopyCursor':
            cursorType = CursorType.COPY;
            break;
        case 'dndNoDropCursor':
            cursorType = CursorType.NO_DROP;
            break;
        default:
            cursorType = CursorType.DEFAULT;
        }

        if (cursorType === CursorType.DEFAULT) {
            const ownedActor = this._shellDragCursorActorRef?.deref();
            this._shellDragCursorActorRef = null;

            // Mutter resets and destroys its drag actor when the grab ends.
            // Only reset our override while that same grab is still current;
            // never call methods on an actor retained from an earlier grab.
            if (currentGrabActor && currentGrabActor === ownedActor)
                currentGrabActor.set_cursor_type(cursorType);
            return;
        }

        // Workspace animations grab the persistent Shell stage. Never put a
        // drag cursor on that actor, or on another Shell modal grab: it can
        // outlive the drag and leave the cursor stuck across the desktop.
        if (!currentGrabActor || currentGrabActor === global.stage ||
            Main.modalCount > 0)
            return;

        this._shellDragCursorActorRef = new WeakRef(currentGrabActor);
        currentGrabActor.set_cursor_type(cursorType);
    }

    getShellGlobalCoordinates() {
        const x = global.get_pointer();

        return x;
    }
};

/** This class simulates a hover on the Dock so that the dock app items
 * can be visible and scroll automatically on drops.
 */
var SynthesizeHover = class {
    constructor() {
        this._hoveredActor = null;
        this._hoveredActorDestroyID = 0;
        this._hoverTimeoutID = 0;
    }

    disable() {
        this._cancelCurrentTimer();
        this._clearHoveredActor();
    }

    hoverOver(newactor) {
        // eslint-disable-next-line eqeqeq
        if (newactor == this._hoveredActor) {
            this._resetHoverTimer();

            return;
        }

        this._clearHoveredActor();
        this._cancelCurrentTimer();

        // Only St widgets can be hovered
        if (!(newactor instanceof St.Widget))
            return;

        this._hoveredActor = newactor;
        // The dock may destroy its items at any time; forget them then
        this._hoveredActorDestroyID = newactor.connect('destroy', () => {
            this._hoveredActorDestroyID = 0;
            this._hoveredActor = null;
            this._cancelCurrentTimer();
        });
        this._hoveredActor.sync_hover();
        this._setNewHoverTimer();
    }

    _clearHoveredActor() {
        const actor = this._hoveredActor;

        this._hoveredActor = null;

        if (!actor)
            return;

        if (this._hoveredActorDestroyID) {
            actor.disconnect(this._hoveredActorDestroyID);
            this._hoveredActorDestroyID = 0;
        }

        actor.set_hover(false);
    }

    _resetHoverTimer() {
        this._cancelCurrentTimer();
        this._setNewHoverTimer();
    }

    _cancelCurrentTimer() {
        if (this._hoverTimeoutID)
            GLib.source_remove(this._hoverTimeoutID);

        this._hoverTimeoutID = 0;
    }

    _setNewHoverTimer() {
        this._hoverTimeoutID =
            GLib.timeout_add(
                GLib.PRIORITY_DEFAULT,
                500,
                () => {
                    this._hoverTimeoutID = 0;
                    this._clearHoveredActor();

                    return false;
                }
            );
    }
};

/** This class sets global keyboard acclelerators for our application
 */
var ShortcutManager = class {
    constructor(dingManager) {
        // Define default keybindings with their corresponding action
        this.keyBindings = GlobalShortcuts;
        this._settings = dingManager.settings;
        this._remoteAction = dingManager.remoteDingActions;
        this._windowManager = Main.wm;
        this._enableShortcuts();
        this._monitorShortcuts();
    }

    disable() {
        this._settings.disconnect(this._monitorID);
        this._monitorID = 0;
        this._disableShortcuts();
    }

    _enableShortcuts() {
        for (let name in this.keyBindings)
            this._addKeyBinding(name);
    }

    _disableShortcuts() {
        for (let name in this.keyBindings)
            this._windowManager.removeKeybinding(name.toLowerCase());
    }

    _addKeyBinding(name) {
        try {
            Main.wm.addKeybinding(
                name.toLowerCase(),
                this._settings,
                Meta.KeyBindingFlags.IGNORE_AUTOREPEAT,
                Shell.ActionMode.NORMAL,
                () => {
                    this._activateRemoteAction(name);
                }
            );
        } catch (e) {
            console.error(e, `Error adding keybinding for ${name}`);
        }
    }

    _activateRemoteAction(action) {
        if (this._remoteAction &&
            (Main.layoutManager.monitors.length !== 0)
        ) {
            this._remoteAction.activate_action(
                action,
                null
            );
        }
    }

    _monitorShortcuts() {
        this._bindingValues = new Map();
        for (const actionName in this.keyBindings) {
            const key = actionName.toLowerCase();
            if (typeof this._settings.get_strv === 'function')
                this._bindingValues.set(key, this._settings.get_strv(key));
        }

        this._monitorID = this._settings.connect(
            'changed',
            (obj, key) => {
                for (const actionName in this.keyBindings) {
                    if (actionName.toLowerCase() === key) {
                        if (typeof this._settings.get_strv === 'function') {
                            const nextValue = this._settings.get_strv(key);
                            const prevValue = this._bindingValues.get(key);
                            if (Array.isArray(prevValue) &&
                                prevValue.length === nextValue.length &&
                                prevValue.every((v, i) => v === nextValue[i]))
                                break;
                            this._bindingValues.set(key, nextValue);
                        }
                        this._updatebinding(actionName);
                        break;
                    }
                }
            }
        );
    }

    _updatebinding(key) {
        this._windowManager.removeKeybinding(key.toLowerCase());
        this._addKeyBinding(key);
    }
};
