/* eslint-env node */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {test} = require('node:test');

function loadModule(relPath, exportExpr, globals = {}) {
    const source = fs.readFileSync(path.join(__dirname, '..', relPath), 'utf8')
        .replace(/^import[\s\S]*?;\n/gm, '')
        .replace(/^export\s+\{[^}]*\};\n/gm, '');
    return vm.runInNewContext(`${source}\n(${exportExpr})`, globals, {
        filename: relPath,
    });
}

test('DesktopIconItem forwards nPress, gates untrusted .desktop Icon=, and guards null container', async () => {
    class MockPicture {
        vfunc_snapshot() {}
    }
    const {DesktopIconItem, DesktopIconPicture} = loadModule(
        'app/desktopIconItem.js',
        '{DesktopIconItem, DesktopIconPicture}',
        {
            GObject: {registerClass: cls => cls},
            Gtk: {Picture: MockPicture},
            Gio: {
                Cancellable: class {
                    constructor() {
                        this._cancelled = false;
                    }

                    cancel() {
                        this._cancelled = true;
                    }

                    is_cancelled() {
                        return this._cancelled;
                    }
                },
            },
            GLib: {source_remove() {}},
            _: s => s,
        }
    );

    const releasedArgs = [];
    const item = Object.assign(Object.create(DesktopIconItem.prototype), {
        _doButtonOneReleased: (...args) => releasedArgs.push(args),
        _lastClickButton: 1,
        container: null,
        _grid: null,
        _x1: 10,
        _y1: 20,
        width: 40,
        height: 50,
    });

    item._onReleaseButton({get_current_button: () => 1}, 2, 100, 200, 10, 20, true, false);
    assert.deepEqual(releasedArgs, [[1, 2, 100, 200, 10, 20, true, false]]);

    assert.doesNotThrow(() => {
        item.opacity = 0.5;
    });
    assert.deepEqual(Array.from(item.getCoordinates()), [10, 20, 49, 69, null]);

    // Untrusted .desktop file must NOT use Icon= from desktopFile
    const iconCalls = [];
    const paintables = [];
    const untrustedItem = Object.assign(Object.create(DesktopIconItem.prototype), {
        _destroying: false,
        _icon: {set_paintable: p => paintables.push(p)},
        _label: {add_css_class() {}, remove_css_class() {}},
        _fileInfo: {
            get_attribute_as_string: () => null,
            get_icon: () => 'default-gicon',
        },
        _fileTypeEnum: 0,
        Enums: {FileType: {USER_DIRECTORY_TRASH: 99}},
        Prefs: {showImageThumbnails: false},
        thumbnailFile: null,
        _isBrokenSymlink: false,
        trustedDesktopFile: false,
        _desktopFile: {
            has_key: k => k === 'Icon',
            get_string: () => 'spoofed-bank-icon',
        },
        _createEmblemedIcon: (icon, name) => {
            iconCalls.push([icon, name]);
            return `paintable:${icon}:${name}`;
        },
        _getDefaultIcon: () => 'default-gicon',
        _isCancellationError: () => false,
    });

    await untrustedItem._updateIcon();
    assert.deepEqual(iconCalls, [['default-gicon', null]]);

    // Trusted .desktop file uses Icon=
    iconCalls.length = 0;
    untrustedItem.trustedDesktopFile = true;
    await untrustedItem._updateIcon();
    assert.deepEqual(iconCalls, [[null, 'spoofed-bank-icon']]);

    // DesktopIconPicture skips _snapshotCallback when layout metrics are unchanged
    let callbackCount = 0;
    const metrics = {
        width: 48,
        height: 48,
        x: 10,
        y: 20,
        grid: 'g1',
        gridX: 0,
        gridY: 0,
        iconWidth: 48,
        iconHeight: 48,
        labelWidth: 40,
        labelHeight: 16,
        containerWidth: 64,
        containerHeight: 72,
    };
    const pic = new DesktopIconPicture();
    pic.get_width = () => metrics.width;
    pic.get_height = () => metrics.height;
    pic._getLayoutMetrics = () => ({...metrics});
    pic._snapshotCallback = () => {
        callbackCount += 1;
    };

    pic.vfunc_snapshot({});
    pic.vfunc_snapshot({});
    assert.equal(callbackCount, 1);

    metrics.x = 30;
    pic.vfunc_snapshot({});
    assert.equal(callbackCount, 2);
});

