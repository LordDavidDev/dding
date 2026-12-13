/* DING: Desktop Icons New Generation for GNOME Shell
 *
 * Copyright (C) 2022 Sundeep Mediratta - eslint fix errors and format GJS/Gnome guidelines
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
import {Gio, GLib, DesktopAppInfo} from '../../dependencies/gi.js';
import {_} from '../../dependencies/gettext.js';
import {WebUtils} from '../../dependencies/localFiles.js';

export {DesktopIconsUtil};

const DesktopIconsUtil = class {
    constructor(Data, Utils) {
        this.mainApp = Data.mainApp;
        this.Enums = Data.Enums;
        this.FileUtils = Utils.FileUtils;
        this.ThumbnailLoader = Utils.ThumbnailLoader;
        this.Prefs = Utils.Preferences;
    }


    /**
     * Returs the Gtk Application ID
     */
    getMainApp() {
        return this.mainApp;
    }


    ensureDir(path) {
        const file = Gio.File.new_for_path(path);
        try {
            file.make_directory_with_parents(null);
        } catch (e) {
            if (!e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.EXISTS))
                throw e;
        }
        return path;
    }

    /**
     *
     * Returns the Nautilus scripts directory as a Gio.File
     */
    getScriptsDir() {
        return Gio.File.new_build_filenamev([
            GLib.get_home_dir(),
            this.Enums.NAUTILUS_SCRIPTS_DIR,
        ]);
    }

    getUserTerminalConfFile() {
        const xdgUserConfigFolder = GLib.get_user_config_dir();

        return Gio.File.new_build_filenamev([
            xdgUserConfigFolder,
            this.Enums.XDG_TERMINAL_LIST_FILE,
        ]);
    }

    getSystemTerminalConfFile() {
        const xdgEtcConfigFolder = GLib.get_system_config_dirs();
        const systemTerminalConfFiles = [];

        xdgEtcConfigFolder.forEach(f => {
            const gioFile =
                Gio.File.new_build_filenamev([
                    f,
                    this.Enums.XDG_TERMINAL_LIST_FILE,
                ]);

            systemTerminalConfFiles.push(gioFile);
        });

        return systemTerminalConfFiles;
    }

    getUserDataTerminalDir() {
        const userDataDir = GLib.get_user_data_dir();

        return Gio.File.new_build_filenamev([
            userDataDir,
            this.Enums.XDG_TERMINAL_DIR,
            this.Enums.XDG_TERMINAL_LIST_FILE,
        ]);
    }

    getSystemDataTerminalDirs() {
        const systemDataDirs = this.Enums.SYSTEM_DATA_DIRS;
        const systemDataTerminalFiles = [];

        systemDataDirs.forEach(f => {
            const gioFile = Gio.File.new_build_filenamev([
                f,
                this.Enums.XDG_TERMINAL_DIR,
                this.Enums.XDG_TERMINAL_LIST_FILE,
            ]);
            systemDataTerminalFiles.push(gioFile);
        });

        return systemDataTerminalFiles;
    }

    /**
     *
     * Returns the users Templates directory as a Gio.File
     */
    getTemplatesDir() {
        let templatesDir =
            GLib.get_user_special_dir(GLib.UserDirectory.DIRECTORY_TEMPLATES);

        if ((templatesDir === GLib.get_home_dir()) || (templatesDir === null))
            return null;

        return Gio.File.new_for_commandline_arg(templatesDir);
    }


    /**
     * XDG user data dir for this app:
     *   $XDG_DATA_HOME/<app-id>  (usually ~/.local/share/<app-id>)
     *
     * @returns {Gio.File}
     */
    getAppUserDataDir() {
        const userDataDir = GLib.get_user_data_dir();
        const appId = this.mainApp?.get_application_id
            ? this.mainApp.get_application_id()
            : null;

        if (!appId)
            throw new Error('Application ID is not available');

        return Gio.File.new_build_filenamev([userDataDir, appId]);
    }

    /**
     * Widgets state file under the app data dir:
     *   $XDG_DATA_HOME/<app-id>/widgets.json
     *
     * @returns {Gio.File}
     */
    getWidgetsStateFile() {
        const appDir = this.getAppUserDataDir();
        return appDir.get_child('widgets.json');
    }

    /**
     * Layout state file under the app data dir:
     *   $XDG_DATA_HOME/<app-id>/layouts.json
     *
     * @returns {Gio.File}
     */
    getLayoutsStateFile() {
        const appDir = this.getAppUserDataDir();
        return appDir.get_child('layouts.json');
    }

    /**
     *
     * @param {float} value number
     * @param {integer}  min number
     * @param {integer} max number
     */
    clamp(value, min, max) {
        return Math.max(Math.min(value, max), min);
    }


    /**
     *
     */
    getFilteredEnviron() {
        let environ = [];
        for (let env of GLib.get_environ()) {
            /* It's a must to remove the WAYLAND_SOCKET environment variable
            because, under Wayland, DING uses an specific socket to allow the
            extension to detect its windows. But the scripts must run under
            the normal socket */
            if (env.startsWith('WAYLAND_SOCKET='))
                continue;

            environ.push(env);
        }
        return environ;
    }


    /**
     *
     * @param {string} workdir working directory path
     * @param  {Array(String)} argv child's argument vector
     * @param {Array} environ child's environment, or <code>null</code> to
     * inherit parent's
     * @param {bool}  async or async execution
     * @param {Function?} onChildExit callback for child exit
     */
    trySpawn(workdir, argv, environ = null, async = true, onChildExit = null) {
        /* The following code has been extracted from GNOME Shell's
        * source code in Misc.Util.trySpawn function and modified to
        * set the working directory.
        *
        * https://gitlab.gnome.org/GNOME/gnome-shell/blob/gnome-3-30/js/misc/util.js
        */
        const spawnEnviron = environ ?? this.getFilteredEnviron();
        const exec = async ? GLib.spawn_async : GLib.spawn_sync;
        const flags =
            async
                ? GLib.SpawnFlags.SEARCH_PATH | GLib.SpawnFlags.DO_NOT_REAP_CHILD
                : GLib.SpawnFlags.SEARCH_PATH;

        var pid;

        try {
            [, pid] = exec(workdir, argv, spawnEnviron, flags, null);
        } catch (err) {
            /* Rewrite the error in case of ENOENT */
            if (err?.matches?.(GLib.SpawnError, GLib.SpawnError.NOENT)) {
                throw new GLib.SpawnError({
                    code: GLib.SpawnError.NOENT,
                    message: _('Command not found'),
                });
            } else if (err instanceof GLib.Error) {
                // The exception from gjs contains an error string like:
                // Error invoking GLib.spawn_command_line_async: Failed to
                // execute child process "foo" (No such file or directory)
                // We are only interested in the part in the parentheses. (And
                // we can't pattern match the text, since it gets localized.)
                let message = err.message.replace(/.*\((.+)\)/, '$1');
                throw new err.constructor({
                    code: err.code,
                    message,
                });
            } else {
                throw err;
            }
        }

        if (!async)
            return pid;

        // Dummy child watch; we don't want to double-fork internally
        // because then we lose the parent-child relationship, which
        // can break polkit.
        // See https://bugzilla.redhat.com//show_bug.cgi?id=819275
        GLib.child_watch_add(GLib.PRIORITY_DEFAULT, pid, (childPid, status) => {
            if (onChildExit)
                onChildExit(childPid, status);
        });

        return pid;
    }



    /**
     *
     */
    getExtraFolders() {
        const extraFolders = [];

        if (this.Prefs.desktopSettings.get_boolean('show-home')) {
            extraFolders.push(
                [
                    Gio.File.new_for_commandline_arg(GLib.get_home_dir()),
                    this.Enums.FileType.USER_DIRECTORY_HOME,
                ]
            );
        }

        if (this.Prefs.desktopSettings.get_boolean('show-trash')) {
            extraFolders.push(
                [
                    Gio.File.new_for_uri('trash:///'),
                    this.Enums.FileType.USER_DIRECTORY_TRASH,
                ]
            );
        }

        return extraFolders;
    }


    /**
     *
     * @param {Gio.VolumeMonitor} volumeMonitor A Gio.VolumeMonitor
     */
    getMounts(volumeMonitor) {
        const showVolumes =
            this.Prefs.desktopSettings.get_boolean('show-volumes');

        const showNetwork =
            this.Prefs.desktopSettings.get_boolean('show-network-volumes');

        var mountedFileSystems;

        try {
            mountedFileSystems = volumeMonitor.get_mounts();
        } catch (e) {
            console.log(`Failed to get the list of mounts with ${e}`);
            return [];
        }

        let result = [];
        let uris = [];

        for (let gioMount of mountedFileSystems) {
            try {
                let isDrive =
                    (gioMount.get_drive() !== null) ||
                    (gioMount.get_volume() !== null);

                let uri = gioMount.get_default_location().get_uri();

                if (((isDrive && showVolumes) ||
                    (!isDrive && showNetwork)) &&
                    !uris.includes(uri)
                ) {
                    result.push([
                        gioMount.get_default_location(),
                        this.Enums.FileType.EXTERNAL_DRIVE,
                        gioMount,
                    ]);

                    uris.push(uri);
                }
            } catch (e) {
                console.log(`Failed with ${e} while getting volume`);
            }
        }
        return result;
    }


    /**
     *
     * @param {string} filename Name of file
     * @param {object} opts Oject with boolean option keys
     */
    getFileExtensionOffset(filename, opts = {'isDirectory': false}) {
        return this.FileUtils.getFileExtensionOffset(filename, opts);
    }

    /**
     * Extracts the original basename prefix from a Nautilus collision name.
     * Nautilus builds duplicate names from the unchanged basename, a
     * localized parenthesized copy tag, and the original file extension:
     * "Example" + " (copy)" + ".txt". The words and ordinal forms inside
     * the parentheses vary by locale, so this deliberately recognizes the
     * parenthesized structure instead of matching translated text.
     * For example, "Example (copy).txt" returns "Example".
     * An ordinary filename can have the same structure, so this is only a
     * placement heuristic. A false match cannot affect file names or data;
     * at worst, the pending drop position is lost and normal icon placement
     * is used, as it would be when no collision name can be recognized.
     *
     * @param {string} basename name chosen by Nautilus for the copied file
     * @returns {?string} basename before the copy suffix, or null when absent
     */
    getBasenameBeforeCopySuffix(basename) {
        const copySuffix = /\(.*\)[^()]*$/;
        const suffixPosition = basename.search(copySuffix);
        if (suffixPosition <= 1)
            return null;

        // URI-escaped keys from FileUtils.getFileNameKey() end with '/' and
        // encode the space before "(Copy)" as "%20".
        if (basename.endsWith('/') &&
            basename.slice(suffixPosition - 3, suffixPosition) === '%20') {
            if (suffixPosition <= 3)
                return null;
            return basename.slice(0, suffixPosition - 3);
        }

        return basename.slice(0, suffixPosition - 1);
    }


    /**
     *
     * @param {Gio.File} file a file Gio
     * @param {string} contents file contents
     * @param {Gio.Cancellable} cancellable gio cancellable
     * @param {boolean} [makeBackup=true] whether to keep a backup file
     */
    replaceFileContentsAsync(file, contents, cancellable, makeBackup = true) {
        /* Promisify doesn't work with this */
        const textCoder = new TextEncoder();
        const byteArray = new GLib.Bytes(textCoder.encode(contents));

        return new Promise((resolve, reject) => {
            file.replace_contents_bytes_async(
                byteArray,
                null,
                makeBackup,
                Gio.FileCreateFlags.REPLACE_DESTINATION,
                cancellable,
                (sourceObject, res) => {
                    try {
                        resolve(file.replace_contents_finish(res));
                    } catch (e) {
                        reject(e);
                    }
                }
            );
        });
    }

    /**
     *
     * @param {Gio.File} file a file Gio
     * @param {Gio.Cancellable} cancellable gio cancellable
     */
    readFileContentsAsync(file, cancellable = null) {
        return new Promise((resolve, reject) => {
            try {
                file.load_contents_async(cancellable, (actor, result) => {
                    try {
                        const [, contents] = actor.load_contents_finish(result);
                        if (!contents || contents.length === 0) {
                            reject(new Error('Empty String'));
                            return;
                        }
                        resolve(new TextDecoder().decode(contents));
                    } catch (e) {
                        reject(e);
                    }
                });
            } catch (e) {
                reject(e);
            }
        });
    }

    /**
     * Read up to `bytes` bytes from a Gio.File.
     * If fromTail == false: read from start of file.
     * If fromTail == true:  read the last `bytes` bytes of the file.
     *
     * @param {Gio.File} file a file Gio
     * @param {number} bytes number of bytes to read
     * @param {Gio.Cancellable?} cancellable gio cancellable
     * @param {boolean} fromTail read from tail if true else from start
     * @returns {Promise<GLib.Bytes>}
     */
    async readFileBytesAsync(file, bytes, cancellable = null, fromTail = false) {
        let offset = 0;
        let newBytes = bytes;

        if (fromTail) {
            const info = await new Promise((resolve, reject) => {
                file.query_info_async(
                    'standard::size',
                    Gio.FileQueryInfoFlags.NONE,
                    GLib.PRIORITY_DEFAULT,
                    cancellable,
                    (actor, result) => {
                        try {
                            resolve(actor.query_info_finish(result));
                        } catch (e) {
                            reject(e);
                        }
                    }
                );
            });
            const fileSize = info.get_size();
            offset = Math.max(0, fileSize - bytes);
            newBytes = Math.min(bytes, fileSize);
        }

        if (newBytes <= 0)
            throw new Error('Empty Bytes');

        const inputstream = await new Promise((resolve, reject) => {
            file.read_async(
                GLib.PRIORITY_DEFAULT,
                cancellable,
                (actor, result) => {
                    try {
                        resolve(actor.read_finish(result));
                    } catch (e) {
                        reject(e);
                    }
                }
            );
        });

        try {
            let remainingSkip = offset;
            while (remainingSkip > 0) {
                const toSkip = remainingSkip;
                // eslint-disable-next-line no-await-in-loop
                const skipped = await new Promise((resolve, reject) => {
                    inputstream.skip_async(
                        toSkip,
                        GLib.PRIORITY_DEFAULT,
                        cancellable,
                        (sourceObject, resSkip) => {
                            try {
                                resolve(sourceObject.skip_finish(resSkip));
                            } catch (e) {
                                reject(e);
                            }
                        }
                    );
                });

                if (skipped <= 0) {
                    throw new Error(
                        `Skip Error: wanted offset ${offset} bytes, ` +
                        `got ${offset - remainingSkip} bytes`
                    );
                }

                remainingSkip -= skipped;
            }

            const data = await new Promise((resolve, reject) => {
                inputstream.read_bytes_async(
                    newBytes,
                    GLib.PRIORITY_DEFAULT,
                    cancellable,
                    (sourceObject, resRead) => {
                        try {
                            resolve(sourceObject.read_bytes_finish(resRead));
                        } catch (e) {
                            reject(e);
                        }
                    }
                );
            });

            if (data && data.get_size() > 0)
                return data;

            throw new Error('Empty Bytes');
        } finally {
            await new Promise(resolve => {
                try {
                    inputstream.close_async(
                        GLib.PRIORITY_DEFAULT,
                        null,
                        (sourceObject, resClose) => {
                            try {
                                sourceObject.close_finish(resClose);
                            } catch (_e) {}
                            resolve();
                        }
                    );
                } catch (_e) {
                    resolve();
                }
            });
        }
    }

    /**
     * Check if a pdf file is encrypted
     *
     * @param {Gio.File} file a file Gio of pdf file
     * @param {Gio.Cancellable} cancellable gio cancellable
     * @returns boolean
     */
    async checkIfPdfEncrypted(file, cancellable = null) {
        const fromTail = true;
        let data = null;
        try {
            data = await this.readFileBytesAsync(
                file,
                1024,
                cancellable,
                fromTail
            );
        } catch (e) {
            if (!cancellable?.is_cancelled() &&
                !e?.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                console.error(e, 'Error checking PDF encryption');
            return false;
        }

        if (!data)
            return false;

        const decoder = new TextDecoder('latin1');
        const raw = data.get_data?.() ?? data;
        const trailerText = decoder.decode(raw);

        const hasEncrypt = trailerText.includes('/Encrypt');
        if (!hasEncrypt)
            return false;

        const looksLikeClassicTrailer = trailerText.includes('trailer');
        const looksLikeXrefStream =
            trailerText.includes('/Type') && trailerText.includes('/XRef');

        const encrypted = looksLikeClassicTrailer || looksLikeXrefStream;

        return encrypted;
    }

    /**
     * Check if a zip file is encrypted
     *
     * @param {Gio.File} file a file Gio of zip file
     * @param {Gio.Cancellable} cancellable gio cancellable
     * @returns boolean
     */
    async checkIfZipEncrypted(file, cancellable = null) {
        let data = null;
        try {
            data = await this.readFileBytesAsync(
                file,
                1024,
                cancellable
            );
        } catch (e) {
            if (!cancellable?.is_cancelled() &&
                !e?.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                console.error(e, 'Error checking ZIP encryption');
            return false;
        }

        if (!data)
            return false;

        const bytes = data.get_data?.() ?? data;
        if (!bytes || bytes.length < 7)
            return false;

        // Zip Encryption single file archive: verify local file header magic
        // (PK\x03\x04) before checking bit 0 of the general purpose bit flag.
        const hasZipHeader =
            bytes[0] === 0x50 &&
            bytes[1] === 0x4b &&
            bytes[2] === 0x03 &&
            bytes[3] === 0x04;
        if (hasZipHeader && (bytes[6] & 0x01) === 0x01)
            return true;

        // Multiple zip file archive- needs external checking
        // The path is null when GJS cannot convert it, e.g. not UTF-8.
        const path = this.FileUtils.getPathOrNull(file);
        if (!path || cancellable?.is_cancelled())
            return false;

        try {
            const {stdout, status} = await this._runCommand(
                ['zipinfo', '-v', path],
                cancellable
            );

            if (status !== 0)
                return false;

            return stdout.trim().split('\n').some(l => {
                return l.includes('file security status:') &&
                    !l.includes('not encrypted');
            });
        } catch (e) {
            if (!this._isSpawnNotFoundOrCancelled(e, cancellable))
                console.error(`Error determining encryption Zip file ${e}`);
        }

        return false;
    }

    /**
     * Check if a 7z file is encrypted
     *
     * @param {Gio.File} file a file Gio of 7z file
     * @param {Gio.Cancellable} cancellable gio cancellable
     * @returns {Promise<boolean>} whether the archive is encrypted
     */
    async checkIf7zEncrypted(file, cancellable = null) {
        // The path is null when GJS cannot convert it, e.g. not UTF-8.
        const path = this.FileUtils.getPathOrNull(file);
        if (!path || cancellable?.is_cancelled())
            return false;

        try {
            const {stdout, stderr} = await this._runCommand(
                ['7z', 'l', '-pBadPassword', '-slt', path],
                cancellable
            );
            const contents = stderr + stdout;
            return contents.trim().split('\n').some(l => {
                return l.includes('Encrypted = +') ||
                    l.includes('Wrong password?');
            });
        } catch (e) {
            if (!this._isSpawnNotFoundOrCancelled(e, cancellable))
                console.error(`Error determining encryption 7z file ${e}`);
        }

        return false;
    }

    /**
     * Run a program without a shell or blocking the main loop.
     *
     * @param {Array(string)} argv program and arguments
     * @param {Gio.Cancellable} cancellable gio cancellable, stops the program
     * @returns {Promise<object>} stdout and stderr text, and exit status
     */
    _runCommand(argv, cancellable = null) {
        return new Promise((resolve, reject) => {
            let subprocess;
            try {
                subprocess = Gio.Subprocess.new(
                    argv,
                    Gio.SubprocessFlags.STDOUT_PIPE |
                    Gio.SubprocessFlags.STDERR_PIPE
                );
            } catch (e) {
                reject(e);
                return;
            }

            subprocess.communicate_async(null, cancellable, (proc, result) => {
                try {
                    const [, stdout, stderr] = proc.communicate_finish(result);
                    const decoder = new TextDecoder();
                    const toText = bytes =>
                        decoder.decode(bytes?.get_data() ?? new Uint8Array(0));

                    resolve({
                        stdout: toText(stdout),
                        stderr: toText(stderr),
                        status: proc.get_if_exited()
                            ? proc.get_exit_status()
                            : -1,
                    });
                } catch (e) {
                    if (cancellable?.is_cancelled())
                        proc.force_exit();
                    reject(e);
                }
            });
        });
    }

    _isSpawnNotFoundOrCancelled(error, cancellable) {
        return !!cancellable?.is_cancelled() ||
            !!error.matches?.(GLib.SpawnError, GLib.SpawnError.NOENT);
    }

    /**
     *
     * @param {string} fileList text with list of Terminals, new line terminated
     * @returns {Array} an array of Gio.DesktopAppInfo for each desktop
     * entry in file
     */
    parseTerminalList(fileList) {
        const regexpattern = /^[/\\*#-]/;
        const terminalGioDesktopAppInfoArray = [];

        if (fileList.endsWith('\n'))
            fileList = fileList.slice(0, -1);

        const fileListArray =
            fileList.split('\n').filter(f => !f.match(regexpattern));

        if (fileListArray.length) {
            fileListArray.forEach(f => {
                const appinfo = DesktopAppInfo.new(f.replace('+', ''));
                if (appinfo)
                    terminalGioDesktopAppInfoArray.push(appinfo);
            });
        }

        return terminalGioDesktopAppInfoArray;
    }


    /**
     *
     * @param {string} text text to write in the file
     * @param {string} destinationDir path
     * @param {string} filename name of file
     * @param {Gio.Cancellable} cancellable a Gio.Cancellable
     */
    async writeTextFileToPath(text, destinationDir, filename,
        cancellable = null) {
        const file = destinationDir.get_child(filename);

        try {
            await this.FileUtils
                .recursivelyMakeDir(destinationDir, cancellable);

            const info = new Gio.FileInfo();
            info.set_attribute_uint32(Gio.FILE_ATTRIBUTE_UNIX_MODE, 0o700);

            await destinationDir.set_attributes_async(
                info,
                Gio.FileQueryInfoFlags.NONE,
                GLib.PRIORITY_DEFAULT,
                cancellable
            );
        } catch (e) {
            if (!e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.EXISTS))
                throw e;
        }

        await this.replaceFileContentsAsync(file, text, cancellable);
    }

    /**
     *
     * @param {string} fileUri The system file URI of the .desktop
     * file of the installed application
     * @param {Gio.File} destinationDir desktop folder, defaults to the
     * folder shown by the desktop
     *
     * Makes an executable .desktop file on the desktop with metadata set trusted.
     */
    copyDesktopFileToDesktop(fileUri, destinationDir = null) {
        return new Promise((resolve, reject) => {
            let gioFile = Gio.File.new_for_uri(fileUri);

            // Only a real application .desktop file may become trusted.
            const sourceAppInfo = this._loadAppInfo(gioFile);
            if (!sourceAppInfo) {
                console.error(
                    `Not creating a launcher, ${fileUri} is not an ` +
                    'application .desktop file'
                );
                resolve(null);
                return;
            }

            const desktopDir = destinationDir ??
                this.Prefs?.desktopDir ??
                Gio.File.new_for_path(GLib.get_user_special_dir(
                    GLib.UserDirectory.DIRECTORY_DESKTOP
                ));

            // Replace only a launcher for the same application, otherwise
            // pick a free name so that no unrelated file is overwritten.
            let destinationGioFile =
                desktopDir.get_child(gioFile.get_basename());
            let gioFileCopyFlags = Gio.FileCopyFlags.TARGET_DEFAULT_PERMS;

            if (this._isLauncherForApp(destinationGioFile, sourceAppInfo)) {
                gioFileCopyFlags |= Gio.FileCopyFlags.OVERWRITE;
            } else {
                const {basename, extension} =
                    this.getFileExtensionOffset(gioFile.get_basename());
                let index = 2;

                while (this._fileOrSymlinkExists(destinationGioFile)) {
                    destinationGioFile = desktopDir.get_child(
                        `${basename} (${index})${extension}`
                    );
                    index++;
                }

                // Placement was registered under the original name.
                this.Prefs?.dropOperations?.renamePendingFilePosition(
                    gioFile.get_basename(),
                    destinationGioFile.get_basename()
                );
            }

            gioFile.copy_async(
                destinationGioFile,
                gioFileCopyFlags,
                GLib.PRIORITY_LOW,
                null,
                null,
                (source, result) => {
                    try {
                        let res = source.copy_finish(result);

                        if (!res) {
                            resolve(false);
                            return;
                        }

                        let info = new Gio.FileInfo();

                        // 0755, group and others must not edit a
                        // trusted launcher.
                        let newUnixMode =
                            this.Enums.UnixPermissions.S_IRUSR |
                            this.Enums.UnixPermissions.S_IWUSR |
                            this.Enums.UnixPermissions.S_IXUSR |
                            this.Enums.UnixPermissions.S_IRGRP |
                            this.Enums.UnixPermissions.S_IXGRP |
                            this.Enums.UnixPermissions.S_IROTH |
                            this.Enums.UnixPermissions.S_IXOTH;

                        info.set_attribute_uint32(
                            Gio.FILE_ATTRIBUTE_UNIX_MODE, newUnixMode
                        );

                        info.set_attribute_string(
                            'metadata::trusted', 'true'
                        );

                        destinationGioFile.set_attributes_async(
                            info,
                            Gio.FileQueryInfoFlags.NONE,
                            GLib.PRIORITY_LOW,
                            null,
                            (sour, resul) => {
                                try {
                                    resolve(
                                        sour.set_attributes_finish(resul)
                                    );
                                } catch (error) {
                                    console.log(
                                        'Failed to make executable ' +
                                        `.desktop File: ${error.message}`
                                    );

                                    reject(error);
                                }
                            }
                        );
                    } catch (e) {
                        console.error(e);

                        reject(e);
                    }
                }
            );
        });
    }

    _fileOrSymlinkExists(file) {
        try {
            file.query_info(
                Gio.FILE_ATTRIBUTE_STANDARD_TYPE,
                Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS,
                null
            );
            return true;
        } catch (e) {
            if (e?.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND))
                return false;
            return file.query_exists(null);
        }
    }

    _loadAppInfo(file) {
        const path = file.get_path();
        if (!path)
            return null;

        try {
            return DesktopAppInfo.new_from_filename(path);
        } catch (e) {
            return null;
        }
    }

    _isLauncherForApp(file, appInfo) {
        const launcherAppInfo = this._loadAppInfo(file);
        if (!launcherAppInfo || !appInfo)
            return false;

        const launcherCmd = launcherAppInfo.get_commandline?.();
        const appCmd = appInfo.get_commandline?.();
        if (launcherCmd && appCmd)
            return launcherCmd === appCmd;

        const launcherExec = launcherAppInfo.get_executable?.();
        const appExec = appInfo.get_executable?.();
        if (!launcherExec || launcherExec !== appExec)
            return false;

        const execBasename = GLib.path_get_basename(launcherExec);
        const wrapperBinaries = new Set([
            'flatpak', 'snap', 'env', 'python', 'python3', 'sh', 'bash',
        ]);
        if (wrapperBinaries.has(execBasename))
            return false;

        return true;
    }

    /**
     *
     * @param {Gtk.Window} window The window
     * @param {boolean} modal If the window should be modal
     */
    windowHidePagerTaskbarModal(window, modal) {
        window.set_application(this.mainApp);
        let title = window.get_title();
        if (title === null)
            title = '';

        if (modal)
            title += '  ';
        else
            title += ' ';

        window.set_title(title);

        if (modal) {
            window.set_modal(true);
            window.grab_focus();
        }
    }

    /**
     *
     * @param {integer} ms milliseconds
     */
    waitDelayMs(ms) {
        return new Promise(resolve => {
            GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
                resolve();
                return false;
            });
        });
    }


    checkAppOpensFileType(
        gioDesktopAppInfo,
        fileUri = null,
        attributeContentType = null
    ) {
        if (!gioDesktopAppInfo)
            return {canopenFile: false, Appname: 'None'};

        let Appname = 'None';
        try {
            Appname = gioDesktopAppInfo.get_name() ?? 'None';
            let AppsSupportingOpen = [];

            if (fileUri) {
                const gioFileInfo =
                    Gio.File.new_for_uri(fileUri)
                    .query_info(
                        this.Enums.DEFAULT_ATTRIBUTES,
                        Gio.FileQueryInfoFlags.NONE,
                        null
                    );

                const contentType = gioFileInfo.get_content_type();
                if (contentType) {
                    AppsSupportingOpen =
                        Gio.AppInfo.get_all_for_type(contentType);
                }
            } else if (attributeContentType) {
                AppsSupportingOpen =
                    Gio.AppInfo.get_all_for_type(attributeContentType);
            } else {
                return {canopenFile: false, Appname: 'None'};
            }

            AppsSupportingOpen = AppsSupportingOpen.map(f => f.get_name());
            return {
                canopenFile: AppsSupportingOpen.includes(Appname),
                Appname,
            };
        } catch (e) {
            console.error(e, `Error checking if ${Appname} opens file type`);
            return {canopenFile: false, Appname};
        }
    }

    /**
     * Read JSON asynchronously. Strict mode propagates read/parse errors.
     *
     * @param {Gio.File} file File to read JSON from.
     * @param {Gio.Cancellable?} cancellable Optional cancellable for the read.
     * @param {boolean} strict Propagate errors instead of returning null.
     * @returns {Promise<object|null>}
     */
    async readJsonFile(file, cancellable = null, strict = false) {
        try {
            const [contents] = await file.load_contents_async(cancellable);

            return JSON.parse(new TextDecoder().decode(contents));
        } catch (error) {
            if (strict)
                throw error;

            if (!error.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND)) {
                console.error(`readJsonFile(${file.get_path?.() ?? '??'}):`,
                    error);
            }

            return null;
        }
    }

    /**
     * Write JSON to a file (pretty-printed).
     *
     * Mirrors writeTextFileToPath() by ensuring the parent dir via FileUtils.
     *
     * @param {Gio.File} file File to write JSON into.
     * @param {object} data Plain object to serialize as JSON.
     * @param {Gio.Cancellable?} cancellable Optional cancellable for the write.
     * @param {boolean} [makeBackup=true] Whether to keep a backup of the previous file.
     */
    async writeJsonFile(file, data, cancellable = null, makeBackup = true) {
        const parent = file.get_parent();

        if (parent) {
            try {
                await this.FileUtils.recursivelyMakeDir(parent, cancellable);
            } catch (e) {
                if (!e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.EXISTS))
                    throw e;
            }
        }

        let text;
        try {
            text = JSON.stringify(data, null, 2);
        } catch (e) {
            console.error('writeJsonFile: JSON.stringify failed:', e);
            throw e;
        }

        await this.replaceFileContentsAsync(file, text, cancellable, makeBackup);
    }

    /**
     * Keep a descriptive title, otherwise name the link from its URL.
     *
     * @param {string} title page title
     * @param {?string} url fallback URL
     * @returns {string} safe basename
     */
    linkBasename(title, url) {
        const fallback = url
            ? WebUtils.filenameFromURL(url) ?? 'Link'
            : 'File';
        const descriptiveTitle = WebUtils.webURL(title) ? '' : title;
        return this.FileUtils.sanitizeFilename(descriptiveTitle, fallback);
    }

    /**
     * Save supplied file contents without overwriting or trusting executable data.
     *
     * @param {Gio.File} directory desktop directory
     * @param {object} data suggested name and owned bytes
     * @param {?object} pendingPlacement callbacks that register the candidate
     * basename with its pending desktop position
     * @returns {Promise<Gio.File>} created file
     */
    createContentFile(directory, data, pendingPlacement = null) {
        const name = this.linkBasename(data.name, null);
        return this.FileUtils.createUniqueFile(
            directory,
            name,
            data.bytes,
            null,
            pendingPlacement
        );
    }

    transferTextFilename(text) {
        const firstWords = text.trim()
            .split(/\s+/u)
            .slice(0, this.Enums.TRANSFER_TEXT_FILENAME_WORDS)
            .join(' ');
        return this.FileUtils.sanitizeFilename(firstWords, 'Dragged Text');
    }

    createTransferTextFile(directory, text, pendingPlacement = null) {
        const filename = this.transferTextFilename(text);
        const bytes = new GLib.Bytes(new TextEncoder().encode(text));
        return this.FileUtils.createUniqueFile(
            directory,
            filename,
            bytes,
            null,
            pendingPlacement
        );
    }

    /**
     * Persist normalized contents produced by ContentReader.
     *
     * @param {Gio.File} directory target desktop directory
     * @param {DropContents} contents decoded transfer contents
     * @param {object} pendingPlacement callbacks that register each candidate
     * basename with its pending desktop position before the folder monitor can
     * observe the created file
     * @returns {Promise<boolean>} whether supported contents were written
     */
    async writeTransferContentToDesktop(
        directory,
        contents,
        pendingPlacement
    ) {
        const types = this.Enums.DropContentsType;

        if (contents.type === types.FILE_CONTENT) {
            await this.createContentFile(
                directory,
                contents,
                pendingPlacement
            );
            return true;
        }

        if (contents.type === types.WEB_LINKS) {
            let customIconURI = null;
            if (contents.customIcon && this.ThumbnailLoader) {
                const customIconsDirectory = this.getAppUserDataDir()
                    .get_child('link-icons');
                customIconURI = await this.ThumbnailLoader.saveCustomIcon(
                    contents.customIcon,
                    customIconsDirectory
                ).catch(() => null);
            }

            for (const link of contents.links) {
                // Serialize writes so duplicate titles get predictable suffixes.
                // eslint-disable-next-line no-await-in-loop
                await this.createLinkFile(
                    directory,
                    link,
                    pendingPlacement,
                    customIconURI
                );
            }
            return true;
        }

        if (contents.type === types.TEXT) {
            await this.createTransferTextFile(
                directory,
                contents.text,
                pendingPlacement
            );
            return true;
        }

        return false;
    }

    /**
     * Create collision-free symbolic links for a file-reference operation.
     *
     * @param {Gio.File} directory destination directory
     * @param {string[]} fileReferences source URIs
     * @param {?object} pendingPlacement optional desktop placement callbacks
     * @returns {Promise<Gio.File[]>} created symbolic links
     */
    async createSymbolicLinks(
        directory,
        fileReferences,
        pendingPlacement = null
    ) {
        const created = [];
        for (const reference of fileReferences) {
            const source = Gio.File.new_for_uri(reference);
            // eslint-disable-next-line no-await-in-loop
            const link = await this.FileUtils.createUniqueSymbolicLink(
                directory,
                source,
                null,
                pendingPlacement
            );
            created.push(link);
        }
        return created;
    }

    /**
     * Create a uniquely named HTML link; optional metadata failures are nonfatal.
     *
     * @param {Gio.File} directory target desktop directory
     * @param {object} link validated URL and title
     * @param {?object} pendingPlacement callbacks that register the candidate
     * basename with its pending desktop position
     * @param {?string} customIconURI persistent custom-icon URI
     * @returns {Promise<Gio.File>} created file
     */
    async createLinkFile(
        directory,
        link,
        pendingPlacement = null,
        customIconURI = null
    ) {
        const basename = this.linkBasename(link.title, link.url);
        const bytes = new GLib.Bytes(new TextEncoder().encode(WebUtils.linkHTML(link.url, link.title)));
        const file = await this.FileUtils.createUniqueFile(
            directory,
            `${basename}.html`,
            bytes,
            null,
            pendingPlacement
        );
        if (customIconURI) {
            await this.FileUtils.setStringAttribute(
                file,
                'metadata::custom-icon',
                customIconURI
            ).catch(() => {});
        }
        return file;
    }
};
