/* eslint-env node */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {test} = require('node:test');

const rootDir = path.join(__dirname, '..');
const readFile = relPath => fs.readFileSync(path.join(rootDir, relPath), 'utf8');

function stripModuleSyntax(source) {
    return source
        .replace(/^#!.*\n/, '')
        .replace(/^import\s+[\s\S]*?from\s+['"][^'"]+['"];\n/gm, '')
        .replace(/^export\s+\{[^}]*\};\n/gm, '')
        .replace(/^export\s+(?=(?:const|let|var|class|function)\b)/gm, '');
}

test('app/enums.js exports centralized IDs without GTK imports', () => {
    const source = readFile('app/enums.js');
    assert.ok(!source.includes('gi://Gtk'), 'enums.js must not import Gtk');
    assert.ok(!source.includes('gi://Adw'), 'enums.js must not import Adw');
    const enums = vm.runInNewContext(
        `${stripModuleSyntax(source)}\n({APP_ID, APP_PATH, TEST_APP_ID});`
    );
    assert.equal(enums.APP_ID, 'io.github.lorddaviddev.dding');
    assert.equal(enums.APP_PATH, '/io/github/lorddaviddev/dding');
    assert.equal(enums.TEST_APP_ID, 'io.github.lorddaviddev.ddingtest');
});

test('app/shortcuts.js removes orphan entries, disables forceGC Edit, and stays GTK-free', () => {
    const source = readFile('app/shortcuts.js');
    assert.ok(!source.includes('gi://Gtk'));
    assert.ok(!source.includes('dependencies/gi.js'));
    const loaded = vm.runInNewContext(
        `${stripModuleSyntax(source)}\n({DefaultShortcuts, GlobalShortcuts});`,
        {_: s => s}
    );
    assert.equal('openInTerminal' in loaded.DefaultShortcuts, false);
    assert.equal('sortSpecialFolders' in loaded.DefaultShortcuts, false);
    assert.equal(loaded.DefaultShortcuts.forceGC.Edit, false);
    assert.ok(loaded.DefaultShortcuts['sort-special-folders']);
    assert.ok(loaded.DefaultShortcuts.openinterminal);
    assert.ok(loaded.GlobalShortcuts.toggleVisibility);
});

test('dingManager.js LaunchSubprocess cleans terminatingDesktopPids, closes output stream, uses Gio.DBus.session and kill', async () => {
    const source = readFile('dingManager.js');
    const slice = (from, to) => source.slice(source.indexOf(from), source.indexOf(to));

    const waitResolvers = [];
    const subprocess = {
        get_identifier: () => '9001',
        get_stdout_pipe: () => ({}),
        wait_async(cancellable) {
            return new Promise((resolve, reject) => {
                waitResolvers.push({cancellable, resolve, reject});
            });
        },
    };
    let closedStreams = 0;
    let sessionCallCount = 0;
    let busGetSyncCalled = false;
    const spawnedArgvs = [];

    const context = {
        appID: 'io.github.lorddaviddev.dding',
        appPath: '/io/github/lorddaviddev/dding',
        GnomeShellVersion: 51,
        TextDecoder,
        console: {log() {}, warn() {}, error() {}},
        global: {context: {}, display: {}},
        Meta: {
            is_wayland_compositor: () => true,
            WaylandClient: {
                new_subprocess: () => ({get_subprocess: () => subprocess}),
            },
        },
        GLib: {
            PRIORITY_DEFAULT: 0,
            Variant: class {
                constructor(sig, val) {
                    this.sig = sig;
                    this.val = val;
                }
            },
        },
        Gio: {
            IOErrorEnum: {CANCELLED: 1, INVALID_DATA: 2},
            DBusCallFlags: {NONE: 0},
            SubprocessFlags: {STDOUT_PIPE: 1, STDERR_MERGE: 2},
            SubprocessLauncher: class {
                close() {}
            },
            Subprocess: class {
                constructor({argv}) {
                    spawnedArgvs.push(argv);
                }

                init() {}
                wait_async() {
                    return Promise.resolve();
                }

                get_successful() {
                    return true;
                }
            },
            Cancellable: class {
                cancel() {
                    this.cancelled = true;
                }
            },
            DataInputStream: {
                new: () => ({
                    read_line_async: () => Promise.resolve([null]),
                    close: () => {
                        closedStreams++;
                    },
                }),
            },
            DBus: {
                session: {
                    call(...args) {
                        sessionCallCount++;
                        const cb = args[args.length - 1];
                        if (typeof cb === 'function')
                            cb({call_finish() {}}, {});
                    },
                },
            },
            bus_get_sync() {
                busGetSyncCalled = true;
                throw new Error('bus_get_sync must not be called');
            },
        },
    };

    const code = `${slice('const testAppID', 'export {DingManager};')}
${slice('const DingManager = class', 'var DingExtensionService')}
({DingManager, LaunchSubprocess, terminatingDesktopPids});`;
    const loaded = vm.runInNewContext(code, context);

    const client = new loaded.LaunchSubprocess(0, 'DDING');
    const spawnPromise = client.spawnv(['adw-ding.js']);
    await new Promise(resolve => setImmediate(resolve));

    assert.equal(busGetSyncCalled, false);
    assert.equal(sessionCallCount, 1);
    assert.equal(closedStreams, 1);

    // Simulate disable() adding PID and cancelling wait_async before process exits.
    loaded.terminatingDesktopPids.add('9001');
    const cancelError = new Error('cancelled');
    cancelError.matches = (_d, c) => c === 1;
    waitResolvers[0].reject(cancelError);
    await assert.rejects(spawnPromise, /cancelled/);

    // PID remains tracked while graceful shutdown is still running.
    assert.equal(loaded.terminatingDesktopPids.has('9001'), true);
    assert.equal(waitResolvers.length, 2);
    assert.equal(waitResolvers[1].cancellable, null);

    // Once subprocess actually exits, PID is removed from terminatingDesktopPids.
    waitResolvers[1].resolve();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(loaded.terminatingDesktopPids.has('9001'), false);

    // _signalProcess uses 'kill' (PATH lookup), not hardcoded '/bin/kill'.
    const manager = Object.create(loaded.DingManager.prototype);
    assert.equal(await manager._signalProcess('1234', 'TERM'), true);
    assert.deepEqual(
        spawnedArgvs.map(argv => Array.from(argv)),
        [['kill', '-s', 'TERM', '1234']]
    );
});

test('dingManager.js _doKillAllOldDesktopProcesses filters root PIDs via unix::uid before reading cmdline', async () => {
    const source = readFile('dingManager.js');
    const slice = (from, to) => source.slice(source.indexOf(from), source.indexOf(to));
    const readCmdlines = [];
    let enumeratedAttrs = null;

    const context = {
        appID: 'io.github.lorddaviddev.dding',
        appPath: '/io/github/lorddaviddev/dding',
        GnomeShellVersion: 51,
        console: {log() {}, warn() {}, error() {}},
        GLib: {
            PRIORITY_DEFAULT: 0,
            build_filenamev: parts => path.posix.join(...parts),
        },
        Gio: {
            FILE_ATTRIBUTE_STANDARD_NAME: 'standard::name',
            FILE_ATTRIBUTE_UNIX_UID: 'unix::uid',
            Credentials: class {
                get_unix_user() {
                    return 1000;
                }
            },
            File: {new_for_path: p => ({path: p})},
        },
        FileUtils: {
            enumerateDirOrEmpty(_dir, _c, _p, attrs) {
                enumeratedAttrs = attrs;
                return Promise.resolve([
                    {
                        get_name: () => '1',
                        has_attribute: a => a === 'unix::uid',
                        get_attribute_uint32: () => 0,
                    },
                    {
                        get_name: () => '555',
                        has_attribute: a => a === 'unix::uid',
                        get_attribute_uint32: () => 1000,
                    },
                ]);
            },
        },
    };
    const code = `${slice('const testAppID', 'export {DingManager};')}
${slice('const DingManager = class', 'var LaunchSubprocess')}
DingManager`;
    const DingManager = vm.runInNewContext(code, context);
    const manager = Object.create(DingManager.prototype);
    manager.path = '/ext';
    manager._killAborted = false;
    manager._isDesktopProcess = pid => {
        readCmdlines.push(pid);
        return Promise.resolve(false);
    };

    await manager._doKillAllOldDesktopProcesses();
    assert.ok(enumeratedAttrs.includes('unix::uid'));
    assert.deepEqual(readCmdlines, ['555']);
});