test('FileItemIcon permission toggling preserves group/other privacy and updates _execLine', async () => {
    const FileItemIconWithInfo = loadModule('app/fileItemIcon.js', 'FileItemIcon', {
        DesktopIconItem: class {},
        Gdk: {DragAction: {COPY: 1, MOVE: 2, LINK: 4, ASK: 8}},
        Gio: {
            FILE_ATTRIBUTE_UNIX_MODE: 'unix::mode',
            FileQueryInfoFlags: {NONE: 0},
            Cancellable: class {
                constructor() {
                    this._cancelled = false;
                }

                cancel() {
                    this._cancelled = true;
                }

                is_cancelled() {
                    return this._cancelled;
                }
            },
            FileInfo: class {
                set_attribute_uint32(attr, value) {
                    this.attr = attr;
                    this.value = value;
                }
            },
        },
        GLib: {PRIORITY_DEFAULT: 0},
        _: s => s,
    });

    const Enums = {
        UnixPermissions: {
            S_IXUSR: 0o100,
            S_IRGRP: 0o040,
            S_IXGRP: 0o010,
            S_IROTH: 0o004,
            S_IXOTH: 0o001,
        },
        FileType: {NONE: 0},
    };

    await Promise.all([
        [0o600, 0o700],
        [0o640, 0o750],
        [0o644, 0o755],
    ].map(async ([initialMode, expectedMode]) => {
        const written = [];
        const icon = Object.assign(Object.create(FileItemIconWithInfo.prototype), {
            Enums,
            _destroying: false,
            _unixmode: initialMode,
            _attributeCanExecute: false,
            _label: {},
            container: {},
            _setFileAttributes: info => {
                written.push(info.value);
                return Promise.resolve();
            },
            _updateName() {},
        });
        Object.defineProperty(icon, 'metadataTrusted', {get: () => true});
        await icon.onAllowDisallowLaunchingClicked();
        assert.deepEqual(written, [expectedMode]);
    }));

    // Verify _execLine updates during _updateMetadataFromFileInfo
    const metaIcon = Object.assign(Object.create(FileItemIconWithInfo.prototype), {
        Enums: {
            UnixPermissions: {
                S_IWOTH: 0o002,
                S_IWGRP: 0o020,
                S_IXUSR: 0o100,
            },
            FileType: {NONE: 0},
        },
        _file: {
            get_path: () => '/home/user/Desktop/script.sh',
            get_uri: () => 'file:///home/user/Desktop/script.sh',
        },
        _fileExtra: 0,
        _isDesktopFile: false,
        _execLine: 'old-exec',
    });
    const fakeInfo = {
        get_attribute_uint32: attr => attr === 'unix::mode' ? 0o700 : 1000,
        get_attribute_boolean: () => true,
        get_attribute_string: () => null,
        get_attribute_as_string: () => null,
        get_content_type: () => 'application/x-shellscript',
        get_file_type: () => 1,
        get_is_symlink: () => false,
        get_size: () => 12,
        get_attribute_uint64: () => 100,
        get_name: () => 'script.sh',
        get_display_name: () => 'script.sh',
        get_edit_name: () => 'script.sh',
        has_attribute: () => false,
    };
    const metaIconLoaded = loadModule('app/fileItemIcon.js', 'FileItemIcon', {
        DesktopIconItem: class {},
        Gdk: {DragAction: {COPY: 1, MOVE: 2, LINK: 4, ASK: 8}},
        Gio: {
            FILE_ATTRIBUTE_UNIX_MODE: 'unix::mode',
            FILE_ATTRIBUTE_UNIX_UID: 'unix::uid',
            FILE_ATTRIBUTE_UNIX_GID: 'unix::gid',
            FILE_ATTRIBUTE_ACCESS_CAN_EXECUTE: 'access::can-execute',
            FILE_ATTRIBUTE_ACCESS_CAN_WRITE: 'access::can-write',
            FILE_ATTRIBUTE_ACCESS_CAN_READ: 'access::can-read',
            FILE_ATTRIBUTE_ACCESS_CAN_RENAME: 'access::can-rename',
            FILE_ATTRIBUTE_ACCESS_CAN_DELETE: 'access::can-delete',
            FILE_ATTRIBUTE_ACCESS_CAN_TRASH: 'access::can-trash',
            FILE_ATTRIBUTE_STANDARD_CONTENT_TYPE: 'standard::content-type',
            FILE_ATTRIBUTE_STANDARD_TYPE: 'standard::type',
            FILE_ATTRIBUTE_STANDARD_IS_SYMLINK: 'standard::is-symlink',
            FILE_ATTRIBUTE_STANDARD_SYMLINK_TARGET: 'standard::symlink-target',
            FILE_ATTRIBUTE_STANDARD_SIZE: 'standard::size',
            FILE_ATTRIBUTE_TIME_MODIFIED: 'time::modified',
            FILE_ATTRIBUTE_STANDARD_NAME: 'standard::name',
            FILE_ATTRIBUTE_STANDARD_DISPLAY_NAME: 'standard::display-name',
            FILE_ATTRIBUTE_STANDARD_EDIT_NAME: 'standard::edit-name',
            FileType: {DIRECTORY: 2},
            content_type_is_a: () => false,
        },
        GLib: {
            get_user_name: () => 'user',
        },
        _: s => s,
    });
    const m = Object.assign(Object.create(metaIconLoaded.prototype), metaIcon, {
        FileUtils: {getPathOrNull: f => f.get_path()},
        _getExecLine: () => '/home/user/Desktop/script.sh',
    });
    m._updateMetadataFromFileInfo(fakeInfo);
    assert.equal(m._execLine, '/home/user/Desktop/script.sh');
});

