/*
 * Adw-DING Copyright (C) 2022, 2025, 2026 Sundeep Mediratta (smedius@gmail.com)
 * Based on code original (C) Carlos Soriano and (c) Sergio Costas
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

import {Gio, GLib} from '../dependencies/gi.js';

import {_} from '../dependencies/gettext.js';

export {SymLinkIcon};

const SYMLINK_CLASSES = new WeakMap();

function getSymLinkClass(Basetype) {
    let SymLinkSuperClass = SYMLINK_CLASSES.get(Basetype);
    if (SymLinkSuperClass)
        return SymLinkSuperClass;

    SymLinkSuperClass = class extends Basetype {
        constructor(
            desktopManager,
            file,
            fileInfo,
            fileTypeEnum,
            gioMount
        ) {
            super(desktopManager, file, fileInfo, fileTypeEnum, gioMount);

            this._isSymlink = fileInfo.get_attribute_boolean(
                Gio.FILE_ATTRIBUTE_STANDARD_IS_SYMLINK
            );

            /*
            * This is a glib trick to detect broken symlinks. If a file is a
            * symlink, the filetype points to the final file, unless it is broken;
            * thus if the file type is SYMBOLIC_LINK, it must be a broken link.
            * https://developer.gnome.org/gio/stable/GFile.html#g-file-query-info
            */
            this._isBrokenSymlink =
                this._isSymlink &&
                this._fileType === Gio.FileType.SYMBOLIC_LINK;

            if (this._isSymlink && !this._symlinkFileMonitor)
                this._monitorSymlink();
        }

        _updateMetadataFromFileInfo(fileInfo) {
            super._updateMetadataFromFileInfo(fileInfo);

            this._isSymlink = fileInfo.get_attribute_boolean(
                Gio.FILE_ATTRIBUTE_STANDARD_IS_SYMLINK
            );

            /*
            * This is a glib trick to detect broken symlinks. If a file is a
            * symlink, the filetype points to the final file, unless it is broken;
            * thus if the file type is SYMBOLIC_LINK, it must be a broken link.
            * https://developer.gnome.org/gio/stable/GFile.html#g-file-query-info
            */
            this._isBrokenSymlink =
                this._isSymlink &&
                this._fileType === Gio.FileType.SYMBOLIC_LINK;
        }

        _destroy() {
            this._destroying = true;

            if (this._symlinkFileMonitor) {
                if (this._symlinkFileMonitorId) {
                    this._symlinkFileMonitor.disconnect(
                        this._symlinkFileMonitorId
                    );
                    this._symlinkFileMonitorId = 0;
                }

                this._symlinkFileMonitor.cancel();
                this._symlinkFileMonitor = null;
            }

            super._destroy();
        }

        async _doOpenContext(context, fileList) {
            if (!fileList)
                fileList = [];

            if (this._isBrokenSymlink) {
                try {
                    console.log(
                        `Error: Can’t open ${this.file.get_uri()}` +
                    ' because it is a broken symlink.'
                    );

                    const title = _('Broken Link');
                    const error =
                    _('Can not open this File because it is a Broken Symlink');

                    this._showerrorpopup(title, error);
                } catch (e) {}

                return false;
            }

            const opened = await super._doOpenContext(context, fileList);
            return opened;
        }

        _monitorSymlink() {
            let symlinkTarget;
            try {
                symlinkTarget = this._fileInfo.get_symlink_target();
            } catch (e) {
                // GJS cannot convert a target that is not valid UTF-8,
                // so changes of that target are not followed.
                console.log(
                    `Not monitoring the target of ${this.uri}: ${e.message}`
                );
                return;
            }

            if (!symlinkTarget)
                return;

            // Relative targets are relative to the link's own folder,
            // not to the working directory of this process.
            const symlinkParent = this._file.get_parent();
            let symlinkTargetGioFile = symlinkParent
                ? symlinkParent.resolve_relative_path(symlinkTarget)
                : Gio.File.new_for_path(symlinkTarget);

            try {
                this._symlinkFileMonitor = symlinkTargetGioFile.monitor(
                    Gio.FileMonitorFlags.WATCH_MOVES,
                    null
                );

                this._symlinkFileMonitor.set_rate_limit(1000);

                this._symlinkFileMonitorId = this._symlinkFileMonitor.connect(
                    'changed',
                    this._updateSymlinkIcon.bind(this)
                );
            } catch (e) {
                this._symlinkFileMonitor = null;
                this._symlinkFileMonitorId = 0;
                console.log(
                    `Not monitoring the target of ${this.uri}: ${e.message}`
                );
            }
        }

        async _queryFileInfoForRefresh(cancellable) {
            try {
                return await super._queryFileInfoForRefresh(cancellable);
            } catch (error) {
                const isMissingOrLoop = error?.matches?.(
                    Gio.IOErrorEnum,
                    Gio.IOErrorEnum.NOT_FOUND
                ) || (
                    Gio.IOErrorEnum.TOO_MANY_LINKS !== undefined &&
                    error?.matches?.(
                        Gio.IOErrorEnum,
                        Gio.IOErrorEnum.TOO_MANY_LINKS
                    )
                );

                if (!isMissingOrLoop)
                    throw error;

                // A followed query fails when the target disappears or loops.
                // Read the link itself so its icon becomes a broken-link icon.
                try {
                    return await this._file.query_info_async(
                        this.Enums.DEFAULT_ATTRIBUTES,
                        Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS,
                        GLib.PRIORITY_DEFAULT,
                        cancellable
                    );
                } catch (linkError) {
                    if (linkError?.matches?.(
                        Gio.IOErrorEnum,
                        Gio.IOErrorEnum.NOT_FOUND
                    ))
                        return null;

                    throw linkError;
                }
            }
        }

        async _updateSymlinkIcon() {
            await this.reloadIcon();
        }

        _addEmblemsToIconIfNeeded(iconPaintable, position = 0) {
            let emblem = null;
            let newIconPaintable = iconPaintable;

            if (this._isSymlink && this.Prefs.showLinkEmblem) {
                emblem = Gio.ThemedIcon.new('ding-icon-emblem-symbolic-link');

                newIconPaintable =
                this._addEmblem(newIconPaintable, emblem, position);

                position += 1;
            }

            if (this._isBrokenSymlink) {
                emblem = Gio.ThemedIcon.new('ding-icon-emblem-unreadable');

                newIconPaintable =
                this._addEmblem(newIconPaintable, emblem, position);

                position += 1;
            }

            return super._addEmblemsToIconIfNeeded(newIconPaintable, position);
        }
    };

    SYMLINK_CLASSES.set(Basetype, SymLinkSuperClass);
    return SymLinkSuperClass;
}

const SymLinkIcon = class {
    constructor(
        Basetype,
        ddesktopManager,
        ffile,
        ffileInfo,
        ffileTypeEnum,
        ggioMount
    ) {
        const SymLinkSuperClass = getSymLinkClass(Basetype);

        return new SymLinkSuperClass(
            ddesktopManager,
            ffile,
            ffileInfo,
            ffileTypeEnum,
            ggioMount
        );
    }
};