test('windowTypeManager.js fixes unmaximize fight, unstick guard, bottom peer-rank, HandleDragActors scoping, and idle flag merge', () => {
    const source = stripModuleSyntax(readFile('windowTypeManager.js'));
    let nextId = 1;
    let stack = [];
    let lowerCount = 0;
    const displayListeners = new Map();
    const idleCallbacks = [];
    const types = {DESKTOP: 0, NORMAL: 1, DOCK: 2, MODAL_DIALOG: 3};

    const loaded = vm.runInNewContext(
        `${source}\n({ManageWindow, WindowTypeManager, HandleDragActors});`,
        {
            Enums: {APP_ID: 'io.github.lorddaviddev.dding'},
            GLib: {
                PRIORITY_LOW: 0,
                SOURCE_REMOVE: false,
                timeout_add: (_p, _ms, cb) => {
                    const id = nextId++;
                    idleCallbacks.push({id, cb});
                    return id;
                },
                idle_add: (_p, cb) => {
                    const id = nextId++;
                    idleCallbacks.push({id, cb});
                    return id;
                },
                source_remove() {},
            },
            Meta: {WindowType: types, TabList: {NORMAL: 0}},
            Clutter: {CURRENT_TIME: 0},
            Main: {overview: {connect: () => 1, disconnect() {}}},
            DND: {DragMotionResult: {}},
            AppFavorites: {},
            global: {
                display: {
                    connect: (_sig, cb) => {
                        const id = nextId++;
                        displayListeners.set(id, cb);
                        return id;
                    },
                    disconnect: id => displayListeners.delete(id),
                    sort_windows_by_stacking: wins => [...wins],
                    get_tab_list: () => [],
                },
                workspace_manager: {
                    get_active_workspace: () => ({list_windows: () => [...stack]}),
                },
                window_manager: {connect_after: () => 1, disconnect() {}},
            },
            console: {log() {}, error() {}},
        }
    );

    const restack = wins => {
        stack = wins;
        for (const cb of [...displayListeners.values()])
            cb();
    };

    function makeWin(name, title, extra = {}) {
        const signals = new Map();
        const win = {
            name,
            title,
            type: types.NORMAL,
            above: false,
            fullscreen: false,
            on_all_workspaces: false,
            maximized: false,
            maximizeCalls: 0,
            unmaximizeCalls: 0,
            unstickCalls: 0,
            connect: (sig, cb) => {
                const id = nextId++;
                signals.set(id, {sig, cb});
                return id;
            },
            connect_after: (sig, cb) => {
                const id = nextId++;
                signals.set(id, {sig, cb});
                return id;
            },
            disconnect: id => signals.delete(id),
            get_title: () => win.title,
            get_window_type: () => win.type,
            set_type: t => (win.type = t),
            get_frame_rect: () => ({x: 0, y: 0}),
            move_frame() {},
            get_layer: () => win.type === types.DESKTOP ? 0 : 2,
            is_maximized: () => win.maximized,
            maximize: () => {
                win.maximizeCalls++;
                win.maximized = true;
            },
            unmaximize: () => {
                win.unmaximizeCalls++;
                win.maximized = false;
            },
            stick: () => (win.on_all_workspaces = true),
            unstick: () => {
                win.unstickCalls++;
                win.on_all_workspaces = false;
            },
            unmake_above: () => (win.above = false),
            unmake_fullscreen: () => (win.fullscreen = false),
            lower: () => {
                assert.ok(++lowerCount < 50, 'bottom restacking must converge');
                const others = stack.filter(w => w !== win);
                const idx = others.findIndex(w => w.get_layer() >= win.get_layer());
                others.splice(idx < 0 ? others.length : idx, 0, win);
                restack(others);
            },
            emit: sig => {
                for (const entry of [...signals.values()]) {
                    if (entry.sig === sig)
                        entry.cb();
                }
            },
            ...extra,
        };
        stack.push(win);
        return win;
    }

    // 1. DesktopGrid unmaximizing a BDHF desktop window must NOT trigger re-maximize or unstick.
    const desktopWin = makeWin('desktop', '@!0,0;BDHF', {on_all_workspaces: true});
    desktopWin.customJS_ding = new loaded.ManageWindow(desktopWin, null, null, () => {});
    assert.equal(desktopWin.unstickCalls, 0, 'BDHF window must not be unstuck');
    desktopWin.maximized = false;
    desktopWin.emit('notify::maximized-vertically');
    desktopWin.emit('notify::maximized-horizontally');
    assert.equal(desktopWin.maximizeCalls, 0, 'must not fight DesktopGrid unmaximize()');

    // Unexpected maximize on fixed window IS undone (full and half-tiled).
    desktopWin.maximized = true;
    desktopWin.emit('notify::maximized-vertically');
    assert.equal(desktopWin.unmaximizeCalls, 1);

    desktopWin.maximized = false;
    desktopWin.maximized_vertically = true;
    desktopWin.maximized_horizontally = false;
    desktopWin.emit('notify::maximized-vertically');
    assert.equal(desktopWin.unmaximizeCalls, 2, 'half-tiled vertical window must unmaximize');

    desktopWin.maximized_vertically = false;
    desktopWin.maximized_horizontally = true;
    desktopWin.emit('notify::maximized-horizontally');
    assert.equal(desktopWin.unmaximizeCalls, 3, 'half-tiled horizontal window must unmaximize');
    desktopWin.maximized_horizontally = false;

    // 2. Two peer B-flagged windows + a normal app converge without endless lowering.
    stack = [];
    lowerCount = 0;
    const appWin = makeWin('app', 'Browser');
    const b1 = makeWin('b1', '@!0,0;BH');
    const b2 = makeWin('b2', '@!0,0;BH');
    b1.customJS_ding = new loaded.ManageWindow(b1, null, null, () => {});
    b2.customJS_ding = new loaded.ManageWindow(b2, null, null, () => {});
    restack([appWin, b1, b2]);
    assert.equal(stack[stack.length - 1], appWin);
    assert.ok(lowerCount < 10);

    // 3. HandleDragActors attached only to desktopWindow, sharing remoteActionGroup.
    const wtm = new loaded.WindowTypeManager();
    const sharedGroup = {activate_action() {}};
    wtm.setRemoteActionGroup(sharedGroup);
    const nonDesktopActor = {};
    const nonDesktopWin = makeWin('prefs', 'Preferences');
    wtm._addWindowManagedCustomJS_ding(nonDesktopWin, nonDesktopActor);
    assert.equal(nonDesktopActor._delegate, undefined);

    const desktopActor = {};
    const desktopWin2 = makeWin('desktop2', '@!0,0;BDHF');
    wtm._addWindowManagedCustomJS_ding(desktopWin2, desktopActor);
    assert.ok(desktopActor._delegate instanceof loaded.HandleDragActors);
    assert.equal(desktopActor._delegate._getRemoteActionGroup(), sharedGroup);

    // 4. onIdleReStackActivteWindows merges both pending flags while idle is queued.
    idleCallbacks.length = 0;
    wtm._activate_window_ID = null;
    wtm._pendingIdleAction = {
        moveDesktopWindowToBottom: false,
        activateTopWindowOnWorkspace: false,
    };
    const ran = [];
    wtm._moveDesktopWindowToBottom = () => ran.push('bottom');
    wtm._activateTopWindowOnActiveWorkspace = () => ran.push('activate');
    wtm.onIdleReStackActivteWindows({moveDesktopWindowToBottom: true});
    wtm.onIdleReStackActivteWindows({activateTopWindowOnWorkspace: true});
    assert.equal(idleCallbacks.length, 1);
    idleCallbacks[0].cb();
    assert.deepEqual(ran, ['bottom', 'activate']);
});

