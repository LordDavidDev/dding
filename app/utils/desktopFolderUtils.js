/* ADW-DING: Desktop Icons New Generation for GNOME Shell
 *
 * Adw/Gtk4 Port Copyright (C) 2025 Sundeep Mediratta (smedius@gmail.com)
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

import {gettext, Gio, GLib, Gtk} from '../../dependencies/gi.js';
import {_} from '../../dependencies/gettext.js';
import {Enums} from '../../dependencies/localFiles.js';

export {DesktopFolderUtils};

const DesktopFolderUtils = class {
    constructor(window) {
        this._activeWindow = window;
        this.Enums = Enums;
        this._desktopDir = this.getDesktopDir();
        // Bind xdg-user-dirs translation domain
        gettext.bindtextdomain('xdg-user-dirs', '/usr/share/locale');
    }

    _monitorDesktopDirChanges() {
        this._xdgUserDirs = this._getXdgUserDirs();

        this._monitorXdgUserDirs = this._xdgUserDirs.monitor_file(
            Gio.FileMonitorFlags.WATCH_MOVES, null);

        this._monitorXdgUserDirs.set_rate_limit(2000);

        this._connectMonitor();
    }

    _connectMonitor() {
        this._monitorID = this._monitorXdgUserDirs.connect(
            'changed',
            (obj, file, otherFile, event) => {
                if (!(event === Gio.FileMonitorEvent.CHANGES_DONE_HINT ||
                    event === Gio.FileMonitorEvent.RENAMED))
                    return;

                if (this._changingDesktopDirID)
                    GLib.source_remove(this._changingDesktopDirID);

                this._changingDesktopDirID =
                    GLib.timeout_add(GLib.PRIORITY_LOW, 500, () => {
                        const newDesktopDir =
                            this.getDesktopDir();
                        this.onDesktopFolderChanged(newDesktopDir);
                        this._changingDesktopDirID = null;
                        return GLib.SOURCE_REMOVE;
                    });
            }
        );
    }

    _disconnectMonitor() {
        if (this._monitorID)
            this._monitorXdgUserDirs.disconnect(this._monitorID);
        this._monitorID = 0;
    }

    _stopMonitoring() {
        this._disconnectMonitor();
        this._monitorXdgUserDirs?.cancel();

        if (this._changingDesktopDirID) {
            GLib.source_remove(this._changingDesktopDirID);
            this._changingDesktopDirID = null;
        }
    }

    onDesktopFolderChanged(newDesktopDir) {
        this._desktopDir = newDesktopDir;
    }

    changeDesktop() {
        const dialog = new Gtk.FileDialog();
        dialog.set_title(_('Choose Desktop Folder'));
        dialog.set_accept_label(_('Choose'));
        dialog.set_modal(true);

        dialog.set_initial_folder(
            Gio.File.new_for_commandline_arg(GLib.get_home_dir())
        );

        dialog.select_folder(
            this.activeWindow,
            null,
            this._finishChooseDesktopFolder.bind(this)
        );
    }

    restoreDefaultDesktop() {
        const localizedDesktopName = this.getSystemLocalizedDesktopDir();
        const defaultDesktop = GLib.build_filenamev([GLib.get_home_dir(),
            localizedDesktopName]);

        const desktopFolder = Gio.File.new_for_path(defaultDesktop);

        try {
            if (!desktopFolder.query_exists(null))
                GLib.mkdir_with_parents(desktopFolder.get_path(), 0o755);
        } catch (e) {
            console.error(
                `Unable to create Folder ${defaultDesktop}: ${e.message}`
            );
        }

        this._setDesktopFolder(desktopFolder);
    }

    getDesktopDir() {
        const glibDesktopPath =
            GLib.get_user_special_dir(GLib.UserDirectory.DIRECTORY_DESKTOP);

        let xdgDesktopPath = null;

        try {
            const userDirsGioFile = this._getXdgUserDirs();

            if (userDirsGioFile.query_exists(null)) {
                const decoder = new TextDecoder();

                const contents =
                    decoder
                    .decode(GLib.file_get_contents(userDirsGioFile.get_path())[1])
                    .trim();

                if (contents)
                    xdgDesktopPath = this._parseUserDirsFile(contents);
            }
        } catch (e) {
            console.error(e, `XDG Desktop not set, ${e}`);
        }

        const desktopPath = xdgDesktopPath || glibDesktopPath ||
            GLib.build_filenamev([
                GLib.get_home_dir(),
                this.Enums.DEFAULT_DESKTOP_NAME,
            ]);

        return GLib.path_is_absolute(desktopPath)
            ? Gio.File.new_for_path(desktopPath)
            : Gio.File.new_for_path(
                GLib.build_filenamev([GLib.get_home_dir(), desktopPath])
            );
    }

    getSystemLocalizedDesktopDir() {
        const systemDesktopDirName =
            this._getSystemDesktopDir() ?? this.Enums.DEFAULT_DESKTOP_NAME;
        const localizedDesktopName =
            gettext.dgettext('xdg-user-dirs', systemDesktopDirName);

        return localizedDesktopName ?? systemDesktopDirName;
    }

    _getSystemDesktopDir() {
        const systemDirsGioFile = this._getXdgSystemDirs();

        if (!systemDirsGioFile) {
            console.error('No system xdg user-dirs.default file');
            return null;
        }

        let xdgSystemDesktopPath = null;
        const decoder = new TextDecoder();

        try {
            const contents =
                decoder
                .decode(GLib.file_get_contents(systemDirsGioFile.get_path())[1])
                .trim();

            if (contents) {
                const parseSystemconfig = true;

                xdgSystemDesktopPath =
                    this._parseUserDirsFile(contents, parseSystemconfig);
            }
        } catch (e) {
            console.error(e, `XDG Desktop not set in user-dirs.default, ${e}`);
        }

        return xdgSystemDesktopPath;
    }


    async _finishChooseDesktopFolder(dialog, asyncResult) {
        let newFolder = null;

        try {
            newFolder = dialog.select_folder_finish(asyncResult);
        } catch (e) {
            if (e.matches(Gtk.DialogError, Gtk.DialogError.CANCELLED) ||
                e.matches(Gtk.DialogError, Gtk.DialogError.DISMISSED))
                return;
            console.error(e, `Error selecting folder: ${e.message}`);
        }

        if (!newFolder)
            return;

        await this._setDesktopFolder(newFolder);
    }

    async _setDesktopFolder(newFolder) {
        const isFolder =
            newFolder.query_file_type(
                Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS,
                null
            ) === Gio.FileType.DIRECTORY;

        if (!isFolder)
            return;

        // Preferences can miss folder changes while its window is closed.
        if (newFolder.equal(this.getDesktopDir()))
            return;

        await this._writeXdgUserDirsDesktopFile(newFolder.get_path());
    }

    _isDefaultDesktopFolder() {
        const localizedDesktopName = this.getSystemLocalizedDesktopDir();
        const defaultDesktop = GLib.build_filenamev([GLib.get_home_dir(),
            localizedDesktopName]);

        return this._desktopDir.get_path() === defaultDesktop;
    }

    _parseUserDirsFile(content, systemconfig = null) {
        if (!content)
            return null;

        const searchPrefix = systemconfig ? 'DESKTOP=' : 'XDG_DESKTOP_DIR=';
        const lineArray = content.split(/\r?\n/);
        const desktopLine =
            lineArray.find(l => l.trimStart().startsWith(searchPrefix));
        if (!desktopLine)
            return null;

        const trimmedLine = desktopLine.trimStart();
        let rawValue = trimmedLine.slice(searchPrefix.length).trim();
        if (!rawValue)
            return null;

        const isDoubleQuoted = rawValue.startsWith('"') &&
            rawValue.endsWith('"') &&
            rawValue.length >= 2;
        if (isDoubleQuoted)
            rawValue = rawValue.slice(1, -1);

        let xdgDesktopPath = '';
        if (isDoubleQuoted) {
            let i = 0;
            const homeDir = GLib.get_home_dir();
            if (rawValue === '$HOME' || rawValue.startsWith('$HOME/')) {
                xdgDesktopPath = homeDir;
                i = '$HOME'.length;
            }
            for (; i < rawValue.length; i++) {
                if (rawValue[i] === '\\' && i + 1 < rawValue.length) {
                    const next = rawValue[i + 1];
                    if (next === '"' || next === '\\' ||
                        next === '$' || next === '`') {
                        xdgDesktopPath += next;
                        i++;
                        continue;
                    }
                }
                xdgDesktopPath += rawValue[i];
            }
        } else if (rawValue === '$HOME' || rawValue.startsWith('$HOME/')) {
            xdgDesktopPath =
                `${GLib.get_home_dir()}${rawValue.slice('$HOME'.length)}`;
        } else {
            xdgDesktopPath = rawValue;
        }

        return xdgDesktopPath || null;
    }

    _escapeXdgDoubleQuoted(value) {
        return value.replace(/([\\"$`])/g, '\\$1');
    }

    async _writeXdgUserDirsDesktopFile(path) {
        const userDirsGioFile = this._getXdgUserDirs();
        const homeDir = GLib.get_home_dir();

        let encodedPath;
        // Only the home folder itself or a folder inside it is $HOME based.
        if (path === homeDir || path.startsWith(`${homeDir}/`)) {
            const relativeSuffix = path.slice(homeDir.length);
            encodedPath = `$HOME${this._escapeXdgDoubleQuoted(relativeSuffix)}`;
        } else {
            encodedPath = this._escapeXdgDoubleQuoted(path);
        }

        const newline = `XDG_DESKTOP_DIR="${encodedPath}"`;

        try {
            let lineArray = [];
            if (userDirsGioFile.query_exists(null)) {
                const decoder = new TextDecoder();
                const contents =
                    decoder
                    .decode(GLib.file_get_contents(userDirsGioFile.get_path())[1])
                    .trim();
                if (contents)
                    lineArray = contents.split(/\r?\n/);
            }

            let replaced = false;
            const newArray = lineArray.map(l => {
                if (l.trimStart().startsWith('XDG_DESKTOP_DIR=')) {
                    replaced = true;
                    return newline;
                }
                return l;
            });

            if (!replaced)
                newArray.push(newline);

            const newContents = `${newArray.join('\n')}\n`;
            await this._replaceFileContentsAsync(userDirsGioFile, newContents);
        } catch (e) {
            console.error(e, `Failed to write XDG Desktop file with ${e}`);
        }
    }

    async _replaceFileContentsAsync(
        destinationFile,
        contents,
        allowCreateParent = true
    ) {
        const textCoder = new TextEncoder();
        const byteArray = new GLib.Bytes(textCoder.encode(contents));

        try {
            await destinationFile.replace_contents_async(
                byteArray,
                null,
                false,
                Gio.FileCreateFlags.REPLACE_DESTINATION,
                null
            );
        } catch (e) {
            if (allowCreateParent && e.matches(
                Gio.IOErrorEnum,
                Gio.IOErrorEnum.NOT_FOUND
            )) {
                const parentDir = GLib.path_get_dirname(
                    destinationFile.get_path()
                );
                if (GLib.mkdir_with_parents(parentDir, 0o700) !== 0) {
                    console.error(
                        `Failed to create parent directory: ${parentDir}`
                    );
                    return;
                }

                await this._replaceFileContentsAsync(
                    destinationFile,
                    contents,
                    false
                );
                return;
            }

            console.error(e, `Failed to write XDG Desktop file with ${e}`);
        }
    }

    _getXdgUserDirs() {
        const xdgUserDirspath =
            Gio.File.new_build_filenamev(
                [GLib.get_user_config_dir(), this.Enums.XDG_USER_DIRS]
            );

        return xdgUserDirspath;
    }

    _getXdgSystemDirs() {
        const xdgSystemDirsArray = GLib.get_system_config_dirs();

        for (let dir of xdgSystemDirsArray) {
            const xdgSystemdir = Gio.File.new_build_filenamev(
                [dir, this.Enums.XDG_SYSTEM_DIRS]
            );

            if (xdgSystemdir.query_exists(null))
                return xdgSystemdir;
        }

        return null;
    }

    get activeWindow() {
        if (this._activeWindow)
            return this._activeWindow;

        const app = Gio.Application.get_default();
        if (app && app.getDialogParentWindow)
            return app.getDialogParentWindow();

        return null;
    }

    set activeWindow(window) {
        this._activeWindow = window;
    }

    get isDefaultDesktop() {
        return this._isDefaultDesktopFolder();
    }
};