test('DBusUtils fixes: export_handle false, ProxyManager races/listeners, _parseXML exact match, RemoteFileOperationsManager', async () => {
    const {
        ProxyManager,
        DBusManager,
        PlatformDataManager,
        RemoteFileOperationsManager,
    } = loadModule(
        'app/utils/dbusUtils.js',
        '{ProxyManager, DBusManager, PlatformDataManager, RemoteFileOperationsManager}',
        {
            imports: {
                signals: {
                    addSignalMethods(proto) {
                        proto.emit = function (sig, ...args) {
                            this._emitted = this._emitted || [];
                            this._emitted.push([sig, ...args]);
                        };
                    },
                },
            },
            GdkWayland: {WaylandToplevel: class {}},
            Gdk: {CURRENT_TIME: 0},
            Gio: {
                DBusProxyFlags: {DO_NOT_AUTO_START_AT_CONSTRUCTION: 4},
                DBus: {session: 'session', system: 'system'},
                DBusProxy: {
                    makeProxyWrapper: () => class {
                        constructor(_bus, _svc, _obj, cb) {
                            this._cb = cb;
                            this._signals = [];
                            this._disconnected = [];
                            globalThis.__pendingProxies.push(this);
                        }

                        connect(sig, fn) {
                            this._signals.push([sig, fn]);
                            return this._signals.length;
                        }

                        disconnect(id) {
                            this._disconnected.push(id);
                        }

                        connectSignal(sig, fn) {
                            this._signals.push([`dbus:${sig}`, fn]);
                            return this._signals.length;
                        }

                        disconnectSignal(id) {
                            this._disconnected.push(id);
                        }
                    },
                },
            },
            GLib: {
                Variant: class {},
                timeout_add: () => 1,
                source_remove() {},
            },
            DBusInterfaces: {DBusInterfaces: {}},
            _: s => s,
            console: {log() {}, error() {}},
        }
    );

    // 1. PlatformDataManager._acquireHandle rejects immediately when export_handle returns false
    const pdm = new PlatformDataManager();
    await assert.rejects(
        () => pdm._acquireHandle({export_handle: () => false}),
        /Could not export Wayland surface/
    );

    // 2. _parseXML exact interface name matching (must not match org.example.Foo2 for org.example.Foo)
    const xml = `<node>
        <interface name="org.example.Foo2"><method name="Wrong"/></interface>
        <interface name="org.example.Foo"><method name="Right"/></interface>
    </node>`;
    const xmlParser = Object.create(DBusManager.prototype);
    const parsed = xmlParser._parseXML(xml, 'org.example.Foo');
    assert.ok(parsed.includes('method name="Right"'));
    assert.ok(!parsed.includes('method name="Wrong"'));

    // 3. ProxyManager: multiple listeners per signal + stale async proxy ignored + old signals disconnected
    globalThis.__pendingProxies = [];
    let available = true;
    const listeners = [];
    const fakeDbusManager = {
        connect: (_sig, cb) => {
            listeners.push(cb);
            return listeners.length;
        },
        disconnect() {},
        checkIsAvailable: () => available,
        getInterface: () => '<node><interface name="org.test.Iface"/></node>',
        doNotify() {},
    };
    const pm = new ProxyManager(
        fakeDbusManager, 'org.test.Svc', '/org/test', 'org.test.Iface',
        false, null, true, true
    );
    const l1 = () => {};
    const l2 = () => {};
    pm.connectToProxy('g-properties-changed', l1);
    pm.connectToProxy('g-properties-changed', l2);

    assert.equal(globalThis.__pendingProxies.length, 1);
    const staleProxy = globalThis.__pendingProxies[0];

    // Service drops before first proxy finishes, then comes back
    available = false;
    await pm._makeProxy(true);
    available = true;
    const secondPromise = pm._makeProxy(true);
    assert.equal(globalThis.__pendingProxies.length, 2);
    const freshProxy = globalThis.__pendingProxies[1];

    // Resolve stale first: must be ignored
    staleProxy._cb(staleProxy, null);
    assert.equal(pm.proxyNoCheck, null);

    // Resolve fresh: must attach BOTH listeners
    freshProxy._cb(freshProxy, null);
    await secondPromise;
    assert.equal(pm.proxyNoCheck, freshProxy);
    assert.equal(freshProxy._signals.length, 2);

    // Destroy disconnects all proxy signals
    pm.destroy();
    assert.deepEqual(freshProxy._disconnected, [1, 2]);
    delete globalThis.__pendingProxies;

    // 4. RemoteFileOperationsManager: _invokeFileOperation calls callback(null, e) on error & UndoStatus safe
    const opCallbacks = [];
    const extractCalls = [];
    const rfom = Object.assign(Object.create(RemoteFileOperationsManager.prototype), {
        fileOperationsManager: {
            proxy: {
                MoveURIsRemote() {
                    throw new Error('boom');
                },
            },
            proxyNoCheck: null,
        },
        gnomeArchiveManager: {
            proxy: {
                ExtractRemote: (...args) => extractCalls.push(args),
            },
        },
        createPlatformData: () => Promise.resolve({
            data: {},
            freePlatformData() {},
        }),
    });
    assert.equal(rfom.UndoStatus(), 0);
    await rfom.MoveURIsRemote(['file:///a'], 'file:///b', null, (res, err) => {
        opCallbacks.push([res, err?.message]);
    });
    assert.deepEqual(opCallbacks, [[null, 'boom']]);

    rfom.ExtractRemote('file:///a.zip', 'file:///dest', false);
    assert.equal(extractCalls[0][2], false);
    rfom.ExtractRemote('file:///a.zip', 'file:///dest', true);
    assert.equal(extractCalls[1][2], true);
});