test('gnomeShellOverride.js guards monitors[-1], sets initial opacity from adjustment, and cleans up layers in disable()', () => {
    const source = stripModuleSyntax(readFile('gnomeShellOverride.js'));
    assert.ok(!readFile('gnomeShellOverride.js').includes('imports.gi'));

    let disconnectedTargets = 0;
    let destroyedLayers = 0;
    let allocatedBoxes = 0;

    class Actor {
        constructor(props = {}) {
            Object.assign(this, props);
            this._children = [];
            this._handlers = [];
        }

        add_child(c) {
            this._children.push(c);
        }

        add_constraint() {}
        connect(sig, cb) {
            this._handlers.push({sig, cb});
        }

        destroy() {
            destroyedLayers++;
            for (const h of this._handlers) {
                if (h.sig === 'destroy')
                    h.cb();
            }
        }
    }

    const stateAdjustment = {
        value: 0,
        connectObject(_sig, _cb, _target) {},
        disconnectObject() {
            disconnectedTargets++;
        },
    };
    const windowActor = {
        meta_window: {
            get_window_type: () => 1,
            get_frame_rect: () => ({intersect: () => [true]}),
        },
        connectObject() {},
        disconnectObject() {
            disconnectedTargets++;
        },
    };

    const loaded = vm.runInNewContext(
        `${source}\n({GnomeShellOverride, DesktopLayout});`,
        {
            Clutter: {
                Actor,
                Clone: class {
                    destroy() {}
                },
                BindConstraint: {new: () => ({})},
                BindCoordinate: {ALL: 0},
                LayoutManager: class {},
                ActorBox: class {
                    set_size() {}
                    set_origin() {}
                },
            },
            GObject: {registerClass: cls => cls},
            Meta: {WindowType: {DESKTOP: 1}},
            WorkspaceBackground: class {},
            InjectionManager: class {
                overrideMethod() {}
                clear() {}
            },
            Main: {
                overview: {},
                layoutManager: {
                    monitors: [{x: 0, y: 0, width: 1920, height: 1080}],
                    findIndexForActor: actor => actor.monitorIdx,
                },
            },
            Util: {lerp: (a, b, t) => a + (b - a) * t},
            global: {
                display: {get_monitor_geometry: () => ({})},
                get_window_actors: () => [windowActor],
            },
        }
    );

    // Guard monitors[-1] and missing frameRect
    const layout = new loaded.DesktopLayout();
    const box = {get_width: () => 960, get_height: () => 540};
    layout.vfunc_allocate({monitorIdx: -1, [Symbol.iterator]: () => [][Symbol.iterator]()}, box);
    layout.vfunc_allocate({
        monitorIdx: 0,
        [Symbol.iterator]: () => [{
            get_source: () => null,
            allocate: () => allocatedBoxes++,
        }][Symbol.iterator](),
    }, box);
    assert.equal(allocatedBoxes, 0);

    // Initial opacity is 255 when stateAdjustment.value === 0, and disable() destroys/disconnects.
    const override = new loaded.GnomeShellOverride();
    const wrapped = override._newBackgroundInit(() => {});
    const inserted = [];
    const bgInstance = {
        _monitorIndex: 0,
        _stateAdjustment: stateAdjustment,
        _bgManager: {backgroundActor: {}},
        _backgroundGroup: {insert_child_above: layer => inserted.push(layer)},
    };
    wrapped.call(bgInstance);
    assert.equal(inserted.length, 1);
    assert.equal(inserted[0].opacity, 255);

    override.disable();
    assert.equal(destroyedLayers, 1);
    assert.ok(disconnectedTargets >= 2);
});

test('visibleArea.js handles partial margins without NaN and resolves primary monitor dynamically', () => {
    const raw = readFile('visibleArea.js');
    assert.ok(!raw.includes('imports.signals'));
    assert.ok(raw.includes('resource:///org/gnome/shell/misc/signals.js'));

    const layoutManager = {primaryIndex: 0};
    const VisibleArea = vm.runInNewContext(
        `${stripModuleSyntax(raw)}\nVisibleArea`,
        {
            Main: {layoutManager},
            Signals: {
                EventEmitter: class {
                    emit() {}
                },
            },
        }
    );
    const va = new VisibleArea();
    va.setMarginsForExtension('dock', {'-1': {bottom: 48}, '0': {left: 20}});
    const ws = {
        get_display: () => ({
            get_monitor_geometry: () => ({x: 0, y: 0, width: 1920, height: 1080}),
            get_monitor_scale: () => 1,
        }),
        get_work_area_for_monitor: () => ({x: 0, y: 0, width: 1920, height: 1080}),
    };

    const m0 = va.getMonitorGeometry(ws, 0);
    assert.equal(m0.marginBottom, 1048);
    assert.equal(m0.marginLeft, 1020);
    assert.equal(Number.isNaN(m0.marginTop), false);
    assert.equal(Number.isNaN(m0.marginRight), false);

    // Switch primary monitor to index 1 without re-setting margins.
    layoutManager.primaryIndex = 1;
    const m0After = va.getMonitorGeometry(ws, 0);
    const m1After = va.getMonitorGeometry(ws, 1);
    assert.equal(m0After.marginBottom, 0);
    assert.equal(m0After.marginLeft, 1020);
    assert.equal(m1After.marginBottom, 1048);
    assert.equal(m1After.marginLeft, 0);
});

