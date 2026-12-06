/* DING: Desktop Icons New Generation for GNOME Shell
 *
 * Adw-DING Copyright (C) 2022, 2025, 2026 Sundeep Mediratta (smedius@gmail.com)
 * Based on code original (C) Carlos Soriano and (c) Sergio Costas
 * SwitcherooControl code based on code original from Marsch84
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

import {Gtk, Gdk, Gio, GLib} from '../dependencies/gi.js';
import {DesktopIconItem} from '../dependencies/localFiles.js';

import {_} from '../dependencies/gettext.js';

export {FileItemIcon};

let currentUserUid = null;
try {
    currentUserUid = new Gio.Credentials().get_unix_user();
} catch (e) {
    console.log(`desktop-icons: Could not read the current user id: ${e}`);
}

// GLib has no getgid(). The first "Gid:" value of this process is the real
// group id, the primary group of the user.
let currentUserGid = null;
try {
    const [, status] = GLib.file_get_contents('/proc/self/status');
    const gid = new TextDecoder().decode(status).match(/^Gid:\s*(\d+)/m);
    if (gid)
        currentUserGid = Number(gid[1]);
} catch (e) {
    console.log(`desktop-icons: Could not read the current group id: ${e}`);
}

const FileItemIcon = class extends DesktopIconItem {
    constructor(desktopManager, file, fileInfo, fileTypeEnum, gioMount) {
        super(desktopManager, fileTypeEnum);
        this.DBusUtils = desktopManager.DBusUtils;
        this._fileInfo = fileInfo;
        this._gioMount = gioMount;
        this._file = file;
        this.isStackTop = false;
        this.stackUnique = false;
        // _reloadIconCancellable owns the full metadata refresh pipeline;
        // _updateIconCancellable owns the low-level icon rendering pass.
        this._reloadIconCancellable = null;
        this._encryptionCancellable = null;
        this._allowLaunchingCancellable = null;
        this._setMetadataTrustedCancellable = null;
        this._queryFileInfoCancellable = null;

        /* Set the metadata */
        this._updateMetadataFromFileInfo(fileInfo);
        if (this.Prefs.showLinkEmblem) {
            this._setEncryptionStatus().catch(e => {
                if (!this._isCancellationError(e))
                    console.error(e, `Error setting encryption status: ${e.message}`);
            });
        }
    }

    /** *********************
     * Destroyers *
     ***********************/

    _destroy() {
        this._destroying = true;

        if (this._reloadIconCancellable)
            this._reloadIconCancellable.cancel();
        this._reloadIconCancellable = null;

        if (this._queryFileInfoCancellable)
            this._queryFileInfoCancellable.cancel();
        this._queryFileInfoCancellable = null;

        if (this._allowLaunchingCancellable)
            this._allowLaunchingCancellable.cancel();
        this._allowLaunchingCancellable = null;

        /* Metadata */
        if (this._setMetadataTrustedCancellable)
            this._setMetadataTrustedCancellable.cancel();
        this._setMetadataTrustedCancellable = null;

        if (this._encryptionCancellable)
            this._encryptionCancellable.cancel();
        this._encryptionCancellable = null;

        super._destroy();
    }

    /** *********************
     * Creators *
     ***********************/

    _getVisibleName() {
        return this._fileInfo.get_display_name();
    }

    _onIconActorCreated() {
        this._updateName();
    }

    _setFileName(text) {
        this._setLabelName(text);
    }

    _setAccesibilityName() {
        if (!this.container)
            return;

        const visibleName = this._getVisibleName();
        const folderName = _('Folder');
        const fileName = _('File');

        if (this._isDirectory) {
            /** TRANSLATORS: when using a screen reader, this is the text
             *  read when a folder is selected. Example: if a folder named
             * "things" is selected, it will say "things Folder" */
            this.container.update_property(
                [Gtk.AccessibleProperty.LABEL],
                [`${visibleName} ${folderName}`]
            );
        } else {
            /** TRANSLATORS: when using a screen reader, this is the text
             * read when a normal file is selected. Example: if a file
             * named "my_picture.jpg" is selected, it will say
             * "my_picture.jpg File" */
            this.container.update_property(
                [Gtk.AccessibleProperty.LABEL],
                [`${visibleName} ${fileName}`]
            );
        }
    }

    _queryFileInfoForRefresh(cancellable) {
        return this._file.query_info_async(
            this.Enums.DEFAULT_ATTRIBUTES,
            Gio.FileQueryInfoFlags.NONE,
            GLib.PRIORITY_DEFAULT,
            cancellable
        );
    }

    async _refreshMetadataAsync(cancellable) {
        if (!this._file)
            return false;

        if (!cancellable)
            cancellable = new Gio.Cancellable();

        if (this._queryFileInfoCancellable)
            this._queryFileInfoCancellable.cancel();

        this._queryFileInfoCancellable = cancellable;

        try {
            const newFileInfo =
                await this._queryFileInfoForRefresh(cancellable);

            if (!newFileInfo || cancellable.is_cancelled())
                return false;

            this._updateMetadataFromFileInfo(newFileInfo);

            if (this.Prefs.showLinkEmblem) {
                // The outer reload path owns the final redraw, so keep the
                // encryption helper from triggering a nested icon update here.
                await this._setEncryptionStatus(cancellable, false, true);
            } else {
                this._isEncrypted = undefined;
            }

            if (cancellable.is_cancelled() ||
                !this._icon ||
                !this._label)
                return false;

            this._updateName();
            return true;
        } finally {
            if (this._queryFileInfoCancellable === cancellable)
                this._queryFileInfoCancellable = null;
        }
    }

    _updateMetadataFromFileInfo(fileInfo) {
        this._fileInfo = fileInfo;

        this._displayName = this._getVisibleName();

        this._attributeCanExecute = fileInfo.get_attribute_boolean(
            Gio.FILE_ATTRIBUTE_ACCESS_CAN_EXECUTE
        );
        this._execLine = this._attributeCanExecute ? this.path : null;

        this._unixmode = fileInfo.get_attribute_uint32(
            Gio.FILE_ATTRIBUTE_UNIX_MODE
        );

        this._writableByOthers =
            (this._unixmode & this.Enums.UnixPermissions.S_IWOTH) !== 0;

        // Launchers must belong to the user (or root). Without the uid
        // attribute keep the previous behaviour and do not refuse.
        if (currentUserUid !== null &&
            fileInfo.has_attribute(Gio.FILE_ATTRIBUTE_UNIX_UID)) {
            const uid =
                fileInfo.get_attribute_uint32(Gio.FILE_ATTRIBUTE_UNIX_UID);

            this._ownedByUserOrRoot = uid === currentUserUid || uid === 0;
        } else {
            this._ownedByUserOrRoot = true;
        }

        // A launcher writable by its group is only accepted when that group
        // is the primary group of the user, as on user private group
        // systems, where DING used to create launchers with mode 0764.
        // Without the gid keep the previous behaviour and do not refuse.
        if (currentUserGid !== null &&
            fileInfo.has_attribute(Gio.FILE_ATTRIBUTE_UNIX_GID)) {
            const gid =
                fileInfo.get_attribute_uint32(Gio.FILE_ATTRIBUTE_UNIX_GID);

            this._writableByOtherGroup =
                (this._unixmode & this.Enums.UnixPermissions.S_IWGRP) !== 0 &&
                gid !== currentUserGid;
        } else {
            this._writableByOtherGroup = false;
        }

        this._attributeContentType = fileInfo.get_content_type();
        this._fileType = fileInfo.get_file_type();
        this._isDirectory = this._fileType === Gio.FileType.DIRECTORY;
        this._isSpecial = this._fileTypeEnum !== this.Enums.FileType.NONE;

        this._isHidden =
            fileInfo.get_attribute_boolean(
                Gio.FILE_ATTRIBUTE_STANDARD_IS_HIDDEN) ||
            fileInfo.get_attribute_boolean(
                Gio.FILE_ATTRIBUTE_STANDARD_IS_BACKUP);

        this._modifiedTime = fileInfo.get_attribute_uint64(
            Gio.FILE_ATTRIBUTE_TIME_MODIFIED
        );
    }

    async _setEncryptionStatus(
        cancellable = null,
        updateIcon = true,
        force = false
    ) {
        if (!force && this._isEncrypted !== undefined)
            return;

        if (!this._file)
            return;

        let localCancellable = cancellable;
        if (!localCancellable)
            localCancellable = new Gio.Cancellable();

        if (this._encryptionCancellable)
            this._encryptionCancellable.cancel();

        this._encryptionCancellable = localCancellable;

        try {
            let isEncrypted = false;

            switch (this._attributeContentType) {
            case 'application/x-7z-compressed':
                if (localCancellable.is_cancelled())
                    return;

                isEncrypted =
                    await this.DesktopIconsUtil.checkIf7zEncrypted(
                        this._file,
                        localCancellable
                    );

                if (localCancellable.is_cancelled())
                    return;
                break;

            case 'application/pdf': {
                const pdfIsEncrypted =
                    await this.DesktopIconsUtil.checkIfPdfEncrypted(
                        this._file,
                        localCancellable
                    );

                if (localCancellable.is_cancelled())
                    return;

                // File may have no password or null password, so we may still be
                // able to read/display it. It will therefore have a generated
                // thumbnail. Check by generating the thumbnail if needed.
                // Don't show the locked item in this case, it is encrypted in pdf
                // per pdf specification but a user can still read it.

                let thumbnail = this.thumbnail;

                if (pdfIsEncrypted && !this.thumbnail) {
                    thumbnail =
                        await this.ThumbnailLoader.getThumbnail(
                            this,
                            localCancellable
                        );

                    if (localCancellable.is_cancelled())
                        return;

                    this.thumbnail = thumbnail;

                    // A slow thumbnailer is still running: leave the status
                    // undecided (no lock emblem) instead of caching "locked".
                    if (!thumbnail &&
                        this.ThumbnailLoader.isThumbnailPending?.(this.uri)) {
                        this._isEncrypted = undefined;
                        return;
                    }
                }

                isEncrypted = pdfIsEncrypted && !thumbnail;
                break;
            }

            case 'application/zip':
                isEncrypted =
                    await this.DesktopIconsUtil.checkIfZipEncrypted(
                        this._file,
                        localCancellable
                    );
                break;

            case 'application/epub+zip':
                isEncrypted =
                    await this.DesktopIconsUtil.checkIfZipEncrypted(
                        this._file,
                        localCancellable
                    );
                break;

            default:
                isEncrypted = false;
            }

            if (localCancellable.is_cancelled())
                return;

            this._isEncrypted = isEncrypted;

            if (!isEncrypted)
                return;

            if (updateIcon)
                await this._updateIcon(localCancellable);
        } finally {
            if (this._encryptionCancellable === localCancellable)
                this._encryptionCancellable = null;
        }
    }

    async _doOpenContext(context = null, fileList) {
        if (!fileList)
            fileList = [];

        if (!this.DBusUtils.GnomeArchiveManager.isAvailable &&
            this._fileType === Gio.FileType.REGULAR &&
            this._desktopManager.autoAr.fileIsCompressed(this.fileName)
        ) {
            this._desktopManager.autoAr.extractFile(this.fileName);

            return;
        }

        try {
            await Gio.AppInfo.launch_default_for_uri_async(
                this.file.get_uri(),
                context,
                null
            );
        } catch (e) {
            if (e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_SUPPORTED)) {
                const title = _('Opening File Failed');

                const defaultAppInfo =
                    Gio.content_type_get_description(this.attributeContentType);

                const error =
                    _('There is no application installed to open "{fo}" files.')
                    .replace('{fo}', defaultAppInfo);

                const helpURI =
                    'https://github.com/LordDavidDev/dding/issues';

                this._showerrorpopup(title, error, helpURI);
            } else {
                console.error(
                    e, `Error opening file ${this.file.get_uri()}: ${e.message}`
                );
            }
        }
    }

    _showerrorpopup(title, error, helpURI = null) {
        const errorDialog = this._desktopManager.showError(
            title,
            error,
            helpURI
        );

        errorDialog.show();
    }

    _updateName() {
        this._setFileName(this._getVisibleName());

        this._setAccesibilityName();
    }

    /** *********************
     * Button Clicks *
     ***********************/

    _doButtonOnePressed(
        button, nPress, X, Y, x, y, shiftPressed, controlPressed
    ) {
        super._doButtonOnePressed(
            button, nPress, X, Y, x, y, shiftPressed, controlPressed
        );

        if (nPress === 2 && !this.Prefs.CLICK_POLICY_SINGLE)
            this.doOpen();
    }

    _doButtonOneReleased(
        _button, nPress, _X, _Y, _x, _y, shiftPressed, controlPressed
    ) {
        if (nPress === 1 &&
             this.Prefs.CLICK_POLICY_SINGLE &&
             !shiftPressed &&
             !controlPressed)
            this.doOpen();
    }

    /** *********************
     * Drag and Drop *
     ***********************/

    async receiveDrop(
        X, Y,
        x, y,
        fileReferences,
        referenceFormat,
        gdkDropAction,
        isInAppDrag,
        event,
        dragItem
    ) {
        if (!this.dropCapable)
            return false;

        if (referenceFormat !== this.Enums.DndTargetInfo.DING_ICON_LIST &&
            referenceFormat !== this.Enums.DndTargetInfo.GNOME_ICON_LIST &&
            referenceFormat !== this.Enums.DndTargetInfo.URI_LIST)
            return false;

        const fileList =
            this._dropOperations.fileURIsFromReferences(
                fileReferences,
                referenceFormat
            );

        if (!fileList)
            return false;

        if (dragItem && (dragItem.uri === this._file.get_uri() ||
            !(this._isValidDesktopFile || this.isDirectory))) {
            // Dragging a file/folder over itself or over another file will
            // do nothing, allow drag to directory or valid desktop file
            return false;
        }

        const dropReturnValue = await this._handleDroppedUris(
            X,
            Y,
            fileList,
            gdkDropAction,
            isInAppDrag,
            event
        );

        return dropReturnValue;
    }

    async _handleDroppedUris(
        X,
        Y,
        fileList,
        gdkDropAction,
        isInAppDrag,
        event
    ) {
        const forceCopy = gdkDropAction === Gdk.DragAction.COPY;
        let returnAction;

        if (gdkDropAction === Gdk.DragAction.MOVE ||
            gdkDropAction === Gdk.DragAction.COPY
        ) {
            if (isInAppDrag)
                this._dropOperations.rememberSelectedFilePositionsForUndo();
            try {
                returnAction =
                    await this._dropOperations.copyOrMoveUris(
                        fileList, this._file.get_uri(), event, {forceCopy}
                    );
            } catch (e) {
                console.error(e);
                return false;
            }
        } else if (gdkDropAction === Gdk.DragAction.LINK) {
            try {
                await this._dropOperations.createSymbolicLinks(
                    fileList,
                    this._file.get_uri()
                );
                returnAction = Gdk.DragAction.LINK;
            } catch (e) {
                console.error(e);
                return false;
            }
        } else if (gdkDropAction === Gdk.DragAction.ASK) {
            returnAction = await this._dropOperations.askWhatToDoWithFiles(
                fileList,
                this._file.get_uri(),
                X,
                Y,
                event,
                {desktopActions: false}
            );
        } else {
            return false;
        }

        return returnAction;
    }

    _hasToRouteDragToGrid() {
        return this._isSelected &&
            this._dragManager.dragItem &&
            this._dragManager.dragItem.uri !== this._file.get_uri();
    }

    _dropCapable() {
        if (this._isDirectory ||
            this._hasToRouteDragToGrid()
        )
            return true;
        else
            return false;
    }

    /** *********************
     * Icon Rendering *
     ***********************/

    async _reloadIcon(cancellable) {
        if (!this._icon || !this._label)
            return false;

        if (!cancellable)
            cancellable = new Gio.Cancellable();

        if (this._reloadIconCancellable)
            this._reloadIconCancellable.cancel();

        this._reloadIconCancellable = cancellable;

        try {
            const metadataUpdated =
                await this._refreshMetadataAsync(cancellable);

            if (!metadataUpdated ||
                cancellable.is_cancelled() ||
                !this._icon)
                return false;

            await this._updateIcon(cancellable);

            if (cancellable.is_cancelled() || !this._icon)
                return false;

            this._icon.queue_draw();
            return true;
        } finally {
            if (this._reloadIconCancellable === cancellable)
                this._reloadIconCancellable = null;
        }
    }

    _addEmblemsToIconIfNeeded(iconPaintable, position = 0) {
        let emblem = null;
        let newIconPaintable = iconPaintable;

        if (this.Prefs.showLinkEmblem && this._isEncrypted) {
            emblem = Gio.ThemedIcon.new('ding-icon-emblem-locked');

            newIconPaintable =
                this._addEmblem(newIconPaintable, emblem, position);

            position += 1;
        }

        return newIconPaintable;
    }

    /** *********************
     * Class Methods *
     ***********************/

    updatedMetadata() {
        if (this._destroying)
            return;

        this._reloadIcon().catch(e =>  {
            if (!this._isCancellationError(e)) {
                console.error(
                    e,
                    'Exception while updating icon on Metadata Changed: ' +
                    `${e.message}`
                );
            }
        });
    }

    async reloadIcon() {
        if (this._destroying)
            return false;

        try {
            return await this._reloadIcon();
        } catch (e) {
            if (!this._isCancellationError(e)) {
                console.error(
                    e,
                    `Exception while updating ${
                        this._getVisibleName?.() ?? 'an icon'
                    }: ${e.message}`
                );
            }

            return false;
        }
    }

    doOpen(fileList) {
        if (!fileList)
            fileList = [];

        const display = Gdk.Display.get_default();
        const launchContext = display.get_app_launch_context();
        launchContext.set_timestamp(Gdk.CURRENT_TIME);

        // Like GNOME Shell, start apps that ask for it on the non-default
        // (discrete) GPU when one is available.
        if (this.prefersNonDefaultGPU && this.DBusUtils.discreteGpuAvailable)
            this._applyGpuEnvironment(launchContext, false);

        return this._doOpenContext(launchContext, fileList)
        .catch(e => {
            console.error(e);
            return false;
        });
    }

    async onAllowDisallowLaunchingClicked() {
        if (this._destroying)
            return;

        /*
         * we're marking as trusted, make the file executable too. Note that we
         * do not ever remove the executable bit, since we don't know who set
         * it.
         */
        if (this.metadataTrusted && !this._attributeCanExecute) {
            let info = new Gio.FileInfo();
            let newUnixMode = this._unixmode |
                this.Enums.UnixPermissions.S_IXUSR;
            if ((this._unixmode & this.Enums.UnixPermissions.S_IRGRP) !== 0)
                newUnixMode |= this.Enums.UnixPermissions.S_IXGRP;
            if ((this._unixmode & this.Enums.UnixPermissions.S_IROTH) !== 0)
                newUnixMode |= this.Enums.UnixPermissions.S_IXOTH;

            info.set_attribute_uint32(
                Gio.FILE_ATTRIBUTE_UNIX_MODE,
                newUnixMode
            );

            if (this._allowLaunchingCancellable)
                this._allowLaunchingCancellable.cancel();

            const cancellable = new Gio.Cancellable();
            this._allowLaunchingCancellable = cancellable;

            try {
                await this._setFileAttributes(info, cancellable).catch(e => {
                    if (!this._isCancellationError(e))
                        throw e;
                });
            } finally {
                if (this._allowLaunchingCancellable === cancellable)
                    this._allowLaunchingCancellable = null;
            }

            if (cancellable.is_cancelled() ||
                !this._label ||
                !this.container)
                return;
        }

        this._updateName();
    }

    // Launch on the non-default (discrete) GPU, or, with useDefaultGpu, on
    // the default one, like GNOME Shell does for PrefersNonDefaultGPU apps.
    doDiscreteGpu(useDefaultGpu = false) {
        if (!this.DBusUtils.discreteGpuAvailable) {
            console.log(
                'Could not apply discrete GPU environment, switcheroo-control' +
                ' not available'
            );
            return;
        }

        const display = Gdk.Display.get_default();
        const launchContext = display.get_app_launch_context();
        launchContext.set_timestamp(Gdk.CURRENT_TIME);

        if (!this._applyGpuEnvironment(launchContext, useDefaultGpu))
            return;

        this._doOpenContext(launchContext, [])
        .catch(e => console.error(e));
    }

    // Set the switcheroo-control environment of the default or non-default
    // GPU on launchContext. Returns false when no such GPU is listed.
    _applyGpuEnvironment(launchContext, useDefaultGpu) {
        let gpus = this.DBusUtils.SwitcherooControl.proxy?.GPUs;
        if (!gpus) {
            console.log(
                'Could not apply discrete GPU environment. No GPUs in list.'
            );
            return false;
        }

        for (let gpu in gpus) {
            if (!gpus[gpu])
                continue;

            let defaultVariant = gpus[gpu]['Default'];
            if (!defaultVariant ||
                defaultVariant.get_boolean() !== Boolean(useDefaultGpu))
                continue;

            let env = gpus[gpu]['Environment'];
            if (!env && !useDefaultGpu)
                continue;

            let envS = env ? env.get_strv() : [];

            for (let i = 0; i < envS.length; i += 2)
                launchContext.setenv(envS[i], envS[i + 1]);

            return true;
        }
        console.log('Could not find GPU data in switcheroo-control');
        return false;
    }

    async _setFileAttributes(fileInfo, cancellable = null, updateIcon = true) {
        await this._file.set_attributes_async(
            fileInfo,
            Gio.FileQueryInfoFlags.NONE,
            GLib.PRIORITY_LOW,
            cancellable
        );

        if (cancellable && cancellable.is_cancelled()) {
            throw new GLib.Error(Gio.IOErrorEnum,
                Gio.IOErrorEnum.CANCELLED,
                'Operation was cancelled');
        }

        if (updateIcon)
            await this._reloadIcon(cancellable);
    }

    async setMetadataTrusted(value, updateIcon = true) {
        if (this._setMetadataTrustedCancellable)
            this._setMetadataTrustedCancellable.cancel();

        const cancellable = new Gio.Cancellable();
        this._setMetadataTrustedCancellable = cancellable;

        let info = new Gio.FileInfo();
        info.set_attribute_string('metadata::trusted',
            value ? 'true' : 'false');

        try {
            await this._setFileAttributes(info, cancellable, updateIcon);
            this._trusted = value;
        } finally {
            if (cancellable === this._setMetadataTrustedCancellable)
                this._setMetadataTrustedCancellable = null;
        }
    }

    /** *********************
     * Getters and setters *
     ***********************/

    get attributeContentType() {
        return this._attributeContentType;
    }

    get attributeCanExecute() {
        return this._attributeCanExecute;
    }

    get canRename() {
        return !this.trustedDesktopFile &&
            (this._fileTypeEnum === this.Enums.FileType.NONE);
    }

    get canDelete() {
        return this._fileInfo.get_attribute_boolean(
            Gio.FILE_ATTRIBUTE_ACCESS_CAN_DELETE
        );
    }

    get displayName() {
        return this._displayName || null;
    }

    get editName() {
        try {
            return this._fileInfo.get_name();
        } catch (e) {
            // Like Files, edit a name that is not valid UTF-8 with its
            // invalid bytes replaced.
            return this._fileInfo.get_edit_name();
        }
    }

    get execLine() {
        return this._execLine;
    }

    get executableContentType() {
        return Gio.content_type_can_be_executable(this.attributeContentType);
    }

    get file() {
        return this._file;
    }

    get fileName() {
        try {
            return this._fileInfo.get_name();
        } catch (e) {
            // GJS cannot convert a name that is not valid UTF-8.
            return this.FileUtils.getFileNameKey(this._file);
        }
    }

    get fileSize() {
        return this._fileInfo.get_size();
    }

    get isAllSelectable() {
        return this._fileTypeEnum === this.Enums.FileType.NONE;
    }

    get isDirectory() {
        return this._isDirectory;
    }

    get isExecutable() {
        return this._attributeCanExecute;
    }

    get isHidden() {
        return this._isHidden;
    }

    get metadataTrusted() {
        return this._trusted;
    }

    get modifiedTime() {
        return this._modifiedTime;
    }

    get path() {
        // null as well when GJS cannot convert the path to a string.
        return this.FileUtils.getPathOrNull(this._file);
    }

    get x() {
        return this._x1;
    }

    get y() {
        return this._y1;
    }

    get X() {
        return this._savedCoordinates[0];
    }

    get Y() {
        return this._savedCoordinates[1];
    }

    get uri() {
        return this._file.get_uri();
    }

    get writableByOthers() {
        return this._writableByOthers || this._writableByOtherGroup;
    }

    get ownedByUserOrRoot() {
        return this._ownedByUserOrRoot;
    }

    get isStackMarker() {
        if (this.isStackTop && !this.stackUnique)
            return true;
        else
            return false;
    }
};