test('GsConnectSendFileOperationsManager keys devices by objectPath and handles null proxy safely', () => {
    const activated = [];
    const GsConnect = loadModule(
        'app/utils/gsConnect.js',
        'GsConnectSendFileOperationsManager',
        {
            Gio: {
                DBusCallFlags: {NO_AUTO_START: 1},
                DBusActionGroup: {
                    get: (_conn, _svc, objectPath) => ({
                        get_action_enabled: () => true,
                        activate_action: (name, variant) =>
                            activated.push([objectPath, name, variant]),
                    }),
                },
                SimpleAction: class {
                    connect() {}
                },
            },
            GLib: {
                PRIORITY_DEFAULT: 0,
                VariantType: class {},
                Variant: {new: (sig, val) => ({sig, val})},
                timeout_add: () => 1,
                source_remove() {},
            },
            console: {error() {}},
        }
    );

    const mgr = Object.assign(Object.create(GsConnect.prototype), {
        gsConnectServiceName: 'org.gnome.Shell.Extensions.GSConnect',
        gsConnectDevices: {},
        devices: {},
        gsConnectProxy: null,
        signalID: 5,
        _nameOwnerSignalId: 6,
    });

    // _stopService with null proxy must not throw and must reset signal IDs
    assert.doesNotThrow(() => mgr._stopService());
    assert.equal(mgr.signalID, 0);
    assert.equal(mgr._nameOwnerSignalId, 0);
    assert.equal(mgr._get_devices(), false);

    // Two devices with the SAME display name on different object paths must coexist
    const proxy = {
        get_connection: () => ({}),
        call_finish: () => ({
            recursiveUnpack: () => [{
                '/dev/1': {'org.gnome.Shell.Extensions.GSConnect.Device': {Name: 'Pixel'}},
                '/dev/2': {'org.gnome.Shell.Extensions.GSConnect.Device': {Name: 'Pixel'}},
            }],
        }),
    };
    mgr.gsConnectProxy = proxy;
    mgr._get_managed_objects(proxy, {});
    assert.equal(mgr._get_devices(), true);
    assert.deepEqual(Object.keys(mgr.devices).sort(), ['/dev/1', '/dev/2']);

    // Sending to a disconnected device does not throw
    mgr.sendablefiles = [{get_uri: () => 'file:///tmp/a.txt'}];
    assert.doesNotThrow(() => mgr._send_files('/dev/missing'));
    mgr._send_files('/dev/2');
    assert.equal(activated.length, 1);
    assert.equal(activated[0][0], '/dev/2');
});

test('DesktopIconsUtil: trySpawn filters env by default, ZIP magic check, and _isLauncherForApp rejects wrappers', async () => {
    const spawned = [];
    const DesktopIconsUtil = loadModule(
        'app/utils/desktopIconsUtil.js',
        'DesktopIconsUtil',
        {
            GLib: {
                get_environ: () => ['PATH=/usr/bin', 'WAYLAND_SOCKET=9'],
                spawn_async: (_wd, argv, env) => {
                    spawned.push({argv, env});
                    return [true, 123];
                },
                spawn_sync: (_wd, argv, env) => {
                    spawned.push({argv, env});
                    return [true, 123];
                },
                SpawnFlags: {
                    SEARCH_PATH: 1,
                    DO_NOT_REAP_CHILD: 2,
                    STDOUT_TO_DEV_NULL: 4,
                    STDERR_TO_DEV_NULL: 8,
                },
                SpawnError: {NOENT: 8},
                PRIORITY_DEFAULT: 0,
                child_watch_add() {},
                path_get_basename: p => path.basename(p),
            },
            DesktopAppInfo: {
                new_from_filename: p => globalThis.__mockAppInfos[p] ?? null,
            },
            Gio: {
                IOErrorEnum: {CANCELLED: 19},
            },
            WebUtils: {},
            _: s => s,
            console: {log() {}, error() {}},
        }
    );

    const util = Object.assign(Object.create(DesktopIconsUtil.prototype), {
        FileUtils: {getPathOrNull: () => '/tmp/archive.zip'},
    });
    util.trySpawn('/tmp', ['echo', 'hi'], null, false);
    assert.equal(spawned.length, 1);
    assert.ok(!spawned[0].env.some(e => e.startsWith('WAYLAND_SOCKET=')));
    assert.ok(spawned[0].env.includes('PATH=/usr/bin'));

    // ZIP encryption check must reject non-ZIP magic and short buffers
    util.readFileBytesAsync = () =>
        Promise.resolve(new Uint8Array([0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x01]));
    assert.equal(await util.checkIfZipEncrypted({}), false);

    util.readFileBytesAsync = () =>
        Promise.resolve(new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00]));
    assert.equal(await util.checkIfZipEncrypted({}), false);

    util.readFileBytesAsync = () =>
        Promise.resolve(new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x01, 0x00]));
    assert.equal(await util.checkIfZipEncrypted({}), true);

    // _isLauncherForApp must NOT consider two different flatpak apps equal
    const flatpakA = {
        get_executable: () => '/usr/bin/flatpak',
        get_commandline: () => '/usr/bin/flatpak run org.app.A',
    };
    const flatpakB = {
        get_executable: () => '/usr/bin/flatpak',
        get_commandline: () => '/usr/bin/flatpak run org.app.B',
    };
    const flatpakNoCmd = {
        get_executable: () => '/usr/bin/flatpak',
        get_commandline: () => null,
    };
    const flatpakACopy = {
        get_executable: () => '/usr/bin/flatpak',
        get_commandline: () => '/usr/bin/flatpak run org.app.A',
    };
    globalThis.__mockAppInfos = {
        '/desk/b.desktop': flatpakB,
        '/desk/nocmd.desktop': flatpakNoCmd,
        '/desk/copy.desktop': flatpakACopy,
    };
    try {
        assert.equal(
            util._isLauncherForApp({get_path: () => '/desk/b.desktop'}, flatpakA),
            false
        );
        assert.equal(
            util._isLauncherForApp({get_path: () => '/desk/nocmd.desktop'}, flatpakNoCmd),
            false
        );
        assert.equal(
            util._isLauncherForApp({get_path: () => '/desk/copy.desktop'}, flatpakA),
            true
        );
    } finally {
        delete globalThis.__mockAppInfos;
    }
});