test('desktopManager.js fixes draw deadlock fallback, doRename re-entry, type-ahead search, doNewFolder cleanup, and terminateProgram', async () => {
    const source = stripModuleSyntax(readFile('app/desktopManager.js'));
    const timers = new Map();
    let nextTimer = 1;
    const DesktopManager = vm.runInNewContext(`${source}\nDesktopManager`, {
        GLib: {
            PRIORITY_DEFAULT: 0,
            PRIORITY_LOW: 1,
            SOURCE_REMOVE: false,
            get_monotonic_time: () => 1000,
            timeout_add: (_p, _ms, cb) => {
                const id = nextTimer++;
                timers.set(id, cb);
                return id;
            },
            source_remove: id => timers.delete(id),
        },
        Gdk: {keyval_to_unicode: k => k},
        Gio: {
            IOErrorEnum: {NOT_FOUND: 1},
            FileQueryInfoFlags: {NONE: 0},
            FILE_ATTRIBUTE_UNIX_MODE: 'unix::mode',
            FileInfo: class {
                set_attribute_uint32() {}
            },
        },
        AskRenamePopup: {
            AskRenamePopup: class {
                constructor() {
                    throw new Error('popup failed');
                }
            },
        },
        _: s => s,
        logError() {},
        console: {error() {}, log() {}},
    });

    // 1. _drawDesktop settles via unmap fallback when iconPlaced never resolves.
    const winHandlers = new Map();
    const fakeWindow = {
        get_mapped: () => true,
        connect: (sig, cb) => {
            const id = nextTimer++;
            winHandlers.set(id, {sig, cb});
            return id;
        },
        disconnect: id => winHandlers.delete(id),
    };
    const dm = Object.create(DesktopManager.prototype);
    dm.windowManager = {
        desktops: [{isItemDisplayed: () => true, getWindow: () => fakeWindow}],
    };
    dm.Prefs = {keepArranged: false};
    dm.layoutManager = {prepareDropPositions() {}};
    dm.getCurrentSelectionAsUri = () => ['file:///a'];
    dm._clearAllFilesFromGrids = () => {};
    dm._placeAllFilesOnGrids = () => {};
    dm._refreshMenus = () => {};
    let selected = false;
    const stuckItem = {
        uri: 'file:///a',
        updateIcon: () => Promise.resolve(),
        setSelected: () => (selected = true),
        iconPlaced: new Promise(() => {}),
    };
    const drawPromise = dm._drawDesktop([stuckItem], {operationFlags: {}});
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(selected, true);
    for (const h of [...winHandlers.values()]) {
        if (h.sig === 'unmap')
            h.cb();
    }
    await drawPromise;
    assert.equal(winHandlers.size, 0, 'window listeners cleaned up');
    assert.equal(timers.size, 0, 'fallback timer cleaned up');

    // 1b. _drawDesktop must not call window.disconnect() after 'destroy' fires.
    let disconnectCallsAfterDestroy = 0;
    const destroyWinHandlers = new Map();
    const destroyingWindow = {
        get_mapped: () => true,
        connect: (sig, cb) => {
            const id = nextTimer++;
            destroyWinHandlers.set(id, {sig, cb});
            return id;
        },
        disconnect: () => {
            disconnectCallsAfterDestroy++;
        },
    };
    dm.windowManager = {
        desktops: [{isItemDisplayed: () => true, getWindow: () => destroyingWindow}],
    };
    const stuckItem2 = {
        uri: 'file:///b',
        updateIcon: () => Promise.resolve(),
        setSelected() {},
        iconPlaced: new Promise(() => {}),
    };
    const drawDestroyPromise = dm._drawDesktop([stuckItem2], {operationFlags: {}});
    await new Promise(resolve => setImmediate(resolve));
    for (const h of [...destroyWinHandlers.values()]) {
        if (h.sig === 'destroy')
            h.cb();
    }
    await drawDestroyPromise;
    assert.equal(disconnectCallsAfterDestroy, 0, 'must not disconnect on disposed window');
    assert.equal(timers.size, 0, 'fallback timer cleaned up on destroy');

    // 2. doRename guards concurrent re-entry and restores accels in finally.
    let resolveMenu;
    const accelCalls = [];
    const renameDm = Object.create(DesktopManager.prototype);
    renameDm._renaming = false;
    renameDm._renameWindow = null;
    renameDm.getCurrentSelection = () => [{fileName: 'a.txt', canRename: true}];
    renameDm.mainApp = {activate_action: name => accelCalls.push(name)};
    renameDm.desktopMenuManager = {
        popupmenu: true,
        menuclosed: () => new Promise(resolve => {
            resolveMenu = resolve;
        }),
    };
    renameDm.fileItemMenu = {popupmenu: false};
    renameDm.dropOperations = {setPendingFilePosition() {}};
    const firstRename = renameDm.doRename(null);
    const secondRename = renameDm.doRename(null);
    await secondRename;
    assert.deepEqual(accelCalls, ['textEntryAccelsTurnOff']);
    resolveMenu();
    await firstRename;
    assert.deepEqual(accelCalls, ['textEntryAccelsTurnOff', 'textEntryAccelsTurnOn']);
    assert.equal(renameDm._renaming, false);

    // 3. _scanForFiles does not unselectAll when setselected === false on non-match,
    //    and onKeyPress handles SMP Unicode codepoints via String.fromCodePoint.
    let unselected = 0;
    const searchDm = Object.create(DesktopManager.prototype);
    searchDm._displayList = [{fileName: '😀.txt', labelText: '😀.txt'}];
    searchDm.unselectAll = () => unselected++;
    assert.equal(searchDm._scanForFiles('nope', false), false);
    assert.equal(unselected, 0);
    searchDm.desktopMenuManager = {popupmenu: false};
    searchDm.fileItemMenu = {popupmenu: false};
    searchDm.ignoreKeys = [];
    searchDm.getNumberOfSelectedItems = () => 0;
    const searched = [];
    searchDm.findFiles = text => searched.push(text);
    searchDm.onKeyPress(0x1f600, 0, 0, null);
    assert.deepEqual(searched, ['😀']);
    assert.ok(searchDm.keypressTimeoutID);
    searchDm._finishFindFiles(false);
    assert.equal(searchDm.keypressTimeoutID, null);
    assert.equal(searchDm.searchString, null);

    // 4. doNewFolder cleans up pending file position on make_directory_async failure.
    const pendingPositions = Object.create(null);
    const folderDm = Object.create(DesktopManager.prototype);
    folderDm.unselectAll = () => {};
    folderDm.desktopMonitor = {getDesktopUniqueFileName: () => 'New Folder'};
    folderDm.dropOperations = {
        positionsForNewFiles: pendingPositions,
        setPendingFilePosition: () => {
            pendingPositions['New Folder'] = [10, 20];
        },
    };
    folderDm.dbusManager = {doNotify() {}};
    Object.defineProperty(folderDm, 'desktopDir', {
        get: () => ({
            get_child: () => ({
                make_directory_async: () => Promise.reject(
                    Object.assign(new Error('EACCES'), {matches: () => false})
                ),
            }),
        }),
    });
    await folderDm.doNewFolder([10, 20]);
    assert.equal('New Folder' in pendingPositions, false);

    // 5. terminateProgram cancels keypressTimeoutID and closes auxiliary windows.
    const closed = [];
    const termDm = Object.create(DesktopManager.prototype);
    const timerId = nextTimer++;
    timers.set(timerId, () => {});
    Object.assign(termDm, {
        keypressTimeoutID: timerId,
        searchString: 'abc',
        _findFileWindow: {close: () => closed.push('find')},
        _renameWindow: {close: () => closed.push('rename')},
        desktopActions: {preferencesWindow: {close: () => closed.push('prefs')}},
        shortcutManager: {_shortCutsWindow: {close: () => closed.push('shortcuts')}},
        layoutManager: {stopLayoutManager: () => Promise.resolve()},
        _stopWidgetDisplay() {},
        _holdUntilLayoutSaved() {},
        Prefs: {},
        windowManager: {stopDragHandling() {}, destroyDesktops() {}},
        clipboardManager: {destroy() {}},
        dragManager: {destroy() {}},
        dropOperations: {destroy() {}},
        desktopMonitor: {stopMonitoring() {}},
        _displayList: [],
    });
    termDm.terminateProgram();
    assert.equal(timers.has(timerId), false);
    assert.deepEqual(closed, ['find', 'rename', 'prefs', 'shortcuts']);
});

test('desktopGrid.js fixes free-position picking, ensureAllocationComplete caching, and widget chrome drag end', async () => {
    const source = stripModuleSyntax(readFile('app/desktopGrid.js'));
    const removedTicks = [];
    const accels = [];
    const loaded = vm.runInNewContext(
        `${source}\n({DisplayGrid, WidgetGrid});`,
        {
            GObject: {
                registerClass: (...args) => args[args.length - 1],
                ParamSpec: {double: () => ({})},
                ParamFlags: {READWRITE: 0, EXPLICIT_NOTIFY: 0},
            },
            Gtk: {
                Fixed: class {},
                Widget: class {},
                Picture: class {},
                PickFlags: {DEFAULT: 0},
            },
            Gdk: {},
            GLib: {SOURCE_REMOVE: false, SOURCE_CONTINUE: true},
            Gio: {},
            Graphene: {},
            Gsk: {},
            Adw: {},
            _: s => s,
        }
    );

    // 1. Free-position _fileAt uses Gtk.PickFlags.DEFAULT, handles null, walks parent chain, works at (0,0).
    const grid = Object.create(loaded.DisplayGrid.prototype);
    let usedFlags = null;
    const iconContainer = {};
    const deepLabel = {get_parent: () => iconContainer};
    const item = {container: iconContainer};
    grid.Prefs = {freePositionIcons: true};
    grid._container = {
        pick: (x, y, flags) => {
            usedFlags = flags;
            if (x === 0 && y === 0)
                return deepLabel;
            return null;
        },
    };
    iconContainer.get_parent = () => grid._container;
    grid._fileItems = new Map([[item, [0, 0]]]);
    grid._fileItemsByContainer = new Map([[iconContainer, item]]);
    assert.equal(grid._fileAt(0, 0), item);
    assert.equal(usedFlags, 0);
    assert.equal(grid._fileAt(99, 99), null);

    // 2. ensureAllocationComplete does not cache a resolved promise when layout is ready,
    //    and destroy() removes pending tick callback and resolves mapped promise.
    let w = 100;
    let queued = 0;
    const allocGrid = Object.create(loaded.DisplayGrid.prototype);
    allocGrid._hidden = false;
    allocGrid._destroying = false;
    allocGrid._container = {
        get_width: () => w,
        get_height: () => w,
        add_tick_callback: () => 77,
        remove_tick_callback: id => removedTicks.push(id),
    };
    allocGrid._overlay = {
        get_width: () => w,
        get_height: () => w,
        queue_draw: () => queued++,
    };
    await allocGrid.ensureAllocationComplete();
    assert.equal(allocGrid._allocPromise, undefined);
    assert.equal(queued, 1);

    // Now test pending wait cleaned up by destroy()
    w = 0;
    let mappedValue = null;
    allocGrid._resolveMapped = v => (mappedValue = v);
    allocGrid._window = {destroy() {}};
    allocGrid._desktopManager = {layoutManager: {removeGridGeometry() {}}};
    const pendingAlloc = allocGrid.ensureAllocationComplete();
    allocGrid.destroy();
    await pendingAlloc;
    assert.deepEqual(removedTicks, [77]);
    assert.equal(mappedValue, false);

    // 3. _onWidgetMoveDragEnd captures chrome state before endWidgetMove nulls _draggedWidget,
    //    and WidgetGrid.destroy clears Escape accel if raised.
    let cleared = 0;
    const wg = Object.create(loaded.WidgetGrid.prototype);
    wg._draggedWidget = {get_name: () => 'ding-widget-add-button'};
    wg.endWidgetMove = () => (wg._draggedWidget = null);
    wg._desktopManager = {
        widgetManager: {clearSelectedInstance: () => cleared++},
        layoutManager: {removeGridGeometry() {}},
    };
    wg._onWidgetMoveDragEnd(null, 10, 10);
    assert.equal(cleared, 1);

    wg._widgetContainerOnTop = true;
    wg._mainapp = {
        set_accels_for_action: (a, keys) => accels.push([a, Array.from(keys)]),
    };
    wg.stopDragHandling = () => {};
    wg._window = {destroy() {}};
    wg.destroy();
    assert.deepEqual(accels, [['app.lowerWidgetLayer', []]]);
});

