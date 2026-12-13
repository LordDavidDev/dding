/* ADW-DING: Desktop Icons New Generation for GNOME Shell
 *
 * Adw/Gtk4 Port Copyright (C) 2025, 2026 Sundeep Mediratta (smedius@gmail.com)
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

import {IconCreator} from '../dependencies/localFiles.js';
import {DesktopFolderUtils} from '../dependencies/localFiles.js';

import {Gio, GLib} from '../dependencies/gi.js';
import {_} from '../dependencies/gettext.js';

export {DesktopMonitor};

const DesktopMonitor = class extends DesktopFolderUtils {
    constructor(desktopManager) {
        super();
        this.desktopManager = desktopManager;
        this.desktopManager.layoutManager.setNamespace(this._desktopDir.get_uri());
        this.mainApp = desktopManager.mainApp;
        this.DesktopIconsUtil = desktopManager.DesktopIconsUtil;
        this.dbusManager = desktopManager.dbusManager;
        this.windowManager = desktopManager.windowManager;
        this.Prefs = desktopManager.Prefs;
        this.FileUtils = desktopManager.FileUtils;
        this.Enums = desktopManager.Enums;

        this._desktopFilesChanged = false;
        this._readingDesktopFiles = false;
        this._readInFlightPromise = null;
        this._fileList = [];
        this._forcedExit = false;
        this._writableByOthers = false;
        this._lastReadFailed = false;
        this._desktopDirUnavailable = false;
        this._mountAddedId = 0;
        this._mountRemovedId = 0;
        this._mountRemovedTimeoutIDs = new Set();

        this._updateWritableByOthers().catch(e => console.error(e));
        this._createDesktopChangeActions();
        this._monitorDesktopDirChanges();
        this._monitorDesktopChanges();
        this._monitorVolumes();
        this.DBusUtils = this.desktopManager.DBusUtils;

        this.DBusUtils.GtkVfsMetadata.connectSignalToProxy(
            'AttributeChanged',
            this._metadataChanged.bind(this)
        );

        this._updateFileList().catch(e => console.error(e));
    }

    _createDesktopChangeActions() {
        const changeDesktop = Gio.SimpleAction.new('changeDesktop', null);

        changeDesktop.connect('activate', () => {
            this.changeDesktop();
        });

        this.mainApp.add_action(changeDesktop);

        this.restoreDefaultDesktopAction =
            Gio.SimpleAction.new('restoreDefaultDesktop', null);

        this.restoreDefaultDesktopAction.connect('activate', () => {
            this.restoreDefaultDesktop();
        });

        this.mainApp.add_action(this.restoreDefaultDesktopAction);

        this.restoreDefaultDesktopAction
            .set_enabled(!this.isDefaultDesktop);
    }

    stopMonitoring() {
        this._forcedExit = true;

        if (this._monitorDesktopCancellable)
            this._monitorDesktopCancellable.cancel();

        if (this._desktopEnumerateCancellable)
            this._desktopEnumerateCancellable.cancel();

        if (this._volumeMonitor) {
            if (this._mountAddedId) {
                this._volumeMonitor.disconnect(this._mountAddedId);
                this._mountAddedId = 0;
            }
            if (this._mountRemovedId) {
                this._volumeMonitor.disconnect(this._mountRemovedId);
                this._mountRemovedId = 0;
            }
        }

        if (this._mountRemovedTimeoutIDs) {
            for (const sourceId of this._mountRemovedTimeoutIDs)
                GLib.source_remove(sourceId);
            this._mountRemovedTimeoutIDs.clear();
        }

        const vfsMetadata = this.DBusUtils?.GtkVfsMetadata;
        if (vfsMetadata) {
            if (typeof vfsMetadata.disconnectSignalFromProxy === 'function') {
                vfsMetadata.disconnectSignalFromProxy('AttributeChanged');
            } else {
                const signalId = vfsMetadata._connectSignalsIDs?.AttributeChanged;
                if (signalId && vfsMetadata._proxy) {
                    vfsMetadata._proxy.disconnectSignal(signalId);
                    delete vfsMetadata._connectSignalsIDs.AttributeChanged;
                }
                if (vfsMetadata._connectSignals)
                    delete vfsMetadata._connectSignals.AttributeChanged;
            }
        }

        super._stopMonitoring();
    }

    onDesktopFolderChanged(newDesktopDir) {
        const fileType =
            newDesktopDir.query_file_type(
                Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS,
                null
            );

        if (fileType === Gio.FileType.SYMBOLIC_LINK) {
            const header =  _('Desktop Folder Change Failed');
            const text = _('The new Desktop Folder is a Symbolic Link');

            this.dbusManager.doNotify(header, text);
            return;
        } else if (fileType !== Gio.FileType.DIRECTORY) {
            const header = _('Desktop Folder Change Failed');
            const text =
                _('The new Desktop Folder does not exist or is not a Folder!');

            this.dbusManager.doNotify(header, text);
            return;
        }

        if (newDesktopDir.get_path() ===
            this._desktopDir.get_path()
        )
            return;

        const header = _('Desktop Folder Changed');
        const text = _('Switching to new Desktop...');
        this.dbusManager.doNotify(header, text);

        this.desktopManager.discardPendingDropDestinations();
        this._desktopDir = newDesktopDir;
        this.desktopManager.layoutManager.setNamespace(newDesktopDir.get_uri());

        this.restoreDefaultDesktopAction
        .set_enabled(!this.isDefaultDesktop);

        this._updateWritableByOthers()
            .catch(e => console.error(e));

        this._desktops.forEach(d => d.unsetErrorState());
        this.desktopManager.onDesktopDirChanged?.();

        this._updateFileList().catch(e => console.error(e));

        this._monitorDesktopChanges();
    }

    async _updateWritableByOthers() {
        try {
            const info =
                await this._desktopDir.query_info_async(
                    Gio.FILE_ATTRIBUTE_UNIX_MODE,
                    Gio.FileQueryInfoFlags.NONE,
                    GLib.PRIORITY_LOW,
                    null
                );

            this.unixMode =
                info.get_attribute_uint32(Gio.FILE_ATTRIBUTE_UNIX_MODE);

            let writableByOthers =
                (this.unixMode & this.Enums.UnixPermissions.S_IWOTH) !== 0;

            if (writableByOthers !== this._writableByOthers) {
                this._writableByOthers = writableByOthers;

                if (this._writableByOthers) {
                    console.log('DDING: The desktop is writable by' +
                        ' others. Not allowing launching any desktop files.'
                    );
                }

                return true;
            } else {
                return false;
            }
        } catch (e) {
            if (e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND)) {
                this._writableByOthers = true;

                return true;
            }
            throw e;
        }
    }

    _monitorDesktopChanges() {
        const cancellable = new Gio.Cancellable();

        if (this._monitorDesktopCancellable)
            this._monitorDesktopCancellable.cancel();

        this._monitorDesktopCancellable = cancellable;

        this._monitorDesktopDir =
            this._desktopDir.monitor_directory(
                Gio.FileMonitorFlags.WATCH_MOVES,
                cancellable
            );

        this._monitorDesktopDir.set_rate_limit(1000);

        const monitorID = this._monitorDesktopDir.connect(
            'changed',
            (obj, file, otherFile, eventType) => {
                this._updateFileListIfChanged(file, otherFile, eventType)
                .catch(e => console.error(e));
            }
        );

        cancellable.connect(
            () => {
                this._monitorDesktopDir?.disconnect(monitorID);
                this._monitorDesktopDir?.cancel();
                this._monitorDesktopDir = null;
                if (this._monitorDesktopCancellable === cancellable)
                    this._monitorDesktopCancellable = null;
            }
        );
    }


    _monitorVolumes() {
        this._volumeMonitor = Gio.VolumeMonitor.get();

        this._mountAddedId = this._volumeMonitor.connect(
            'mount-added',
            () => {
                this.onMountAdded();
            }
        );

        this._mountRemovedId = this._volumeMonitor.connect(
            'mount-removed',
            () => {
                const sourceId = GLib.timeout_add(
                    GLib.PRIORITY_DEFAULT,
                    500,
                    () => {
                        this._mountRemovedTimeoutIDs.delete(sourceId);
                        if (!this._forcedExit)
                            this.onMountRemoved();
                        return GLib.SOURCE_REMOVE;
                    }
                );
                this._mountRemovedTimeoutIDs.add(sourceId);
            }
        );
    }


    async _updateFileListIfChanged(file, otherFile, eventType) {
        if (eventType === Gio.FileMonitorEvent.CHANGED) {
            // use only CHANGES_DONE_HINT
            return;
        }

        // The key starts like the name, even when that is not valid UTF-8.
        const basename = this.FileUtils.getFileNameKey(file);

        if (!this.Prefs.showHidden && (basename[0] === '.')) {
            // If the file is not visible, we don't need to refresh the desktop
            // Unless it is a hidden file being renamed to visible
            if (!otherFile ||
                (this.FileUtils.getFileNameKey(otherFile)[0] === '.'))
                return;
        }

        switch (eventType) {
        case Gio.FileMonitorEvent.ATTRIBUTE_CHANGED:
            /* The desktop is what changed, and not a file inside it */
            if (file.get_uri() === this._desktopDir.get_uri()) {
                if (await this._updateWritableByOthers()) {
                    try {
                        await this._updateFileList();
                    } catch (e) {
                        console.error(
                            e,
                            'Exception while updating desktop from' +
                            ` Directory Monitor attribute change: ${e.message}`
                        );
                    }
                }
                return;
            }
            break;
        }

        try {
            await this._updateFileList();
        } catch (e) {
            console.error(
                e,
                'Exception while updating desktop from Directory Monitor: ' +
                `${e.message}`
            );
        }
    }

    async _updateFileList() {
        if (this._forcedExit)
            return;

        if (this._readingDesktopFiles) {
            // Keep changes that arrive during a read or redraw pending.
            this._desktopFilesChanged = true;

            if (this._desktopEnumerateCancellable && !this._forceDraw) {
                this._desktopEnumerateCancellable.cancel();
                this._desktopEnumerateCancellable = null;
            }

            return;
        }

        this._readingDesktopFiles = true;

        try {
            this._forceDraw = false;
            this._lastDesktopUpdateRequest = GLib.get_monotonic_time();
            let fileList;
            // Retry quickly after changes, but back off while reads keep
            // failing.
            let retryDelay = 500;

            while (true) {
                this._desktopFilesChanged = false;
                try {
                    // eslint-disable-next-line no-await-in-loop
                    fileList = await this._runSerializedRead();
                } catch (e) {
                    if (e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND)) {
                        this._desktopDirUnavailable = true;
                        fileList = [];
                        break;
                    }

                    throw e;
                }

                if (this._forcedExit) {
                    if (fileList)
                        this._destroyDiscardedFileItems(fileList);
                    return;
                }

                if (fileList !== null) {
                    if (!this._desktopFilesChanged)
                        break;

                    if (this._forceDraw) {
                        this._fileList = fileList;
                        // eslint-disable-next-line no-await-in-loop
                        await this.desktopManager.refreshDesktop();
                        this._lastDesktopUpdateRequest = GLib.get_monotonic_time();
                    } else {
                        this._destroyDiscardedFileItems(fileList);
                    }
                }

                if (fileList === null && this._lastReadFailed)
                    retryDelay = Math.min(retryDelay * 2, 30000);
                else
                    retryDelay = 500;

                // eslint-disable-next-line no-await-in-loop
                await this.DesktopIconsUtil.waitDelayMs(retryDelay);
                if (this._forcedExit)
                    return;

                if (
                    (GLib.get_monotonic_time() - this._lastDesktopUpdateRequest) >
                    1000000
                )
                    this._forceDraw = true;
                else
                    this._forceDraw = false;
            }

            if (this._forcedExit) {
                if (fileList)
                    this._destroyDiscardedFileItems(fileList);
                return;
            }

            this._forceDraw = false;
            this._fileList = fileList;
            await this.desktopManager.refreshDesktop();
        } finally {
            // Always release the reader, otherwise every later change would
            // be ignored. A forced exit keeps it held, so nothing reads the
            // folder after monitoring stopped.
            if (!this._forcedExit)
                this._readingDesktopFiles = false;
        }

        if (this._desktopFilesChanged && !this._forcedExit)
            await this._updateFileList();
    }

    async _runSerializedRead() {
        while (this._readInFlightPromise) {
            // eslint-disable-next-line no-await-in-loop
            await this._readInFlightPromise;
        }

        if (this._forcedExit)
            return null;

        let resolveRead;
        const readPromise = new Promise(resolve => {
            resolveRead = resolve;
        });
        this._readInFlightPromise = readPromise;

        try {
            return await this._doReadAsync();
        } finally {
            if (this._readInFlightPromise === readPromise)
                this._readInFlightPromise = null;
            resolveRead();
        }
    }

    _destroyDiscardedFileItems(fileList) {
        for (const fileItem of fileList)
            fileItem.onDestroy();

        fileList.length = 0;
    }

    async _doReadAsync() {
        if (this._forcedExit)
            return null;

        if (this._desktopEnumerateCancellable)
            this._desktopEnumerateCancellable.cancel();


        const cancellable = new Gio.Cancellable();
        this._desktopEnumerateCancellable = cancellable;
        const fileList = [];
        this._lastReadFailed = false;

        if (typeof this._desktopDir?.query_file_type === 'function' &&
            Gio.FileQueryInfoFlags && Gio.FileType) {
            const dirType = this._desktopDir.query_file_type(
                Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS,
                null
            );
            this._desktopDirUnavailable = dirType !== Gio.FileType.DIRECTORY;
        } else {
            this._desktopDirUnavailable = false;
        }

        try {
            const extraFoldersItems =
                this.DesktopIconsUtil.getExtraFolders().map(
                    async ([newFolder, fileTypeEnum]) => {
                        try {
                            const newFolderInfo =
                                await newFolder.query_info_async(
                                    this.Enums.DEFAULT_ATTRIBUTES,
                                    Gio.FileQueryInfoFlags.NONE,
                                    GLib.PRIORITY_DEFAULT,
                                    cancellable
                                );

                            fileList.push(
                                new IconCreator(
                                    this.desktopManager,
                                    newFolder,
                                    newFolderInfo,
                                    fileTypeEnum,
                                    null
                                )
                            );
                        } catch (e) {
                            if (e.matches?.(
                                Gio.IOErrorEnum,
                                Gio.IOErrorEnum.CANCELLED)
                            )
                                throw e;

                            console.error(e,
                                `Failed with ${e.message} while adding` +
                                ` extra folder ${newFolder.get_uri()}`
                            );
                        }
                    }
                );

            const getLocalFilesInfos =
                async () => {
                    // The enumerator makes each child from its raw name, so
                    // names that GJS cannot convert to strings work too.
                    const children =
                        await this.FileUtils.enumerateDirOrEmpty(
                            this._desktopDir,
                            cancellable,
                            GLib.PRIORITY_DEFAULT,
                            this.Enums.DEFAULT_ATTRIBUTES,
                            {withChildren: true}
                        );

                    children?.forEach(([info, child]) => {
                        let fileItem;
                        try {
                            fileItem =
                                new IconCreator(
                                    this.desktopManager,
                                    child,
                                    info,
                                    this.Enums.FileType.NONE,
                                    null
                                );
                        } catch (e) {
                            // One broken file must not abort the whole read.
                            console.error(e,
                                'Failed to create desktop icon for ' +
                                `${info.get_display_name()}: ${e.message}`
                            );
                            return;
                        }

                        if (fileItem.isHidden && !this.Prefs.showHidden) {
                            /* if there are hidden files in the desktop and the
                            user doesn't want to show them, remove the
                            coordinates. This ensures that if the user enables
                            showing them, they won't fight with other icons
                            for the same place
                            */
                            if (fileItem.savedCoordinates) {
                                // only overwrite them if needed
                                fileItem.savedCoordinates = null;
                            }
                            fileItem.onDestroy();
                            return;
                        }

                        fileItem.savedCoordinates =
                            fileItem.savedCoordinates ?? null;

                        fileItem.dropCoordinates =
                            fileItem.dropCoordinates ?? null;

                        if (fileItem.savedCoordinates === null ||
                            fileItem.dropCoordinates === null
                        ) {
                            const basename =
                                this.FileUtils.getFileNameKey(fileItem.file);
                            this._checkBasenameInPending(fileItem, basename);
                        }

                        fileList.push(fileItem);
                    });
                };

            const mountsItems =
                this.DesktopIconsUtil.getMounts(this._volumeMonitor).map(
                    async ([newFolder, fileTypeEnum, gioMount]) => {
                        try {
                            const newFolderInfo =
                                await newFolder.query_info_async(
                                    this.Enums.DEFAULT_ATTRIBUTES,
                                    Gio.FileQueryInfoFlags.NONE,
                                    GLib.PRIORITY_DEFAULT,
                                    cancellable
                                );

                            fileList.push(
                                new IconCreator(
                                    this.desktopManager,
                                    newFolder,
                                    newFolderInfo,
                                    fileTypeEnum,
                                    gioMount
                                )
                            );
                        } catch (e) {
                            if (e.matches?.(
                                Gio.IOErrorEnum,
                                Gio.IOErrorEnum.CANCELLED)
                            )
                                throw e;

                            console.error(e,
                                `Failed with ${e.message} while ` +
                                `adding volume ${newFolder}`
                            );
                        }
                    });

            await Promise.all(
                [
                    getLocalFilesInfos(),
                    ...extraFoldersItems,
                    ...mountsItems,
                ]
            );

            if (this._forcedExit ||
                (this._desktopFilesChanged && !this._forceDraw) ||
                cancellable.is_cancelled()) {
                this._destroyDiscardedFileItems(fileList);
                return null;
            }

            return fileList;
        } catch (e) {
            if (!e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED)) {
                this._lastReadFailed = true;
                console.error(e,
                    'Failed to read contents of' +
                    `${this._desktopDir.get_path()}`
                );
            }

            this._destroyDiscardedFileItems(fileList);
            return null;
        } finally {
            if (cancellable === this._desktopEnumerateCancellable)
                this._desktopEnumerateCancellable = null;
        }
    }

    _checkBasenameInPending(fileItem, basename) {
        if (basename in this._positionsForExistingFiles) {
            fileItem.pendingPlacementReason = 'recovered';

            if (fileItem.savedCoordinates === null) {
                fileItem.savedCoordinates =
                    this._positionsForExistingFiles[basename];
            }

            delete this._positionsForExistingFiles[basename];
            return;
        }

        if (basename in this._positionsForNewFiles) {
            // This file was created by the current drop. Copies and symbolic
            // links can expose desktop-position metadata from their source;
            // discard it so the current drop position takes precedence.
            fileItem.forgetSavedCoordinates();
            fileItem.dropCoordinates = this._positionsForNewFiles[basename];
            fileItem.pendingPlacementReason = 'user-drop';
            delete this._positionsForNewFiles[basename];
            return;
        }

        const basenameBeforeCopySuffix = this.DesktopIconsUtil
            .getBasenameBeforeCopySuffix(basename);
        if (basenameBeforeCopySuffix === null)
            return;

        const expectedCopyName = Object.keys(this._positionsForNewFiles)
            .find(fileName => fileName.endsWith('COPYEXPECTED') &&
                fileName.startsWith(basenameBeforeCopySuffix));
        if (expectedCopyName === undefined)
            return;

        fileItem.forgetSavedCoordinates();
        fileItem.dropCoordinates =
            this._positionsForNewFiles[expectedCopyName];
        fileItem.pendingPlacementReason = 'user-drop';
        delete this._positionsForNewFiles[expectedCopyName];
    }

    _metadataChanged(proxy, nameOwner, args) {
        if (this._forcedExit)
            return;

        const filepath = GLib.build_filenamev([GLib.get_home_dir(), args[1]]);

        if (this._desktopDir.get_path() === GLib.path_get_dirname(filepath)) {
            for (let fileItem of this._fileList) {
                if (fileItem.path === filepath) {
                    fileItem.updatedMetadata();
                    break;
                }
            }
        }
    }

    onMountAdded() {
        this._updateFileList().catch(e => {
            console.log(
                'Exception while updating Desktop after a' +
                ` mount was added: ${e.message}\n${e.stack}`
            );
        });
    }

    onMountRemoved() {
        this._updateFileList().catch(e => {
            console.log(
                'Exception while updating Desktop after a ' +
                `mount was removed: ${e.message}\n${e.stack}`
            );
        });
    }

    fileExistsOnDesktop(searchName) {
        const listOfFileNamesOnDesktop = this._fileList.map(f => f.fileName);

        if (listOfFileNamesOnDesktop.includes(searchName))
            return true;
        else
            return false;
    }

    getDesktopUniqueFileName(fileName) {
        let i = 0;
        let newName = fileName;

        while (this.fileExistsOnDesktop(newName)) {
            i += 1;
            newName = this.FileUtils.collisionName(fileName, i);
        }
        return newName;
    }

    async getFileList() {
        while (this._readInFlightPromise) {
            // eslint-disable-next-line no-await-in-loop
            await this._readInFlightPromise;
        }

        if (this._forcedExit)
            return null;

        let resolveRead;
        const readPromise = new Promise(resolve => {
            resolveRead = resolve;
        });
        this._readInFlightPromise = readPromise;

        let fileList = null;
        try {
            fileList = await this._doReadAsync();

            if (this._forcedExit) {
                if (fileList)
                    this._destroyDiscardedFileItems?.(fileList);
                return null;
            }

            if (fileList !== null)
                this._fileList = fileList;

            return fileList;
        } finally {
            if (this._readInFlightPromise === readPromise)
                this._readInFlightPromise = null;
            resolveRead();
        }
    }

    async reLoadFileList() {
        await this._updateFileList().catch(e => logError(e));
    }

    get fileList() {
        return this._fileList;
    }

    get _desktops() {
        return this.windowManager.desktops;
    }

    get _positionsForExistingFiles() {
        return this.desktopManager.positionsForExistingFiles;
    }

    get _positionsForNewFiles() {
        return this.desktopManager.positionsForNewFiles;
    }

    get desktopDir() {
        return this._desktopDir;
    }

    get desktopDirUnavailable() {
        return Boolean(this._desktopDirUnavailable);
    }
};