test('AutoAr prefers PAX/GNUTAR over USTAR and handles missing GnomeAutoar', () => {
    const notifications = [];
    const AutoArMissing = loadModule('app/autoAr.js', 'AutoAr', {
        GnomeAutoar: undefined,
        Gio: {File: {prototype: {}}, _promisify() {}},
        imports: {system: {version: 18000}, signals: {addSignalMethods() {}}},
        _: s => s,
    });
    const instMissing = Object.assign(Object.create(AutoArMissing.prototype), {
        _desktopManager: {
            dbusManager: {doNotify: (...args) => notifications.push(args)},
        },
    });
    assert.equal(instMissing.checkAutoAr(), false);
    assert.equal(notifications.length, 1);

    const Format = {ZIP: 1, TAR: 2, PAX: 3, GNUTAR: 4, USTAR: 5};
    const Filter = {NONE: 1, GZIP: 2};
    const AutoAr = loadModule('app/autoAr.js', 'AutoAr', {
        GnomeAutoar: {
            Format,
            Filter,
            format_last: () => 5,
            filter_last: () => 2,
            format_is_valid: f => f >= 1 && f <= 5,
            filter_is_valid: f => f >= 1 && f <= 2,
            format_get_extension: f => f === Format.ZIP ? 'zip' : 'tar',
            filter_get_extension: f => f === Filter.GZIP ? 'gz' : null,
            format_filter_get_extension: (fmt, flt) =>
                fmt >= Format.TAR && flt === Filter.GZIP ? '.tar.gz' : null,
        },
        Gio: {File: {prototype: {}}, _promisify() {}},
        imports: {system: {version: 18000}, signals: {addSignalMethods() {}}},
        _: s => s,
    });

    const inst = Object.create(AutoAr.prototype);
    inst._refreshExtensions();
    assert.equal(inst.getFormatAndFilterForExtension('tar').format, Format.PAX);
    assert.equal(inst.getFormatAndFilterForExtension('.tar.gz').format, Format.PAX);
});

test('ThumbnailLoader collects all pixbuf MIME types and avoids fallback when canThumbnail is true', async () => {
    const {ThumbnailLoader, PIXBUF_CONTENT_TYPES} = loadModule(
        'app/thumbnails.js',
        '{ThumbnailLoader, PIXBUF_CONTENT_TYPES}',
        {
            GnomeDesktop: {
                DesktopThumbnailFactory: {prototype: {}},
                DesktopThumbnailSize: {LARGE: 1},
            },
            GdkPixbuf: {
                Pixbuf: {
                    get_formats: () => [
                        {get_mime_types: () => ['image/jpeg', 'image/pjpeg']},
                        {get_mime_types: () => ['image/png']},
                    ],
                },
            },
            Gio: {_promisify() {}, IOErrorEnum: {CANCELLED: 19}},
            GLib: {},
        }
    );

    assert.equal(PIXBUF_CONTENT_TYPES.has('image/jpeg'), true);
    assert.equal(PIXBUF_CONTENT_TYPES.has('image/pjpeg'), true);
    assert.equal(PIXBUF_CONTENT_TYPES.has('image/png'), true);

    let fallbackCalls = 0;
    const loader = Object.assign(Object.create(ThumbnailLoader.prototype), {
        _thumbnailFactory: {lookup: () => null},
        canThumbnail: () => true,
        _generateThumbnail: () => Promise.resolve(null),
        _createFallBackThumbnailAsync: () => {
            fallbackCalls += 1;
            return Promise.resolve('/tmp/fallback.png');
        },
        _getStandardThumbnail: () => Promise.resolve(null),
    });

    const result = await loader.getThumbnail({
        uri: 'file:///tmp/slow.mp4',
        modifiedTime: 100,
    }, {is_cancelled: () => false});

    assert.equal(result, null);
    assert.equal(fallbackCalls, 0);
});