test('windowManager.js drains newer pending update after rejection and respects _hidden on timeout', async () => {
    const source = readFile('app/windowManager.js');
    const WindowManager = vm.runInNewContext(
        `${source.slice(source.indexOf('const WindowManager = class'))}\nWindowManager`,
        {
            GLib: {
                PRIORITY_DEFAULT: 0,
                SOURCE_REMOVE: false,
                timeout_add: (_p, _ms, cb) => {
                    cb();
                    return 1;
                },
                source_remove() {},
            },
            DesktopGrid: {
                DesktopGrid: class {
                    ensureMapped() {
                        return new Promise(() => {});
                    }

                    ensureAllocationComplete() {
                        return new Promise(() => {});
                    }

                    destroy() {}
                },
            },
        }
    );

    // 1. Timeout in createGridWindows does not call show() when _hidden === true.
    const wm = Object.create(WindowManager.prototype);
    wm._desktopList = [{x: 0, y: 0}];
    wm._desktops = [];
    wm._asDesktop = false;
    wm._hidden = true;
    wm._desktopManager = {};
    let showCalled = false;
    wm.show = () => (showCalled = true);
    await wm.createGridWindows();
    assert.equal(showCalled, false);

    // 2. If update A rejects and update B arrives before await settles, B is still drained.
    const wm2 = Object.create(WindowManager.prototype);
    wm2._pendingGridWindowsUpdate = null;
    wm2._gridWindowsUpdatePromise = null;
    wm2._lastAppliedGeometry = null;
    wm2._geometryNeedsRecovery = false;
    wm2._decodeDesktopUpdate = v => ({geometry: v, monitorMembers: {}});
    const applied = [];
    wm2._desktopManager = {
        runSerializedDesktopMutation: cb => Promise.resolve().then(cb),
        layoutManager: {updateMonitorConfiguration: () => false},
    };
    wm2._applyGridWindowsUpdate = data => {
        applied.push(data[0]);
        if (data[0] === 'A')
            return Promise.reject(new Error('A failed'));
        return Promise.resolve();
    };
    const makeVar = val => ({
        value: val,
        equal: other => other?.value === val,
        recursiveUnpack: () => [val],
    });
    const first = wm2.updateGridWindows(makeVar('A'));
    // Queue B right after A starts so B is drained even though A rejects.
    const second = wm2.updateGridWindows(makeVar('B'));
    await Promise.all([first, second]);
    assert.deepEqual(applied, ['A', 'B']);
});

test('layoutManager.js natural sorting, zero-capacity guards, O(1) removal, and monitorIndex-based getPreferredDesktop', () => {
    const source = stripModuleSyntax(readFile('app/layoutManager.js'));
    const LayoutManager = vm.runInNewContext(`${source}\nLayoutManager`, {
        Gio: {},
        GLib: {},
        WebCola: {},
    });

    const lm = Object.create(LayoutManager.prototype);
    lm._gridGeometries = new Map();
    lm._gridOccupancy = new Map();
    lm._gridItemCells = new Map();

    // 1. Natural numeric sort works (item 2 before item 10).
    const sorted = [{labelText: 'item 10'}, {labelText: 'item 2'}, {labelText: 'item 1'}];
    lm._sortFilesByName(sorted);
    assert.deepEqual(sorted.map(f => f.labelText), ['item 1', 'item 2', 'item 10']);

    // 2. Zero-capacity grid produces finite 0 cell extents and never crashes occupancy queries.
    lm.updateGridGeometry(0, {
        width: 50, height: 50, scaleDivisor: 1,
        marginTop: 0, marginBottom: 0, marginLeft: 0, marginRight: 0,
        desiredCellWidth: 100, desiredCellHeight: 100, spacing: 2,
    });
    const g0 = lm.getGridGeometry(0);
    assert.equal(g0.columnCount, 0);
    assert.equal(g0.rowCount, 0);
    assert.equal(g0.cellWidth, 0);
    assert.equal(g0.cellHeight, 0);
    lm.resetGridOccupancy(0);
    assert.deepEqual(Array.from(lm.getCellAtPosition(0, 10, 10)), [0, 0]);
    assert.deepEqual(Array.from(lm.getCellLocalPosition(0, 0, 0)), [0, 0]);
    assert.deepEqual(Array.from(lm.snapDragPosition(0, 12, 18)), [12, 18]);
    assert.equal(lm.isCellEmpty(0, 0, 0), false);
    assert.equal(lm.getItemAtCell(0, 0, 0), null);
    lm._occupyCell(0, 0, 0, {id: 'x'});
    lm.removeItemFromGrid(0, {id: 'x'});

    // 3. Per-item cell tracking removes item cleanly in O(1).
    lm.updateGridGeometry(1, {
        width: 400, height: 400, scaleDivisor: 1,
        marginTop: 0, marginBottom: 0, marginLeft: 0, marginRight: 0,
        desiredCellWidth: 100, desiredCellHeight: 100, spacing: 0,
    });
    lm.resetGridOccupancy(1);
    const icon = {id: 'icon-1'};
    lm._occupyCell(1, 2, 3, icon);
    assert.equal(lm.getItemAtCell(1, 2, 3), icon);
    assert.equal(lm._gridItemCells.get(1).get(icon).size, 1);
    lm.removeItemFromGrid(1, icon);
    assert.equal(lm.isCellEmpty(1, 2, 3), true);
    assert.equal(lm._gridItemCells.get(1).has(icon), false);

    // 4. getPreferredDesktop uses monitorIndex (not arrayIndex) and falls back to desktops[0].
    const desktops = [{monitorIndex: 7}, {monitorIndex: 2}];
    assert.equal(lm.getPreferredDesktop(desktops, 7, true), desktops[1]);
    assert.equal(lm.getPreferredDesktop(desktops, 99, false), desktops[0]);
});

