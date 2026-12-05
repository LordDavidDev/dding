/* DING: Desktop Icons New Generation for GNOME Shell
 *
 * Gtk4 Port Copyright (C) 2022 - 2025 Sundeep Mediratta (smedius@gmail.com)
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

/*
 * Layout:
 *   $XDG_DATA_HOME/<app-id>/widgets/<widgetId>/widget.json
 *   $XDG_DATA_DIRS/.../<app-id>/widgets/<widgetId>/widget.json
 */

import {Gio, GLib} from '../dependencies/gi.js';

export {WidgetRegistry};

// Files a backend can run or import. These, and any file with an executable
// bit, are part of the backend fingerprint; data files are not.
const BACKEND_CODE_EXTENSIONS = new Set([
    'js', 'mjs', 'cjs', 'py', 'sh', 'bash', 'zsh', 'rb', 'pl', 'lua', 'php',
    'ts',
]);
// Files are hashed in chunks of this size, so any size is fine.
const FINGERPRINT_CHUNK_SIZE = 64 * 1024;

function cloneJsonObject(value, fallback = {}) {
    if (value === null || value === undefined)
        return fallback;

    try {
        return JSON.parse(JSON.stringify(value));
    } catch (e) {
        console.error('WidgetRegistry: failed to clone JSON object:', e);
        return fallback;
    }
}

