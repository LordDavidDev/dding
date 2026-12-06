/* DING: Desktop Icons New Generation for GNOME Shell
 *
 * Gtk4 Port Copyright (C) 2023 Sundeep Mediratta (smedius@gmail.com)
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
import {Gdk, Gio, GLib, DesktopAppInfo} from '../dependencies/gi.js';
import {_} from '../dependencies/gettext.js';

export {GnomeShellDrag};

const GnomeShellDrag = class {
    constructor(desktopManager) {
        this._DBusUtils = desktopManager.DBusUtils;
        this._destroyed = false;
        this._ownsShellCursor = false;
        this._lastAppliedCursor = null;
        this._lastPollCoordinates = null;
        this._lastEvaluatedTarget = undefined;

        if (!this._DBusUtils.RemoteExtensionControl.isAvailable)
            return;

        this._desktopManager = desktopManager;
        this._dragManager = desktopManager.dragManager;
        this._dragItem = this._dragManager.dragItem;
        this._DesktopIconsUtil = desktopManager.DesktopIconsUtil;
        this._Enums = desktopManager.Enums;
        this._Prefs = desktopManager.Prefs;
        this._selectedFiles = desktopManager.getCurrentSelection();
        this._selectedFilesURI = desktopManager.getCurrentSelectionAsUri();
        // Special items (Home, Trash, drives) only move on the desktop, as
        // with DragManager's source actions, so the shell must not copy,
        // move or trash them. Opening them with a dock app stays allowed.
        // File operations take the ordinary files of a mixed selection.
        this._selectedOrdinaryFilesURI = (this._selectedFiles ?? [])
            .filter(fileItem => !fileItem.isSpecial)
            .map(fileItem => fileItem.uri);
        this._selectionHasOnlySpecialItems =
            !!this._selectedFiles?.length &&
            !this._selectedOrdinaryFilesURI.length;
        this._dockSpringOpenFile = null;
        this._currentDesktopFileAppPath = null;
        this._dockSpringOpenTime = GLib.get_monotonic_time();
        this._dockSpringOpenComplete = false;
        this._startMonitoringDockUriNavigation();
    }

    destroy() {
        if (this._destroyed)
            return;

        this._destroyed = true;
        this._stopMonitoringDockUriNavigation();
        this._releaseShellDropCursor();
    }

    _startMonitoringDockUriNavigation() {
        // The timer callback is synchronous so that its return value is
        // honoured. Each poll runs asynchronously, and polls never overlap.
        this._dockUriPollInProgress = false;
        this._dockUriSpringTimerID = GLib.timeout_add(
            GLib.PRIORITY_DEFAULT,
            this._Enums.DND_SHELL_HOVER_POLL,
            () => {
                if (this._destroyed) {
                    this._dockUriSpringTimerID = 0;
                    return GLib.SOURCE_REMOVE;
                }

                // Failsafe kill the timer if going on for too long,
                // default 30 seconds
                if (!this._dragItem ||
                    (GLib.get_monotonic_time() - this._dockSpringOpenTime) >
                    this._Enums.DND_SHELL_HOVER_POLL * 150000
                ) {
                    this._dockUriSpringTimerID = 0;
                    this._clearDockTargetState();
                    this._releaseShellDropCursor();
                    return GLib.SOURCE_REMOVE;
                }

                if (!this._dockUriPollInProgress) {
                    this._dockUriPollInProgress = true;
                    this._dockUriSpringTimerFunction()
                    .catch(e => console.error(e))
                    .finally(() => {
                        this._dockUriPollInProgress = false;
                    });
                }

                return GLib.SOURCE_CONTINUE;
            }
        );
    }

    _clearDockTargetState() {
        this._currentDesktopFileAppPath = null;
        this._dockSpringOpenFile = null;
        this._dockSpringOpenComplete = false;
        this._lastPollCoordinates = null;
        this._lastEvaluatedTarget = undefined;
    }

    get _isMonitoringDockUri() {
        return !this._destroyed && this._dockUriSpringTimerID !== 0;
    }

    async _lookOffLeftEdgeForDrop(shellDropCoordinates) {
        let shellDropTarget = null;

        // look upto 50 pixels away for a drop target,
        // off the drag cursor to the left, increment 10
        for (let i = 0; i <= 50; i += 10) {
            const leftEdge = [...shellDropCoordinates];
            leftEdge[0] -= i;

            shellDropTarget =
            // eslint-disable-next-line no-await-in-loop
                await this._DBusUtils.RemoteExtensionControl
                    .getDropTargetAppInfoDesktopFile(leftEdge)
                    .catch(e => console.error(e));

            if (shellDropTarget === 'null')
                shellDropTarget = null;

            if (!this._isMonitoringDockUri)
                return;

            if (shellDropTarget)
                break;
        }

        if (!this._isMonitoringDockUri)
            return;

        const targetChanged =
            this._currentDesktopFileAppPath !== shellDropTarget;
        this._currentDesktopFileAppPath = shellDropTarget;
        if (targetChanged || this._lastEvaluatedTarget !== shellDropTarget)
            this._setShellDropCursor();
    }

    async _dockUriSpringTimerFunction() {
        const shellDropCoordinates =
            await this._DBusUtils.RemoteExtensionControl
                .getDropTargetCoordinates()
                .catch(e => console.error(e));

        if (!this._isMonitoringDockUri)
            return;

        const coordsUnchanged =
            Array.isArray(shellDropCoordinates) &&
            Array.isArray(this._lastPollCoordinates) &&
            shellDropCoordinates[0] === this._lastPollCoordinates[0] &&
            shellDropCoordinates[1] === this._lastPollCoordinates[1];

        if (shellDropCoordinates) {
            if (!coordsUnchanged) {
                this._lastPollCoordinates = [...shellDropCoordinates];
                await this._lookOffLeftEdgeForDrop(shellDropCoordinates);
            }
        } else {
            this._lastPollCoordinates = null;
            this._currentDesktopFileAppPath = null;
            this._setShellDropCursor();
        }

        if (!this._isMonitoringDockUri)
            return;

        if (!this._currentDesktopFileAppPath ||
            !(this._currentDesktopFileAppPath.endsWith('Nautilus.desktop') ||
            this._isFileOrRemoteTarget(this._currentDesktopFileAppPath))
        ) {
            // Left the URI before it opened, restart hover timing on return
            if (!this._dockSpringOpenComplete)
                this._dockSpringOpenFile = null;

            return;
        }


        // On a URI, start hover timing and reset timer
        if (!this._dockSpringOpenFile) {
            this._dockSpringOpenFile = this._currentDesktopFileAppPath;
            this._dockSpringOpenTime = GLib.get_monotonic_time();
            return;
        }

        // Open the URI, got here after hover timing started
        if (this._dockSpringOpenFile === this._currentDesktopFileAppPath &&
            !this._dockSpringOpenComplete &&
            ((GLib.get_monotonic_time() - this._dockSpringOpenTime) >
            this._Enums.DND_HOVER_TIMEOUT * 1000)
        ) {
            const context = Gdk.Display.get_default().get_app_launch_context();
            context.set_timestamp(Gdk.CURRENT_TIME);
            let uri;

            try {
                if (this._dockSpringOpenFile.endsWith('Nautilus.desktop'))
                    uri = this._desktopDir.get_uri();
                else
                    uri = this._dockSpringOpenFile;

                if (this._Prefs.openFolderOnDndHover)
                    Gio.AppInfo.launch_default_for_uri(uri, context);

                this._dockSpringOpenComplete = true;
            } catch (e) {
                console.error(
                    e, `Error opening ${uri} in GNOME Files: ${e.message}`
                );
            }
            return;
        }

        // URI is the same, window is opened or hover timing, do nothing
        if (this._dockSpringOpenFile === this._currentDesktopFileAppPath)
            return;

        // URI changed, restart hover timing for the new URI
        this._dockSpringOpenFile = this._currentDesktopFileAppPath;
        this._dockSpringOpenTime = GLib.get_monotonic_time();
        this._dockSpringOpenComplete = false;
    }

    _stopMonitoringDockUriNavigation() {
        const timerID = this._dockUriSpringTimerID;
        this._dockUriSpringTimerID = 0;
        this._currentDesktopFileAppPath = null;
        this._lastPollCoordinates = null;
        this._lastEvaluatedTarget = undefined;

        if (timerID)
            GLib.Source.remove(timerID);
    }

    _setShellDropCursor(cursor = null) {
        if (!this._DBusUtils.RemoteExtensionControl.isAvailable)
            return;

        if (cursor) {
            if (cursor === this._Enums.ShellDropCursor.DEFAULT)
                this._releaseShellDropCursor();
            else
                this._applyShellDropCursor(cursor);

            return;
        }

        const target = this._currentDesktopFileAppPath;
        if (target === this._lastEvaluatedTarget)
            return;
        this._lastEvaluatedTarget = target;

        if (!target) {
            this._releaseShellDropCursor();

            return;
        }

        if (this._selectionHasOnlySpecialItems &&
            this._isFileOperationTarget(target)
        ) {
            this._applyShellDropCursor(this._Enums.ShellDropCursor.NODROP);

            return;
        }

        try {
            if (target.endsWith('.desktop')) {
                if (!this._selectedFiles?.length) {
                    this._applyShellDropCursor(
                        this._Enums.ShellDropCursor.NODROP
                    );
                    return;
                }

                const desktopFile =
                    DesktopAppInfo.new_from_filename(
                        GLib.build_filenamev([target])
                    );

                if (!desktopFile) {
                    console.log(
                        'Could not parse desktopFile as a desktop file,' +
                        ' cannot set shell cursor'
                    );

                    this._applyShellDropCursor(
                        this._Enums.ShellDropCursor.NODROP
                    );

                    return;
                }

                let object =
                    this._DesktopIconsUtil
                    .checkAppOpensFileType(
                        desktopFile,
                        null,
                        this._selectedFiles[0].attributeContentType
                    );

                if (object.canopenFile) {
                    this._applyShellDropCursor(
                        this._Enums.ShellDropCursor.COPY
                    );

                    return;
                } else if (
                    target.endsWith('Nautilus.desktop') &&
                    this._Prefs.openFolderOnDndHover
                ) {
                    this._applyShellDropCursor(
                        this._Enums.ShellDropCursor.MOVE
                    );

                    return;
                } else {
                    this._applyShellDropCursor(
                        this._Enums.ShellDropCursor.NODROP
                    );
                    return;
                }
            } else if (this._isFileOperationTarget(target)) {
                this._applyShellDropCursor(
                    this._Enums.ShellDropCursor.MOVE
                );

                return;
            } else {
                this._applyShellDropCursor(
                    this._Enums.ShellDropCursor.NODROP
                );

                return;
            }
        } catch (e) {
            console.error(e,
                'Error reading desktop file. Cannot set shell Cursor'
            );
        }

        this._applyShellDropCursor(this._Enums.ShellDropCursor.NODROP);
    }

    _applyShellDropCursor(cursor) {
        if (this._ownsShellCursor && this._lastAppliedCursor === cursor)
            return;

        this._DBusUtils.RemoteExtensionControl.setDragCursor(cursor);
        this._ownsShellCursor = true;
        this._lastAppliedCursor = cursor;
    }

    _releaseShellDropCursor() {
        if (!this._ownsShellCursor)
            return;

        this._DBusUtils.RemoteExtensionControl.setDragCursor(
            this._Enums.ShellDropCursor.DEFAULT
        );
        this._ownsShellCursor = false;
        this._lastAppliedCursor = null;
    }

    completeGnomeShellDrop() {
        const shellDropTarget = this._currentDesktopFileAppPath;

        if (this._destroyed || !shellDropTarget)
            return false;

        if (this._selectionHasOnlySpecialItems &&
            this._isFileOperationTarget(shellDropTarget))
            return false;

        if (shellDropTarget.endsWith('.desktop')) {
            if (!this._selectedFiles?.length || !this._selectedFilesURI?.length)
                return false;

            try {
                const desktopFile =
                    DesktopAppInfo
                    .new_from_filename(
                        GLib.build_filenamev([shellDropTarget])
                    );

                if (!desktopFile) {
                    console.log('Could not parse desktopFile as desktop file');

                    return false;
                }

                const object =
                    this._DesktopIconsUtil
                    .checkAppOpensFileType(
                        desktopFile,
                        null,
                        this._selectedFiles[0].attributeContentType
                    );

                if (object.canopenFile) {
                    const context =
                        Gdk.Display.get_default().get_app_launch_context();

                    context.set_timestamp(Gdk.CURRENT_TIME);

                    desktopFile.launch_uris_as_manager(
                        this._selectedFilesURI,
                        context,
                        GLib.SpawnFlags.SEARCH_PATH,
                        null,
                        null
                    );

                    this._setShellDropCursor(
                        this._Enums.ShellDropCursor.DEFAULT
                    );
                    return true;
                } else {
                    this._showAppCannotOpenError(object.Appname);

                    return false;
                }
            } catch (e) {
                console.error(e,
                    'Error reading desktop file. Cannot launch application.'
                );

                return false;
            }
        }

        if (this._isTrashTarget(shellDropTarget)) {
            this._desktopManager.mainApp.activate_action('movetotrash', null);
            this._setShellDropCursor(this._Enums.ShellDropCursor.DEFAULT);

            return true;
        }

        if (this._isFileOrRemoteTarget(shellDropTarget)) {
            void this._desktopManager.dropOperations.copyOrMoveUris(
                this._selectedOrdinaryFilesURI,
                shellDropTarget,
                {},
                {}
            )
            .catch(e => console.error(e));
            this._setShellDropCursor(this._Enums.ShellDropCursor.DEFAULT);

            return true;
        }

        return false;
    }

    _isTrashTarget(target) {
        return typeof target === 'string' && target.startsWith('trash://');
    }

    _isFileOrRemoteTarget(target) {
        return typeof target === 'string' &&
            (target.startsWith('file://') || target.startsWith('davs://'));
    }

    // Targets that copy, move or trash the dropped files, not open them
    _isFileOperationTarget(target) {
        return this._isTrashTarget(target) ||
            this._isFileOrRemoteTarget(target);
    }

    _showAppCannotOpenError(Appname) {
        const timeout = 3000; // In ms

        this._desktopManager.showError(
            _('Could not open File'),
            _('$appName$ can not open files of this Type!')
            .replace('$appName$', Appname),
            null,
            timeout
        );

        return false;
    }

    get _desktopDir() {
        return this._desktopManager.desktopDir;
    }
};