test('desktopFolderUtils.js parses/writes escaped XDG paths, missing lines, and bounded NOT_FOUND retry', async () => {
    const source = stripModuleSyntax(readFile('app/utils/desktopFolderUtils.js'));
    let writtenContents = null;
    let mkdirCalls = 0;
    let replaceCalls = 0;
    let fileExists = false;
    let fileContents = '';

    const DesktopFolderUtils = vm.runInNewContext(`${source}\nDesktopFolderUtils`, {
        gettext: {bindtextdomain() {}},
        Enums: {XDG_USER_DIRS: 'user-dirs.dirs', DEFAULT_DESKTOP_NAME: 'Desktop'},
        Gtk: {},
        _: s => s,
        TextDecoder,
        TextEncoder,
        console: {error() {}},
        GLib: {
            UserDirectory: {DIRECTORY_DESKTOP: 0},
            get_home_dir: () => '/home/alice',
            get_user_config_dir: () => '/home/alice/.config',
            get_user_special_dir: () => null,
            path_is_absolute: p => path.posix.isAbsolute(p),
            path_get_dirname: p => path.posix.dirname(p),
            build_filenamev: parts => path.posix.join(...parts),
            mkdir_with_parents: () => {
                mkdirCalls++;
                return -1;
            },
            file_get_contents: () => [true, Buffer.from(fileContents)],
            Bytes: class {
                constructor(data) {
                    this.data = data;
                }
            },
        },
        Gio: {
            IOErrorEnum: {NOT_FOUND: 1},
            FileCreateFlags: {REPLACE_DESTINATION: 1},
            File: {
                new_for_path: p => ({get_path: () => p}),
                new_build_filenamev: parts => ({
                    get_path: () => path.posix.join(...parts),
                    query_exists: () => fileExists,
                    replace_contents_async(bytes) {
                        replaceCalls++;
                        writtenContents = new TextDecoder().decode(bytes.data);
                        return Promise.resolve();
                    },
                }),
            },
        },
    });

    const utils = Object.create(DesktopFolderUtils.prototype);
    utils.Enums = {XDG_USER_DIRS: 'user-dirs.dirs', DEFAULT_DESKTOP_NAME: 'Desktop'};

    // 1. Missing user-dirs.dirs + null GLib fallback returns ~/Desktop.
    assert.equal(utils.getDesktopDir().get_path(), '/home/alice/Desktop');

    // 2. Missing XDG_DESKTOP_DIR= line returns null instead of throwing.
    assert.equal(utils._parseUserDirsFile('XDG_DOWNLOAD_DIR="$HOME/Downloads"\n'), null);

    // 3. Round-trip with =, ", $, \, ` inside $HOME.
    const trickyPath = '/home/alice/My=Desk "1" $HOME \\ `tick`';
    await utils._writeXdgUserDirsDesktopFile(trickyPath);
    assert.equal(utils._parseUserDirsFile(writtenContents), trickyPath);

    // 4. Appends XDG_DESKTOP_DIR when existing file has other entries only.
    fileExists = true;
    fileContents = 'XDG_DOWNLOAD_DIR="$HOME/Downloads"\n';
    await utils._writeXdgUserDirsDesktopFile('/tmp/other=dir');
    assert.ok(writtenContents.includes('XDG_DOWNLOAD_DIR="$HOME/Downloads"'));
    assert.equal(utils._parseUserDirsFile(writtenContents), '/tmp/other=dir');

    // 5. _replaceFileContentsAsync stops when mkdir_with_parents fails (-1).
    replaceCalls = 0;
    const failingFile = {
        get_path: () => '/nope/user-dirs.dirs',
        replace_contents_async() {
            replaceCalls++;
            return Promise.reject(
                Object.assign(new Error('NOT_FOUND'), {matches: (_d, c) => c === 1})
            );
        },
    };
    await utils._replaceFileContentsAsync(failingFile, 'x');
    assert.equal(replaceCalls, 1);
    assert.equal(mkdirCalls, 1);
});

test('desktopFolderMonitor.js serializes getFileList with _updateFileList and cleans up on stopMonitoring()', async () => {
    const source = stripModuleSyntax(readFile('app/desktopFolderMonitor.js'));
    let removedSources = [];
    let volumeDisconnected = [];
    let vfsDisconnected = [];

    const DesktopMonitor = vm.runInNewContext(`${source}\nDesktopMonitor`, {
        IconCreator: null,
        DesktopFolderUtils: class {
            _stopMonitoring() {}
        },
        Gio: {IOErrorEnum: {NOT_FOUND: 1, CANCELLED: 2}},
        GLib: {
            PRIORITY_DEFAULT: 0,
            SOURCE_REMOVE: false,
            get_monotonic_time: () => 0,
            source_remove: id => removedSources.push(id),
        },
        _: s => s,
        console: {log() {}, error() {}},
    });

    const mon = Object.create(DesktopMonitor.prototype);
    mon._forcedExit = false;
    mon._readingDesktopFiles = false;
    mon._updateFileListPromise = null;
    mon._fileList = [];
    mon.desktopManager = {refreshDesktop: () => Promise.resolve()};
    let inFlight = 0;
    let maxConcurrent = 0;
    let finishFirst;
    mon._doReadAsync = () => {
        inFlight++;
        maxConcurrent = Math.max(maxConcurrent, inFlight);
        if (maxConcurrent === 1 && !finishFirst) {
            return new Promise(resolve => {
                finishFirst = () => {
                    inFlight--;
                    resolve(['first']);
                };
            });
        }
        inFlight--;
        return Promise.resolve(['second']);
    };

    const pUpdate = mon._updateFileList();
    const pGet = mon.getFileList();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(maxConcurrent, 1, 'getFileList must wait for in-flight _updateFileList');
    finishFirst();
    await pUpdate;
    const result = await pGet;
    assert.deepEqual(result, ['second']);
    assert.equal(maxConcurrent, 1);

    // stopMonitoring cleans up volume signals, mount-removed timers, and VFS signal.
    mon._volumeMonitor = {disconnect: id => volumeDisconnected.push(id)};
    mon._mountAddedId = 11;
    mon._mountRemovedId = 12;
    mon._mountRemovedTimeoutIDs = new Set([21, 22]);
    mon.DBusUtils = {
        GtkVfsMetadata: {
            _connectSignals: {AttributeChanged: () => {}},
            _connectSignalsIDs: {AttributeChanged: 33},
            _proxy: {disconnectSignal: id => vfsDisconnected.push(id)},
        },
    };
    mon.stopMonitoring();
    assert.equal(mon._forcedExit, true);
    assert.deepEqual(volumeDisconnected, [11, 12]);
    assert.deepEqual(removedSources, [21, 22]);
    assert.deepEqual(vfsDisconnected, [33]);
    assert.equal(await mon.getFileList(), null);

    // getFileList must NOT deadlock while _updateFileList is sleeping in retry backoff.
    const retryMon = Object.create(DesktopMonitor.prototype);
    retryMon._forcedExit = false;
    retryMon._readingDesktopFiles = false;
    retryMon._readInFlightPromise = null;
    retryMon._fileList = [];
    retryMon._lastReadFailed = false;
    retryMon.desktopManager = {refreshDesktop: () => Promise.resolve()};
    let releaseRetryDelay;
    retryMon.DesktopIconsUtil = {
        waitDelayMs: () => new Promise(resolve => {
            releaseRetryDelay = resolve;
        }),
    };
    let readAttempt = 0;
    retryMon._doReadAsync = () => {
        readAttempt++;
        if (readAttempt === 1) {
            retryMon._lastReadFailed = true;
            return Promise.resolve(null);
        }
        retryMon._lastReadFailed = false;
        return Promise.resolve([`attempt-${readAttempt}`]);
    };
    const pBackoffUpdate = retryMon._updateFileList();
    // Let _updateFileList complete failing attempt 1 and park inside waitDelayMs.
    await new Promise(resolve => setImmediate(resolve));
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(typeof releaseRetryDelay, 'function', '_updateFileList should be sleeping in retry backoff');

    // getFileList() must proceed immediately while _updateFileList sleeps.
    const listDuringBackoff = await retryMon.getFileList();
    assert.deepEqual(listDuringBackoff, ['attempt-2']);

    releaseRetryDelay();
    await pBackoffUpdate;
    assert.deepEqual(retryMon._fileList, ['attempt-3']);
});