test('AskRenamePopup rejects dangerous filenames synchronously', () => {
    const AskRenamePopup = loadModule('app/askRenamePopup.js', 'AskRenamePopup', {
        Gtk: {},
        Gio: {},
        _: s => s,
    });

    const popup = Object.create(AskRenamePopup.prototype);
    assert.equal(popup._isValidName(''), false);
    assert.equal(popup._isValidName('.'), false);
    assert.equal(popup._isValidName('..'), false);
    assert.equal(popup._isValidName('a/b'), false);
    assert.equal(popup._isValidName('a\0b'), false);
    assert.equal(popup._isValidName('notes.txt'), true);
    assert.doesNotThrow(() => popup.close());
});

test('DesktopDropOperations handles null coordinates, trims empty URI lines, and handles per-file fsId errors', async () => {
    const DesktopDropOperations = loadModule(
        'app/desktopDropOperations.js',
        'DesktopDropOperations',
        {
            Gdk: {DragAction: {NONE: 0, COPY: 1, MOVE: 2}},
            Gio: {
                File: {
                    new_for_uri: uri => ({uri, get_path: () => uri.replace('file://', '')}),
                },
                IOErrorEnum: {NOT_FOUND: 1, PERMISSION_DENIED: 14},
            },
            GLib: {
                Uri: {
                    peek_scheme: r => /^[a-z]+:\/\//.test(r) ? 'file' : null,
                },
                filename_to_uri: (p, _h) => `file://${p}`,
            },
            _: s => s,
            console: {log() {}, error() {}},
        }
    );

    const copied = [];
    const moved = [];
    const notified = [];
    const ops = Object.assign(Object.create(DesktopDropOperations.prototype), {
        _Prefs: {keepArranged: false, keepStacked: false},
        _Enums: {
            DndTargetInfo: {
                GNOME_ICON_LIST: 1,
                DING_ICON_LIST: 2,
                URI_LIST: 3,
            },
        },
        _DBusUtils: {
            RemoteFileOperations: {
                CopyURIsRemote: (...args) => copied.push(args),
                MoveURIsRemote: (...args) => moved.push(args),
            },
        },
        _dbusManager: {
            doNotify: (...args) => notified.push(args),
        },
        _positionsForExistingFiles: {},
        _positionsForNewFiles: {},
        _desktopManager: {
            getCurrentSelection: () => [{
                fileName: 'a.txt',
                savedCoordinates: null,
                normalCoordinates: null,
                monitorIndex: 0,
            }],
            currentWorkingList: [{
                fileName: 'b.txt',
                savedCoordinates: null,
                normalCoordinates: null,
                monitorIndex: 0,
            }],
            desktopDir: {get_uri: () => 'file:///home/user/Desktop'},
            pendingPlacement: {remember() {}},
        },
    });

    assert.doesNotThrow(() => ops.rememberSelectedFilePositionsForUndo());
    assert.doesNotThrow(() => ops._preserveExistingFilePositions());
    assert.deepEqual(
        Array.from(ops.fileURIsFromReferences('  /tmp/a.txt \r\n\r\n   \n/tmp/b.txt\n')),
        ['file:///tmp/a.txt', 'file:///tmp/b.txt']
    );

    // Missing file returns NONE without invoking copy/move
    ops._getDestinationFsId = () => Promise.resolve('fs-dest');
    ops._getFsId = file => {
        if (file.uri === 'file:///missing')
            return Promise.resolve(null);
        if (file.uri === 'file:///bad') {
            const err = new Error('denied');
            err.matches = (_dom, code) => code === 14;
            return Promise.reject(err);
        }
        return Promise.resolve('fs-dest');
    };
    const missingAction = await ops.copyOrMoveUris(
        ['file:///missing'], 'file:///home/user/Desktop', null
    );
    assert.equal(missingAction, 0);
    assert.equal(copied.length, 0);
    assert.equal(moved.length, 0);
    assert.equal(notified.length, 1);

    // Non-NOT_FOUND _getFsId error falls back to COPY per-file without aborting batch
    const errAction = await ops.copyOrMoveUris(
        ['file:///bad'], 'file:///home/user/Desktop', null
    );
    assert.equal(errAction, 1);
    assert.equal(copied.length, 1);
    assert.deepEqual(Array.from(copied[0][0]), ['file:///bad']);
});