const WidgetRegistry = class  {
    constructor(desktopIconsUtil) {
        this._util = desktopIconsUtil;

        this._appId = null;
        this._userRoot = null;
        this._systemRoots = [];

        // id -> descriptor
        this._widgets = new Map();

        this._loaded = false;
        this._loadingPromise = null;
        // Bumped on every reload(); lets callers tell when widget files may
        // have changed (e.g. after "Download Latest Widgets").
        this._generation = 0;

        this._initPaths();
        this.preload();
    }

    // ---------------------------------------------------------------------
    // Public API
    // ---------------------------------------------------------------------

    preload() {
        this._ensureLoadedAsync().catch(e => {
            console.error('WidgetRegistry.preload():', e);
        });
    }

    /**
     * Get a snapshot of all known widgets.
     *
     * @returns {Promise<Array<object>>}
     */
    async listWidgets() {
        await this._ensureLoadedAsync();
        return Array.from(this._widgets.values()).map(
            desc => this._cloneDescriptor(desc)
        );
    }

    /**
     * Look up a widget descriptor by ID.
     *
     * Descriptor shape:
     * {
     *   id: string,
     *   name: string,
     *   kind: 'html' | 'gtk',
     *   dir: Gio.File,
     *   manifestFile: Gio.File,
     *   isUser: boolean,
     *   defaultWidth: number | null,
     *   defaultHeight: number | null,
     *   defaultConfig: object | null,
     *   "name_localized": {
     *     "fr": "Horloge analogique"
     *   },
     *   description: "A simple analog clock widget.",
     *   "description_localized": {
     *     "fr": "Un widget d'horloge analogique simple."
     *   },
     *   category: "time",
     *   author: "Sundeep Mediratta",
     *   version: "1.0",
     *   homepage: "https://…",
     *   license: "GPL-3.0-or-later",
     *   pinnable: boolean,
     *   chrome: {
     *     showCloseButton: boolean,
     *     showPrefsButton: boolean,
     *     showMoveButton: boolean,
     *     showPinButton: boolean
     *   }
     * }
     *
     * @param {string} id Widget identifier
     * @returns {Promise<object|null>}
     */
    async getDescriptor(id) {
        if (!id)
            return null;

        await this._ensureLoadedAsync();
        const desc = this._widgets.get(id) ?? null;
        return desc ? this._cloneDescriptor(desc) : null;
    }

    /**
     * For HTML widgets, return the entry file (always index.html).
     *
     * @param {string} id Widget identifier
     * @returns {Promise<Gio.File|null>}
     */
    async getHtmlEntryFile(id) {
        const desc = await this.getDescriptor(id);
        if (!desc || desc.kind !== 'html')
            return null;

        const file = desc.dir.get_child('index.html');

        try {
            const info = file.query_info(
                'standard::type',
                Gio.FileQueryInfoFlags.NONE,
                null
            );
            if (info.get_file_type() === Gio.FileType.REGULAR)
                return file;
        } catch (e) {
            console.error(
                'WidgetRegistry: getHtmlEntryFile failed for',
                id,
                e
            );
        }

        return null;
    }

    get generation() {
        return this._generation;
    }

    reload() {
        this._generation++;
        this._loaded = false;
        this._loadingPromise = null;
        this._widgets.clear();
        this.preload();
    }

    // ---------------------------------------------------------------------
    // Internal
    // ---------------------------------------------------------------------

    _initPaths() {
        const mainApp = this._util.mainApp;
        const appId = mainApp?.get_application_id
            ? mainApp.get_application_id()
            : null;

        if (!appId) {
            console.error(
                'WidgetRegistry: application-id not available; ' +
                'widget paths will not be resolved.'
            );
            return;
        }

        this._appId = appId;

        // User root: $XDG_DATA_HOME/<app-id>/widgets
        try {
            const appDataDir = this._util.getAppUserDataDir();
            this._userRoot = appDataDir.get_child('widgets');
        } catch (e) {
            console.warn('WidgetRegistry: failed to resolve user root:', e);
        }

        // System roots: for each XDG data dir, <dir>/<app-id>/widgets
        try {
            const systemBaseDirs = GLib.get_system_data_dirs();

            this._systemRoots = systemBaseDirs.map(base => {
                return Gio.File.new_build_filenamev([
                    base,
                    this._appId,
                    'widgets',
                ]);
            });
        } catch (e) {
            console.warn('WidgetRegistry: failed to build system roots:', e);
            this._systemRoots = [];
        }
    }

    async _ensureLoadedAsync() {
        if (this._loaded)
            return;

        // Idempotent
        if (this._loadingPromise) {
            await this._loadingPromise;
            return;
        }

        const loadPromise = this._loadOnceAsync();
        this._loadingPromise = loadPromise;

        try {
            await loadPromise;
        } finally {
            this._loadingPromise = null;
        }
    }

    async _loadOnceAsync() {
        const newMap = new Map();

        this._loggedDuplicateIds = new Set();

        if (this._userRoot)
            await this._scanRootAsync(this._userRoot, true, newMap);

        for (const root of this._systemRoots)
            // eslint-disable-next-line no-await-in-loop
            await this._scanRootAsync(root, false, newMap);

        this._widgets = newMap;
        this._loaded = true;
    }

    /**
     * Async scan of a single root dir:
     *   <root>/<widgetId>/widget.json
     *
     * @param {Gio.File} root
     * @param {boolean} isUser
     * @param {Map<string,object>} outMap
     */
    async _scanRootAsync(root, isUser, outMap) {
        let info;
        try {
            info = root.query_info(
                'standard::type',
                Gio.FileQueryInfoFlags.NONE,
                null
            );
        } catch (e) {
            return;
        }

        if (info.get_file_type() !== Gio.FileType.DIRECTORY)
            return;

        let enumerator;
        try {
            enumerator = root.enumerate_children(
                'standard::name,standard::type',
                Gio.FileQueryInfoFlags.NONE,
                null
            );
        } catch (e) {
            console.error(
                'WidgetRegistry: enumerate_children failed for',
                root.get_path?.(),
                e
            );
            return;
        }

        try {
            while (true) {
                // eslint-disable-next-line no-await-in-loop
                const files = await this._nextFilesAsync(enumerator);
                if (!files.length)
                    break;

                for (const finfo of files) {
                    if (finfo.get_file_type() !== Gio.FileType.DIRECTORY)
                        continue;

                    const name = finfo.get_name();
                    const widgetDir = root.get_child(name);
                    const manifestFile =
                        widgetDir.get_child('widget.json');

                    let manifestInfo;
                    try {
                        manifestInfo = manifestFile.query_info(
                            'standard::type',
                            Gio.FileQueryInfoFlags.NONE,
                            null
                        );
                    } catch (e) {
                        continue;
                    }

                    if (manifestInfo.get_file_type() !== Gio.FileType.REGULAR)
                        continue;

                    const manifest =
                        // eslint-disable-next-line no-await-in-loop
                        await this._util.readJsonFile(manifestFile);
                    if (!manifest)
                        continue;

                    // ID must come from widget.json and must be valid.
                    const idRaw =
                        typeof manifest.id === 'string'
                            ? manifest.id.trim() : '';
                    const idOk =
                        !!idRaw && /^[A-Za-z0-9._-]+$/.test(idRaw);

                    if (!idOk) {
                        const mf =
                            manifestFile.get_path?.() ??
                            manifestFile.get_uri?.() ??
                            String(manifestFile);
                        console.warn(
                            `WidgetRegistry:
                            rejecting widget with invalid id in ${mf}`
                        );
                        continue;
                    }

                    const id = idRaw;
                    const kind = manifest.kind === 'gtk' ? 'gtk' : 'html';
                    const widgetName =
                        typeof manifest.name === 'string' &&
                            manifest.name.trim()
                            ? manifest.name.trim()
                            : id;
                    const description =
                        typeof manifest.description === 'string' &&
                            manifest.description.trim()
                            ? manifest.description.trim()
                            : id;
                    const author = manifest.author || '';
                    const version = manifest.version || '';
                    const icon = manifest.icon || '';

                    const defaultWidth =
                        Number.isFinite(manifest.defaultWidth)
                            ? Math.max(1, Math.floor(manifest.defaultWidth))
                            : 260;

                    const defaultHeight =
                        Number.isFinite(manifest.defaultHeight)
                            ? Math.max(1, Math.floor(manifest.defaultHeight))
                            : 160;

                    const defaultConfig = cloneJsonObject(
                        this._isObject(manifest.defaultConfig)
                            ? manifest.defaultConfig
                            : {},
                        {}
                    );

                    const prefs =
                        typeof manifest.prefs === 'string'
                            ? manifest.prefs
                            : null;

                    const backend =
                        this._isObject(manifest.backend)
                            ? manifest.backend
                            : null;
                    const pinnable = manifest.pinnable === true;

                    const chrome = this._normalizeChromePolicy(
                        manifest.chrome
                    );

                    const desc = {
                        id,
                        kind,
                        dir: widgetDir,
                        manifestFile,
                        isUser,
                        name: widgetName,
                        description,
                        author,
                        version,
                        icon,
                        defaultWidth,
                        defaultHeight,
                        defaultConfig,
                        prefs,
                        backend,
                        pinnable,
                        chrome,
                        hasBackend: !!backend,
                    };

                    // Resolve duplicates deterministically;
                    // log each duplicated id only once.

                    const existing = outMap.get(id);
                    if (existing) {
                        const replace = isUser && !existing.isUser;

                        this._logDuplicateIds(
                            id, existing, replace, widgetDir, isUser
                        );

                        if (replace)
                            outMap.set(id, desc);
                    } else {
                        outMap.set(id, desc);
                    }
                }
            }
        } catch (e) {
            console.error(
                'WidgetRegistry: error scanning root',
                root.get_path?.(),
                e
            );
        } finally {
            try {
                enumerator.close(null);
            } catch (e) {
                console.error(
                    'WidgetRegistry: error closing enumerator',
                    e
                );
            }
        }
    }

    _isObject(object) {
        const isObject =
            object !== null &&
            typeof object === 'object' &&
            !Array.isArray(object) &&
            Object.getPrototypeOf(object) === Object.prototype;

        return isObject;
    }

    _normalizeChromePolicy(policy) {
        const defaults = {
            showCloseButton: true,
            showPrefsButton: true,
            showMoveButton: true,
            showPinButton: true,
        };

        if (!this._isObject(policy))
            return defaults;

        return {
            showCloseButton:
                typeof policy.showCloseButton === 'boolean'
                    ? policy.showCloseButton
                    : defaults.showCloseButton,
            showPrefsButton:
                typeof policy.showPrefsButton === 'boolean'
                    ? policy.showPrefsButton
                    : defaults.showPrefsButton,
            showMoveButton:
                typeof policy.showMoveButton === 'boolean'
                    ? policy.showMoveButton
                    : defaults.showMoveButton,
            showPinButton:
                typeof policy.showPinButton === 'boolean'
                    ? policy.showPinButton
                    : defaults.showPinButton,
        };
    }

    _logDuplicateIds(id, existing, replace, widgetDir, isUser) {
        if (this._loggedDuplicateIds.has(id))
            return;

        const toPathString = file =>
            file?.get_path?.() ??
            file?.get_uri?.() ??
            String(file);

        const existingPath = toPathString(existing?.dir);
        const newPath = toPathString(widgetDir);
        const existingScope = existing?.isUser ? 'user' : 'system';
        const newScope = isUser ? 'user' : 'system';
        const action = replace ? 'using user override' : 'keeping first';

        console.warn(
            `WidgetRegistry: duplicate widget id "${id}": ` +
            `${existingPath} (${existingScope}) vs ` +
            `${newPath} (${newScope}) — ${action}`
        );
        this._loggedDuplicateIds.add(id);
    }

    _cloneDescriptor(desc) {
        if (!desc)
            return null;

        return {
            ...desc,
            defaultConfig: cloneJsonObject(desc.defaultConfig, {}),
            backend: desc.backend ? cloneJsonObject(desc.backend, null) : null,
            chrome: desc.chrome ? cloneJsonObject(desc.chrome, null) : null,
        };
    }

    _nextFilesAsync(enumerator) {
        const batchSize = 32;
        const cancelable = null;

        return new Promise((resolve, reject) => {
            enumerator.next_files_async(
                batchSize,
                GLib.PRIORITY_DEFAULT,
                cancelable,
                (src, res) => {
                    try {
                        const files = src.next_files_finish(res);
                        resolve(files ?? []);
                    } catch (e) {
                        reject(e);
                    }
                }
            );
        });
    }

    normalizeBackendSpec(desc, inst) {
        return this._normalizeBackendSpec(desc, inst);
    }

    /**
     * SHA-256 fingerprint of a widget backend, stable across logins: the
     * manifest's backend command/args/cwd/env exactly as written in
     * widget.json (not the PATH-resolved interpreter, which changes with
     * nvm/fnm etc.), plus the contents of the backend code:
     *  - the entry file: argv[0] if it is inside the widget folder,
     *    otherwise the first argv entry naming a file inside the folder
     *    (e.g. "backend.py" for ["python3", "backend.py"]). Data files named
     *    later in argv are not hashed;
     *  - every regular file in the widget folder and its subfolders that has
     *    a code extension (BACKEND_CODE_EXTENSIONS) or an executable bit, so
     *    helper modules the entry file imports are covered. Symlinks are
     *    skipped.
     * Files are hashed by path relative to the widget folder, in sorted
     * order; no absolute paths or timestamps are used, and data files the
     * backend writes (json, txt, db...) are left out. Backend consent is
     * bound to this value, so a changed command or backend code asks again.
     *
     * @param {object} desc widget descriptor
     * @returns {Promise<string|null>} null when no runnable backend resolves
     */
    async computeBackendFingerprint(desc) {
        // Instance-independent spec, only used to locate the entry file.
        const spec = this._normalizeBackendSpec(desc, null);
        if (!spec?.argv?.length)
            return null;

        const backend = desc.backend;
        const dirPath = desc.dir?.get_path?.();
        if (!dirPath)
            return null;

        const sep = GLib.DIR_SEPARATOR_S;
        const canonDir = GLib.canonicalize_filename(dirPath, null);
        const dirPrefix = canonDir.endsWith(sep) ? canonDir : `${canonDir}${sep}`;
        const cwdPath = spec.cwd || dirPath;

        // eslint-disable-next-line no-nested-ternary
        const rawArgs = Array.isArray(backend.args)
            ? backend.args
            : Array.isArray(backend.argv) ? backend.argv : [];

        const parts = [JSON.stringify({
            command: backend.command ?? null,
            args: rawArgs,
            cwd: backend.cwd ?? null,
            env: backend.env ?? null,
        })];

        // Path relative to the widget folder -> SHA-256 of its contents.
        const digests = new Map();

        for (const arg of spec.argv) {
            if (typeof arg !== 'string' || !arg.length)
                continue;

            const filePath = GLib.canonicalize_filename(arg, cwdPath);
            if (!filePath.startsWith(dirPrefix))
                continue;

            const file = Gio.File.new_for_path(filePath);
            try {
                const info = file.query_info(
                    'standard::type',
                    Gio.FileQueryInfoFlags.NONE,
                    null
                );
                if (info.get_file_type() !== Gio.FileType.REGULAR)
                    continue;

                digests.set(
                    filePath.slice(dirPrefix.length),
                    // eslint-disable-next-line no-await-in-loop
                    await this._hashFileContents(file)
                );
                // Entry file found; later argv files may be backend data.
                break;
            } catch (e) {
                // Missing/unreadable arguments are just not files.
            }
        }

        const codeFiles = new Map();
        await this._collectBackendCodeFiles(
            Gio.File.new_for_path(canonDir),
            '',
            codeFiles
        );

        for (const [relPath, file] of codeFiles) {
            if (digests.has(relPath))
                continue;

            try {
                // eslint-disable-next-line no-await-in-loop
                digests.set(relPath, await this._hashFileContents(file));
            } catch (e) {
                // Unreadable here; still record that the file exists.
                digests.set(relPath, 'unreadable');
            }
        }

        // Plain code unit order: the same in every locale.
        for (const relPath of [...digests.keys()].sort())
            parts.push(`${relPath}\n${digests.get(relPath)}`);

        return GLib.compute_checksum_for_string(
            GLib.ChecksumType.SHA256,
            parts.join('\n'),
            -1
        );
    }

    /**
     * Collect the backend code files below a widget folder: regular files
     * with a code extension or an executable bit. Subfolders are walked;
     * symlinks (to files or folders) are skipped.
     *
     * @param {Gio.File} dir folder to walk
     * @param {string} relDir its path relative to the widget folder
     * @param {Map<string,Gio.File>} out relative path -> file
     */
    async _collectBackendCodeFiles(dir, relDir, out) {
        let enumerator;
        try {
            enumerator = dir.enumerate_children(
                'standard::name,standard::type,unix::mode',
                Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS,
                null
            );
        } catch (e) {
            return;
        }

        const subdirs = [];
        try {
            while (true) {
                // eslint-disable-next-line no-await-in-loop
                const infos = await this._nextFilesAsync(enumerator);
                if (!infos.length)
                    break;

                for (const info of infos) {
                    try {
                        const child = enumerator.get_child(info);
                        const {keySegment, extensionName} =
                            this._backendEntryName(info, child);
                        const relPath = relDir
                            ? `${relDir}/${keySegment}` : keySegment;
                        const type = info.get_file_type();

                        if (type === Gio.FileType.DIRECTORY)
                            subdirs.push([child, relPath]);
                        else if (type === Gio.FileType.REGULAR &&
                            this._isBackendCodeFile(info, extensionName))
                            out.set(relPath, child);
                    } catch (entryError) {
                        console.error(
                            'WidgetRegistry: error inspecting backend entry in',
                            dir.get_uri?.(),
                            entryError
                        );
                    }
                }
            }
        } catch (e) {
            console.error(
                'WidgetRegistry: error listing backend files in',
                dir.get_uri?.(),
                e
            );
        } finally {
            try {
                enumerator.close(null);
            } catch (e) {}
        }

        for (const [subdir, relPath] of subdirs) {
            // eslint-disable-next-line no-await-in-loop
            await this._collectBackendCodeFiles(subdir, relPath, out);
        }
    }

    _backendEntryName(info, child) {
        try {
            const name = info.get_name();
            return {keySegment: name, extensionName: name};
        } catch (e) {
            // Non-UTF-8 entry name: use the URI-escaped last segment with a
            // trailing slash so it stays pure ASCII and cannot collide with a
            // literal '%xx' UTF-8 filename.
            const uri = child.get_uri();
            const slash = uri.lastIndexOf('/');
            const escaped = slash >= 0 ? uri.slice(slash + 1) : uri;
            return {keySegment: `${escaped}/`, extensionName: escaped};
        }
    }

    _isBackendCodeFile(info, name) {
        // Any executable bit (user, group or other).
        if (info.get_attribute_uint32('unix::mode') & 0o111)
            return true;

        const dot = name.lastIndexOf('.');
        return dot >= 0 &&
            BACKEND_CODE_EXTENSIONS.has(name.slice(dot + 1).toLowerCase());
    }

    /**
     * SHA-256 of a file's contents, read in chunks rather than all at once.
     *
     * @param {Gio.File} file file to hash
     * @returns {Promise<string>} hex digest
     */
    async _hashFileContents(file) {
        const stream = await new Promise((resolve, reject) => {
            file.read_async(GLib.PRIORITY_DEFAULT, null, (src, res) => {
                try {
                    resolve(src.read_finish(res));
                } catch (e) {
                    reject(e);
                }
            });
        });

        const checksum = new GLib.Checksum(GLib.ChecksumType.SHA256);
        try {
            while (true) {
                // eslint-disable-next-line no-await-in-loop
                const bytes = await new Promise((resolve, reject) => {
                    stream.read_bytes_async(
                        FINGERPRINT_CHUNK_SIZE,
                        GLib.PRIORITY_DEFAULT,
                        null,
                        (src, res) => {
                            try {
                                resolve(src.read_bytes_finish(res));
                            } catch (e) {
                                reject(e);
                            }
                        }
                    );
                });
                if (!bytes.get_size())
                    break;

                checksum.update(bytes.toArray());
            }
        } finally {
            try {
                stream.close(null);
            } catch (e) {}
        }

        return checksum.get_string();
    }

    _normalizeBackendSpec(desc, inst) {
        const b = desc?.backend;
        if (!b || typeof b !== 'object')
            return null;

        const dirFile = desc.dir;
        const dirPath = dirFile?.get_path?.();
        if (!dirFile || !dirPath)
            return null;

        const argv = this._buildBackendArgv(b, dirFile);
        if (!argv?.length) {
            console.error(
                'WidgetRegistry: backend argv missing/invalid for widget',
                desc?.id ?? '<unknown>'
            );
            return null;
        }

        const cwd = this._resolveBackendCwd(b, dirFile, dirPath);

        const envOverrides =
            b.env && typeof b.env === 'object' ? b.env : null;

        const env = {
            DING_WIDGET_ID: String(inst?.widgetId ?? ''),
            DING_INSTANCE_ID: String(inst?.instanceId ?? ''),
        };

        if (envOverrides) {
            for (const [key, value] of Object.entries(envOverrides)) {
                if (typeof key !== 'string')
                    continue;
                if (value === undefined)
                    continue;
                env[key] = typeof value === 'string'
                    ? value
                    : String(value);
            }
        }

        return {
            argv,
            cwd,
            env,
        };
    }

    _buildBackendArgv(backend, dirFile) {
        const cmd = backend?.command;
        if (typeof cmd !== 'string' || cmd.length === 0)
            return null;

        // eslint-disable-next-line no-nested-ternary
        const args = Array.isArray(backend.args)
            ? backend.args.filter(a => typeof a === 'string')
            : Array.isArray(backend.argv)
                ? backend.argv.filter(a => typeof a === 'string')
                : [];

        // Resolve argv[0] to an absolute path if it isn't already.
        let argv0 = null;

        if (cmd.startsWith('/')) {
            argv0 = cmd;
        } else if (cmd.includes('/')) {
            const f = dirFile.resolve_relative_path
                ? dirFile.resolve_relative_path(cmd)
                : dirFile.get_child(cmd);
            argv0 = f?.get_path?.() ?? null;
        } else {
            argv0 = GLib.find_program_in_path(cmd);
            if (!argv0) {
                const f = dirFile.resolve_relative_path
                    ? dirFile.resolve_relative_path(cmd)
                    : dirFile.get_child(cmd);
                argv0 = f?.get_path?.() ?? null;
            }
        }

        if (!argv0)
            return null;

        return [argv0, ...args];
    }

    _resolveBackendCwd(backend, dirFile, fallbackDirPath) {
        const cwdRel =
            typeof backend?.cwd === 'string' && backend.cwd.length
                ? backend.cwd
                : '.';

        const cwdFile = dirFile.resolve_relative_path
            ? dirFile.resolve_relative_path(cwdRel)
            : dirFile.get_child(cwdRel);
        return cwdFile?.get_path?.() ?? fallbackDirPath;
    }
};