test('shortcutManager.js and preferences.js behavioral fixes', async () => {
    // 1. ShortcutManager: writeActionShortcut deletes default override, _setTextEntryAccelState uses [].
    const smSource = stripModuleSyntax(readFile('app/shortcutManager.js'));
    const ShortcutManager = vm.runInNewContext(`${smSource}\nShortcutManager`, {
        Adw: {ActionRow: class {}, PreferencesGroup: class {}},
        Gdk: {},
        Gio: {},
        GLib: {Variant: class {}},
        GObject: {registerClass: cls => cls},
        Gtk: {},
        Pango: {},
        _: s => s,
        DefaultShortcuts: {findFiles: {Accel: '<Control>F'}},
        GlobalShortcuts: {},
        console: {log() {}},
    });
    const sm = Object.create(ShortcutManager.prototype);
    sm._localShortcuts = {findFiles: {Accel: '<Control>F'}, cleanUpIcons: {Accel: ''}};
    sm._overRideMap = new Map([['findFiles', '<Control>K']]);
    sm._userShortcutMonitor = 1;
    sm._desktopSettings = {
        block_signal_handler() {},
        unblock_signal_handler() {},
        set_value() {},
    };
    const setAccels = [];
    sm._mainApp = {
        lookup_action: () => ({}),
        set_accels_for_action: (name, accels) => setAccels.push([name, accels]),
    };
    sm.writeActionShortcut('findFiles', '<Control>F');
    assert.equal(sm._overRideMap.has('findFiles'), false, 'default accel deletes override');
    sm.writeActionShortcut('findFiles', '');
    assert.equal(sm._overRideMap.get('findFiles'), '', 'non-default empty accel persists');

    setAccels.length = 0;
    sm._setTextEntryAccelState(false);
    assert.ok(setAccels.length > 0);
    assert.ok(setAccels.every(([, accels]) => Array.isArray(accels) && accels.length === 0));

    // 2. Preferences: show-desktop-widgets does not fall through to reLoadDesktop;
    //    _updateTerminalSettings keeps list until async reads settle and clears _terminal when empty.
    const prefSource = stripModuleSyntax(readFile('app/preferences.js'));
    const Preferences = vm.runInNewContext(`${prefSource}\nPreferences`, {
        Adw: {}, GLib: {}, Gtk: {}, Gio: {SettingsSchemaSource: {}, FileMonitorFlags: {WATCH_MOVES: 1}},
        Gdk: {}, DesktopAppInfo: {}, DesktopWidgetCapability: true, _: s => s,
        console: {log() {}, error() {}},
    });
    const prefs = Object.create(Preferences.prototype);
    let widgetChanged = 0;
    let reloads = 0;
    let settingsCb;
    prefs._Enums = {SortOrder: {ORDER: 'arrangeorder'}};
    prefs.desktopSettings = {
        connect: (_sig, cb) => (settingsCb = cb),
        get_boolean: () => true,
    };
    prefs.gtkSettings = {connect() {}};
    prefs._gtkSettings = {connect() {}};
    prefs._adwStyleManager = {connect() {}};
    prefs.accentColorsAvailable = true;
    prefs._desktopManager = {
        onWidgetDisplayChanged: () => {
            widgetChanged++;
            return Promise.resolve();
        },
        reLoadDesktop: () => {
            reloads++;
            return Promise.resolve();
        },
    };
    // Run only desktopSettings changed handler check via _monitorDesktopSettings stubbing IconTheme
    const PrefsWithGtk = vm.runInNewContext(`${prefSource}\nPreferences`, {
        Adw: {}, GLib: {},
        Gtk: {IconTheme: {get_for_display: () => ({connect() {}})}},
        Gio: {SettingsSchemaSource: {}, FileMonitorFlags: {WATCH_MOVES: 1}},
        Gdk: {Display: {get_default: () => ({})}},
        DesktopAppInfo: {}, DesktopWidgetCapability: true, _: s => s,
        console: {log() {}, error() {}},
    });
    Object.setPrototypeOf(prefs, PrefsWithGtk.prototype);
    prefs._monitorDesktopSettings();
    settingsCb(null, 'show-desktop-widgets');
    assert.equal(widgetChanged, 1);
    assert.equal(reloads, 0);

    // Terminal reload keeps existing list during await and clears _terminal when empty
    let finishConf;
    const oldTerm = {name: 'old'};
    prefs._terminalGioDesktopAppInfoList = [oldTerm];
    prefs._terminal = oldTerm;
    prefs._updateTerminalXdgConf = () => new Promise(resolve => {
        finishConf = resolve;
    });
    prefs._updateTerminalXdgData = () => Promise.resolve([]);
    prefs._updateTerminalDconfSettings = () => [];
    const termPromise = prefs._updateTerminalSettings();
    assert.deepEqual(prefs._terminalGioDesktopAppInfoList, [oldTerm]);
    finishConf([]);
    await termPromise;
    assert.deepEqual(prefs._terminalGioDesktopAppInfoList, []);
    assert.equal(prefs._terminal, null);
});

test('adw-ding.js bounds _installFile retry, uses safe Gio.Subprocess argv, and preserves files on replacement shutdown', async () => {
    const source = readFile('app/adw-ding.js');
    assert.ok(source.includes("ARGV.includes('-E') || ARGV.includes('--asdesktop')"));
    assert.ok(!source.includes('spawn_command_line_async'));
    assert.ok(!source.includes('_LocalFilePrototype'));

    const classStart = source.indexOf('const adWDingApp = GObject.registerClass(');
    const classEnd = source.indexOf('const asDesktop = ARGV.includes');
    const classSource = source.slice(classStart, classEnd);

    const spawned = [];
    let mkdirCalls = 0;
    let replaceCalls = 0;
    const deletedPaths = [];

    const adWDingApp = vm.runInNewContext(`${classSource}\nadWDingApp`, {
        Adw: {Application: class {}},
        GObject: {registerClass: cls => cls},
        appID: 'io.github.lorddaviddev.dding',
        appPath: '/io/github/lorddaviddev/dding',
        testAppID: 'io.github.lorddaviddev.ddingtest',
        GLib: {
            PRIORITY_DEFAULT: 0,
            build_filenamev: parts => path.posix.join(...parts),
            get_user_data_dir: () => '/home/alice/.local/share/dir "quoted"',
            path_get_dirname: p => path.posix.dirname(p),
            path_get_basename: p => path.posix.basename(p),
            mkdir_with_parents: () => {
                mkdirCalls++;
                return -1;
            },
        },
        Gio: {
            IOErrorEnum: {NOT_FOUND: 1},
            FileCreateFlags: {REPLACE_DESTINATION: 1},
            SubprocessFlags: {NONE: 0},
            Subprocess: {
                new: (argv, flags) => {
                    spawned.push({argv: Array.from(argv), flags});
                    return {};
                },
            },
            File: {
                new_for_uri: () => ({
                    load_contents_async: () => Promise.resolve([true, new Uint8Array([1, 2])]),
                }),
                new_for_path: p => ({
                    get_path: () => p,
                    query_exists: () => false,
                    replace_contents_async: () => {
                        replaceCalls++;
                        return Promise.reject(
                            Object.assign(new Error('not found'), {matches: (_d, c) => c === 1})
                        );
                    },
                    delete: () => deletedPaths.push(p),
                }),
            },
        },
        console: {log() {}, error() {}},
        logError() {},
    });

    const app = Object.create(adWDingApp.prototype);
    app.asDesktop = true;
    app._replaced = false;

    // 1. Bounded _installFile retry does not recurse infinitely when mkdir fails.
    const installed = await app._installFile('resource:///a.desktop', '/dst/dir/a.desktop');
    assert.equal(installed, false);
    assert.equal(replaceCalls, 1);
    assert.equal(mkdirCalls, 1);

    // 2. _refreshIconCache and _refreshDesktopDatabase use safe argv Subprocess.new.
    app._refreshIconCache(false);
    app._refreshDesktopDatabase(false);
    assert.deepEqual(spawned, [
        {
            argv: [
                'gtk-update-icon-cache', '-q', '-t', '-f',
                '/home/alice/.local/share/dir "quoted"/icons/hicolor',
            ],
            flags: 0,
        },
        {
            argv: [
                'update-desktop-database', '-q',
                '/home/alice/.local/share/dir "quoted"/applications',
            ],
            flags: 0,
        },
    ]);

    // 3. _onShutdown preserves installed files when replaced by another instance.
    app._replaced = true;
    app.desktopManager = {terminateProgram() {}};
    app.appDesktopFile = '/home/alice/.local/share/applications/dding.desktop';
    app.appIcon = '/home/alice/.local/share/icons/dding.svg';
    app._onShutdown();
    assert.deepEqual(deletedPaths, []);
});