test('TemplatesScriptsManager rejects home dir via Gio.File.equal and prevents stale cancelled scan from clearing menu', async () => {
    let createdMonitors = 0;
    const TemplatesScriptsManager = loadModule(
        'app/templatesScriptsManager.js',
        'TemplatesScriptsManager',
        {
            Gio: {
                File: {
                    new_for_path: p => ({
                        path: p,
                        equal: other => other.path === p,
                        get_uri: () => `file://${p}`,
                        monitor_directory: () => {
                            createdMonitors += 1;
                            return {set_rate_limit() {}, connect: () => 1, disconnect() {}, cancel() {}};
                        },
                    }),
                },
                FileMonitorFlags: {WATCH_MOVES: 2},
                Cancellable: class {
                    constructor() {
                        this._cancelled = false;
                    }

                    cancel() {
                        this._cancelled = true;
                    }

                    is_cancelled() {
                        return this._cancelled;
                    }
                },
                IOErrorEnum: {CANCELLED: 19, NOT_FOUND: 1},
            },
            GLib: {get_home_dir: () => '/home/user'},
            console: {log() {}, error() {}},
        }
    );

    const homeFile = {
        path: '/home/user',
        equal: other => other.path === '/home/user',
    };
    const homeMgr = new TemplatesScriptsManager(homeFile, () => true, {
        appName: 'app.test',
        FileUtils: {},
        Enums: {},
    });
    assert.equal(homeMgr._entriesDir, null);
    assert.equal(createdMonitors, 0);

    // Cancellation race: slow first scan resolves after fast second scan
    let resolveFirst;
    let scanIndex = 0;
    const mgr = Object.assign(Object.create(TemplatesScriptsManager.prototype), {
        _destroyed: false,
        _entriesDir: {path: '/home/user/Templates'},
        _entriesEnumerateCancellable: null,
        _entriesDirMonitors: [],
        _scanGeneration: 0,
        gioMenu: null,
        _entries: [],
        _processDirectory() {
            scanIndex += 1;
            if (scanIndex === 1) {
                return new Promise(resolve => {
                    resolveFirst = resolve;
                });
            }
            return Promise.resolve([[['doc']], {menu: 'second'}]);
        },
    });

    const first = mgr.updateEntries();
    const second = mgr.updateEntries();
    await second;
    assert.deepEqual(mgr.gioMenu, {menu: 'second'});

    // Stale first scan resolves with null/empty: must NOT clobber second scan's gioMenu
    resolveFirst(null);
    await first;
    assert.deepEqual(mgr.gioMenu, {menu: 'second'});
});

test('GnomeShellDrag skips redundant D-Bus target polls when coordinates are unchanged', async () => {
    const GnomeShellDrag = loadModule(
        'app/gnomeShellDragDrop.js',
        'GnomeShellDrag',
        {
            Gdk: {Cursor: {new_from_name: name => ({name})}},
            Gio: {
                File: {new_for_uri: () => ({get_path: () => null})},
            },
            GLib: {get_monotonic_time: () => 0},
            DesktopAppInfo: {new_from_filename: () => null},
            _: s => s,
            console: {error() {}},
        }
    );

    let targetPolls = 0;
    let cursorUpdates = 0;
    let coords = [100, 200];
    const dd = Object.assign(Object.create(GnomeShellDrag.prototype), {
        _destroyed: false,
        _dockUriSpringTimerID: 1,
        _lastPollCoordinates: null,
        _lastEvaluatedTarget: undefined,
        _currentDesktopFileAppPath: null,
        _dockSpringOpenFile: null,
        _dockSpringOpenComplete: false,
        _DBusUtils: {
            RemoteExtensionControl: {
                getDropTargetCoordinates: () => Promise.resolve(coords),
                getDropTargetAppInfoDesktopFile: () => {
                    targetPolls += 1;
                    return Promise.resolve('org.example.App.desktop');
                },
            },
        },
        _setShellDropCursor: () => {
            cursorUpdates += 1;
        },
    });

    await dd._dockUriSpringTimerFunction();
    await dd._dockUriSpringTimerFunction();
    assert.equal(targetPolls, 1);
    assert.equal(cursorUpdates, 1);

    coords = [110, 200];
    await dd._dockUriSpringTimerFunction();
    assert.equal(targetPolls, 2);
});

test('FileUtils.copyTree passes NOFOLLOW_SYMLINKS for symlink entries without recursing into symlink targets', async () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'utils/fileUtils.js'), 'utf8')
        .replace(/^import[\s\S]*?;\n/gm, '')
        .replace(/^export\s+(async\s+)?function\s+/gm, '$1function ')
        .replace(/^export\s+const\s+/gm, 'const ');

    const copied = [];
    const madeDirs = [];
    const FileType = {REGULAR: 1, DIRECTORY: 2, SYMBOLIC_LINK: 3};
    const FileCopyFlags = {
        NONE: 0,
        OVERWRITE: 1,
        NOFOLLOW_SYMLINKS: 4,
        TARGET_DEFAULT_PERMS: 16,
    };

    const makeFile = (filePath, children = null) => ({
        path: filePath,
        get_path: () => filePath,
        get_uri: () => `file://${filePath}`,
        get_basename: () => path.posix.basename(filePath),
        get_child: name => makeFile(path.posix.join(filePath, name)),
        get_child_for_display_name: name => makeFile(path.posix.join(filePath, name)),
        make_directory_async: () => {
            madeDirs.push(filePath);
            return Promise.resolve(true);
        },
        copy_async: (dest, flags, _prio, _canc, _progress, cb) => {
            copied.push({src: filePath, dst: dest.path, flags});
            cb({copy_finish: () => true}, {});
        },
        enumerate_children_async: () => {
            if (!children)
                return Promise.reject(new Error(`unexpected enumerate on ${filePath}`));
            let delivered = false;
            return Promise.resolve({
                is_closed: () => false,
                next_files_async: () => {
                    if (delivered)
                        return Promise.resolve([]);
                    delivered = true;
                    return Promise.resolve(children);
                },
                get_child: info => makeFile(path.posix.join(filePath, info.get_name())),
                close_async: () => Promise.resolve(true),
            });
        },
    });

    const {copyTree} = vm.runInNewContext(`${source}\n({copyTree})`, {
        Gio: {
            FileType,
            FileCopyFlags,
            FileQueryInfoFlags: {NONE: 0, NOFOLLOW_SYMLINKS: 1},
            IOErrorEnum: {EXISTS: 2, NOT_FOUND: 1, CANCELLED: 19},
            FILE_ATTRIBUTE_STANDARD_NAME: 'standard::name',
            FILE_ATTRIBUTE_STANDARD_TYPE: 'standard::type',
            FILE_ATTRIBUTE_STANDARD_SIZE: 'standard::size',
            FILE_ATTRIBUTE_STANDARD_IS_SYMLINK: 'standard::is-symlink',
        },
        GLib: {
            PRIORITY_DEFAULT: 0,
            Error: class extends Error {},
        },
        console: {error() {}, log() {}},
    });

    const srcDir = makeFile('/src', [
        {get_name: () => 'regular.txt', get_file_type: () => FileType.REGULAR},
        {get_name: () => 'broken-or-dir-link', get_file_type: () => FileType.SYMBOLIC_LINK},
    ]);
    const dstDir = makeFile('/dst');

    await copyTree(srcDir, dstDir);
    assert.deepEqual(madeDirs, ['/dst']);
    assert.equal(copied.length, 2);
    const expectedFlags =
        FileCopyFlags.OVERWRITE |
        FileCopyFlags.TARGET_DEFAULT_PERMS |
        FileCopyFlags.NOFOLLOW_SYMLINKS;
    assert.deepEqual(copied, [
        {src: '/src/regular.txt', dst: '/dst/regular.txt', flags: expectedFlags},
        {src: '/src/broken-or-dir-link', dst: '/dst/broken-or-dir-link', flags: expectedFlags},
    ]);
});

test('SymLinkIcon._doOpenContext returns false on broken symlinks and propagates super return value', async () => {
    const SymLinkIcon = loadModule('app/symLinkIcon.js', 'SymLinkIcon', {
        Gio: {
            FILE_ATTRIBUTE_STANDARD_IS_SYMLINK: 'standard::is-symlink',
            FileType: {REGULAR: 1, SYMBOLIC_LINK: 3},
        },
        GLib: {},
        _: s => s,
        console: {log() {}, error() {}},
    });

    let superReturn = true;
    const superCalls = [];
    class BaseIcon {
        constructor(_dm, file, fileInfo) {
            this._file = file;
            this.file = file;
            this._fileInfo = fileInfo;
            this._fileType = fileInfo.get_file_type();
        }

        _doOpenContext(context, fileList) {
            superCalls.push({context, fileList});
            return Promise.resolve(superReturn);
        }
    }

    const popups = [];

    const brokenInfo = {
        get_attribute_boolean: () => true,
        get_file_type: () => 3,
        get_symlink_target: () => null,
    };
    const broken = new SymLinkIcon(BaseIcon, null, {get_uri: () => 'file:///broken'}, brokenInfo);
    broken._showerrorpopup = (title, msg) => popups.push([title, msg]);
    assert.equal(await broken._doOpenContext('ctx', null), false);
    assert.equal(popups.length, 1);
    assert.equal(superCalls.length, 0);

    const validInfo = {
        get_attribute_boolean: () => true,
        get_file_type: () => 1,
        get_symlink_target: () => null,
    };
    const valid = new SymLinkIcon(BaseIcon, null, {get_uri: () => 'file:///valid'}, validInfo);
    superReturn = true;
    assert.equal(await valid._doOpenContext('ctx', ['a']), true);
    superReturn = false;
    assert.equal(await valid._doOpenContext('ctx', ['b']), false);
    assert.equal(superCalls.length, 2);
});

test('DesktopIconsUtil.createSymbolicLinks awaits each link sequentially', async () => {
    const DesktopIconsUtil = loadModule('app/utils/desktopIconsUtil.js', 'DesktopIconsUtil', {
        Gio: {
            File: {
                new_for_uri: uri => ({uri}),
            },
        },
        GLib: {},
        Gdk: {},
        Gtk: {},
        GnomeDesktop: {},
        _: s => s,
        console: {log() {}, error() {}},
    });

    let inFlight = 0;
    let maxConcurrent = 0;
    const order = [];
    const util = Object.assign(Object.create(DesktopIconsUtil.prototype), {
        FileUtils: {
            createUniqueSymbolicLink: async (_dir, source) => {
                inFlight += 1;
                maxConcurrent = Math.max(maxConcurrent, inFlight);
                order.push(`start:${source.uri}`);
                await new Promise(resolve => setImmediate(resolve));
                order.push(`end:${source.uri}`);
                inFlight -= 1;
                return {linkFor: source.uri};
            },
        },
    });

    const created = await util.createSymbolicLinks(
        {dir: true},
        ['file:///a/doc.txt', 'file:///b/doc.txt', 'file:///c/doc.txt']
    );
    assert.equal(maxConcurrent, 1, 'createSymbolicLinks must not race links concurrently');
    assert.deepEqual(order, [
        'start:file:///a/doc.txt',
        'end:file:///a/doc.txt',
        'start:file:///b/doc.txt',
        'end:file:///b/doc.txt',
        'start:file:///c/doc.txt',
        'end:file:///c/doc.txt',
    ]);
    assert.deepEqual(Array.from(created), [
        {linkFor: 'file:///a/doc.txt'},
        {linkFor: 'file:///b/doc.txt'},
        {linkFor: 'file:///c/doc.txt'},
    ]);
});