test('adwPreferencesWindow.js fixes GTypes, ListStore item_type, ComboRowWithKey, and watch ref cleanup', () => {
    const source = readFile('app/adwPreferencesWindow.js');
    assert.ok(source.includes("GTypeName: 'DdingPreferencesList'"));
    assert.ok(source.includes("GTypeName: 'DdingComboRowWithKey'"));
    assert.ok(source.includes('prefsWindow.set_visible_page(prefsFrame)'));
    assert.ok(source.includes('item_type: ListObject.$gtype'));
    assert.ok(source.includes('this.remoteActions?.list_actions().length'));
    assert.ok(source.includes('gesture.get_current_event_state()'));
    assert.ok(!source.includes('aboutDialog.modal'));
    assert.ok(!source.includes('get_minor_version'));
    assert.ok(!source.includes('set_can_navigate_back'));
    assert.ok(!source.includes('weblate'));
    assert.ok(source.includes('https://github.com/LordDavidDev/dding'));
    assert.ok(!source.includes('foreground="red"'));
    assert.ok(source.includes("css_classes: ['error']"));
});

test('adwPreferencesWindow.js updates remote action groups on async action-added/removed and disconnects on destroy', () => {
    const source = stripModuleSyntax(readFile('app/adwPreferencesWindow.js'));
    let watchedAppearCb = null;
    let watchedVanishCb = null;
    const unwatchedIds = [];
    const actionSignals = new Map();
    const disconnectedSignals = [];
    let nextSigId = 1;
    let listedActions = [];
    let listActionsCalls = 0;

    const fakeActionGroup = {
        connect(sig, cb) {
            const id = nextSigId++;
            actionSignals.set(id, {sig, cb});
            return id;
        },
        disconnect(id) {
            disconnectedSignals.push(id);
            actionSignals.delete(id);
        },
        list_actions() {
            listActionsCalls++;
            return [...listedActions];
        },
        emit(sig) {
            for (const {sig: s, cb} of [...actionSignals.values()]) {
                if (s === sig)
                    cb();
            }
        },
    };

    const AdwPreferencesWindow = vm.runInNewContext(`${source}\nAdwPreferencesWindow`, {
        Adw: {
            AboutDialog: class {},
            ActionRow: class {},
            ComboRow: class {},
            PreferencesGroup: class {},
        },
        Gdk: {},
        Gio: {
            BusType: {SESSION: 2},
            BusNameWatcherFlags: {NONE: 0},
            DBus: {
                session: {},
                watch_name: (_bus, _name, _flags, onAppear, onVanish) => {
                    watchedAppearCb = onAppear;
                    watchedVanishCb = onVanish;
                    return 42;
                },
                unwatch_name: id => unwatchedIds.push(id),
            },
            DBusActionGroup: {
                get: () => fakeActionGroup,
            },
        },
        GLib: {},
        GObject: {
            Object: class {},
            ParamSpec: {string: () => ({})},
            ParamFlags: {READWRITE: 1},
            registerClass: (...args) => args[args.length - 1],
        },
        Gtk: {
            Box: class {},
            Window: class {},
        },
        DesktopFolderUtils: class {
            _stopMonitoring() {}
        },
        Enums: {
            APP_ID: 'io.github.lorddaviddev.dding',
            APP_PATH: '/io/github/lorddaviddev/dding',
        },
        _: s => s,
        logError() {},
    });

    const win = Object.create(AdwPreferencesWindow.prototype);
    win._stopMonitoring = () => {};
    win._clearWindowRefs = () => {};
    const shortcutUpdates = [];
    const cssUpdates = [];
    win.shortcutGroup = {update: actions => shortcutUpdates.push(actions ? actions.list_actions() : null)};
    win.cssOverrideGroup = {update: actions => cssUpdates.push(actions ? actions.list_actions() : null)};

    win.getRemoteActions();
    assert.equal(typeof watchedAppearCb, 'function');

    // Name appears with empty async action list initially.
    watchedAppearCb({}, 'io.github.lorddaviddev.dding', ':1.5');
    assert.ok(listActionsCalls >= 1, 'must trigger async DescribeAll via list_actions()');
    assert.equal(actionSignals.size, 2, 'must connect action-added and action-removed');
    assert.deepEqual(shortcutUpdates.at(-1), []);

    // Async D-Bus actions arrive via action-added.
    listedActions = ['openShortcutViewer', 'reloadCSS'];
    fakeActionGroup.emit('action-added');
    assert.deepEqual(shortcutUpdates.at(-1), ['openShortcutViewer', 'reloadCSS']);
    assert.deepEqual(cssUpdates.at(-1), ['openShortcutViewer', 'reloadCSS']);

    // Action removed triggers refresh.
    listedActions = ['reloadCSS'];
    fakeActionGroup.emit('action-removed');
    assert.deepEqual(shortcutUpdates.at(-1), ['reloadCSS']);

    // destroy() disconnects signals and unwatches D-Bus name.
    win.destroy();
    assert.equal(actionSignals.size, 0, 'destroy must disconnect action-group signals');
    assert.equal(disconnectedSignals.length, 2);
    assert.deepEqual(unwatchedIds, [42]);

    // Vanish path cleans up cleanly too.
    watchedVanishCb({}, 'io.github.lorddaviddev.dding');
    assert.equal(win.remoteActions, null);
});

test('shortcutManager.js EditableShortcutRow unparents closing popover on label destroy and clears idle source', () => {
    const smSource = stripModuleSyntax(readFile('app/shortcutManager.js'));
    const idleCallbacks = new Map();
    const removedIdleIds = [];
    let nextIdleId = 1;
    let unparentCalls = 0;
    const labelSignals = new Map();
    const popoverSignals = new Map();
    let nextSig = 1;

    const EditableShortcutRow = vm.runInNewContext(`${smSource}\nEditableShortcutRow`, {
        Adw: {ActionRow: class {}, PreferencesGroup: class {}},
        Gdk: {KEY_Escape: 0xff1b},
        Gio: {},
        GLib: {
            PRIORITY_DEFAULT_IDLE: 200,
            SOURCE_REMOVE: false,
            Variant: class {},
            idle_add: (_prio, cb) => {
                const id = nextIdleId++;
                idleCallbacks.set(id, cb);
                return id;
            },
            source_remove: id => {
                removedIdleIds.push(id);
                idleCallbacks.delete(id);
            },
        },
        GObject: {registerClass: cls => cls},
        Gtk: {
            Align: {END: 1, CENTER: 2},
            PositionType: {BOTTOM: 3},
            EntryIconPosition: {PRIMARY: 0, SECONDARY: 1},
            EventControllerKey: class {
                connect() {}
            },
            Entry: class {
                add_controller() {}
                grab_focus_without_selecting() {}
                connect() {}
            },
            Popover: class {
                set_parent(p) {
                    this._parent = p;
                }

                get_parent() {
                    return this._parent;
                }

                unparent() {
                    unparentCalls++;
                    this._parent = null;
                }

                set_position() {}
                popup() {}
                popdown() {}
                connect(sig, cb) {
                    const id = nextSig++;
                    popoverSignals.set(id, {sig, cb});
                    return id;
                }
            },
        },
        Pango: {},
        _: s => s,
        DefaultShortcuts: {findFiles: {Accel: '<Control>F'}},
        GlobalShortcuts: {},
        console: {log() {}},
    });

    const row = Object.create(EditableShortcutRow.prototype);
    row.changingKey = false;
    row.defaultAccel = '<Control>F';
    row._currentAccel = '<Control>F';
    row.actionNamed = 'findFiles';
    row.updateRow = () => {};
    row.accelLabel = {
        set_label() {},
        connect(sig, cb) {
            const id = nextSig++;
            labelSignals.set(id, {sig, cb});
            return id;
        },
        disconnect(id) {
            labelSignals.delete(id);
        },
    };

    row.setShortcut();
    for (const {sig, cb} of [...popoverSignals.values()]) {
        if (sig === 'closed')
            cb();
    }
    assert.equal(idleCallbacks.size, 1, 'popover close schedules deferred unparent');
    assert.equal(labelSignals.size, 1, 'popover close watches accelLabel destroy');

    // Destroy accelLabel before the idle fires: must unparent once and cancel idle.
    for (const {sig, cb} of [...labelSignals.values()]) {
        if (sig === 'destroy')
            cb();
    }
    assert.equal(unparentCalls, 1, 'popover must unparent immediately on label destroy');
    assert.equal(removedIdleIds.length, 1, 'pending unparent idle source must be removed');
    assert.equal(idleCallbacks.size, 0);
});
