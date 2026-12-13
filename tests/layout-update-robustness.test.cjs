/* eslint-env node */
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {test} = require('node:test');
const vm = require('node:vm');

const repoRoot = path.resolve(__dirname, '..');

function readFile(relPath) {
    return fs.readFileSync(path.join(repoRoot, relPath), 'utf8');
}

function stripModuleSyntax(source) {
    return source
        .replace(/^\s*import\s+[\s\S]*?from\s+['"][^'"]+['"];\s*$/gm, '')
        .replace(/^\s*import\s+['"][^'"]+['"];\s*$/gm, '')
        .replace(/^\s*export\s*\{[^}]*\};\s*$/gm, '')
        .replace(/\bexport\s+(?=(?:async\s+)?(?:function|class|const|let|var)\b)/g, '');
}

test('DesktopManager refuses to overwrite or prune layout when startup is pending or desktop dir is unavailable', () => {
    const source = stripModuleSyntax(readFile('app/desktopManager.js'));
    const DesktopManager = vm.runInNewContext(`${source}\nDesktopManager`, {
        AppChooser: {},
        AskRenamePopup: {},
        AutoAr: {},
        ClipboardManager: class {},
        DesktopDropOperations: {},
        DesktopMenu: {},
        DesktopMonitor: {},
        DragManager: {},
        DropSession: {},
        FileItemMenu: {},
        GnomeShellDragDrop: {},
        ShortcutManager: class {},
        ShowErrorPopup: {},
        StackItem: {},
        TemplatesScriptsManager: {},
        WindowManager: {},
        WidgetManager: {},
        LayoutManager: class {},
        Gtk: {},
        Gdk: {},
        Gio: {},
        GLib: {},
        GLibUnix: {},
        _: s => s,
        console: {log() {}, error() {}},
        logError() {},
    });

    for (const [label, patch] of [
        ['pending startup windows', {windowsPromiseResolve: () => {}}],
        ['desktop error state', {_desktopHasErrorState: true}],
        ['unavailable desktop directory', {desktopMonitor: {desktopDirUnavailable: true}}],
    ]) {
        let layoutCalls = 0;
        const dm = Object.create(DesktopManager.prototype);
        dm.windowsPromiseResolve = null;
        dm._desktopHasErrorState = false;
        dm.desktopMonitor = {desktopDirUnavailable: false};
        dm._displayList = [];
        dm._compositeStackList = null;
        dm.windowManager = {desktops: []};
        dm.Prefs = {keepArranged: true, keepStacked: false, freePositionIcons: false};
        dm.widgetManager = {exportPlacements: () => ({})};
        dm.layoutManager = {
            captureLayout: () => {
                layoutCalls++;
                return {};
            },
            rememberAdaptedLayout: () => {
                layoutCalls++;
            },
            reconcileLayout: () => {
                layoutCalls++;
            },
            applyRememberedIconPositions: () => {
                layoutCalls++;
            },
        };
        Object.assign(dm, patch);

        dm._rememberSettledDesktopLayout({operationFlags: {applyAffine: true}});
        assert.equal(dm.reconcileLayout(), false, `${label}: reconcileLayout should return false`);
        dm._rememberArrangedLayout();
        assert.equal(layoutCalls, 0, `${label}: layout persistence must not run`);
    }
});

test('DesktopMonitor tracks desktopDirUnavailable on missing directory and clears it on valid read', async () => {
    const source = stripModuleSyntax(readFile('app/desktopFolderMonitor.js'));
    const DesktopMonitor = vm.runInNewContext(`${source}\nDesktopMonitor`, {
        IconCreator: null,
        DesktopFolderUtils: class {
            _stopMonitoring() {}
        },
        Gio: {
            Cancellable: class {
                is_cancelled() {
                    return false;
                }

                cancel() {}
            },
            FileQueryInfoFlags: {NONE: 0, NOFOLLOW_SYMLINKS: 1},
            FileType: {UNKNOWN: 0, REGULAR: 1, DIRECTORY: 2, SYMBOLIC_LINK: 3},
            IOErrorEnum: {NOT_FOUND: 1, CANCELLED: 2},
        },
        GLib: {
            PRIORITY_DEFAULT: 0,
            SOURCE_REMOVE: false,
            get_monotonic_time: () => 0,
        },
        _: s => s,
        console: {log() {}, error() {}},
    });

    const mon = Object.create(DesktopMonitor.prototype);
    mon._forcedExit = false;
    mon._desktopFilesChanged = false;
    mon._forceDraw = false;
    mon._desktopEnumerateCancellable = null;
    mon._lastReadFailed = false;
    mon._desktopDirUnavailable = false;
    mon.Enums = {DEFAULT_ATTRIBUTES: ''};
    mon.DesktopIconsUtil = {
        getExtraFolders: () => [],
        getMounts: () => [],
    };
    mon.FileUtils = {
        enumerateDirOrEmpty: () => Promise.resolve([]),
    };

    let dirType = 0; // UNKNOWN / missing
    mon._desktopDir = {
        query_file_type: () => dirType,
        get_path: () => '/tmp/missing-desktop',
    };

    await mon._doReadAsync();
    assert.equal(mon.desktopDirUnavailable, true, 'Missing desktop directory must mark desktopDirUnavailable');

    dirType = 2; // DIRECTORY
    await mon._doReadAsync();
    assert.equal(mon.desktopDirUnavailable, false, 'Valid desktop directory must clear desktopDirUnavailable');
});

test('dingManager.js ShortcutManager ignores unchanged GSettings notifications', () => {
    const source = readFile('dingManager.js');
    const start = source.indexOf('var ShortcutManager = class {');
    assert.notEqual(start, -1, 'ShortcutManager class not found in dingManager.js');

    let removed = [];
    let added = [];
    let settingsCb;
    let currentAccel = ['<Super>d'];

    const ShortcutManager = vm.runInNewContext(
        `${source.slice(start)}\nShortcutManager`,
        {
            GlobalShortcuts: {toggleVisibility: {}},
            Main: {
                wm: {
                    addKeybinding: name => added.push(name),
                    removeKeybinding: name => removed.push(name),
                },
                layoutManager: {monitors: [{}]},
            },
            Meta: {KeyBindingFlags: {IGNORE_AUTOREPEAT: 0}},
            Shell: {ActionMode: {NORMAL: 0}},
            console: {error() {}},
        }
    );

    const manager = new ShortcutManager({
        settings: {
            get_strv: () => [...currentAccel],
            connect: (_sig, cb) => {
                settingsCb = cb;
                return 1;
            },
            disconnect() {},
        },
        remoteDingActions: {activate_action() {}},
    });

    assert.deepEqual(added, ['togglevisibility']);
    added = [];
    removed = [];

    // Spurious dconf-update notification with identical strv must not rebind.
    settingsCb(null, 'togglevisibility');
    assert.deepEqual(removed, []);
    assert.deepEqual(added, []);

    // Actual keybinding change must remove and re-add.
    currentAccel = ['<Super><Shift>d'];
    settingsCb(null, 'togglevisibility');
    assert.deepEqual(removed, ['togglevisibility']);
    assert.deepEqual(added, ['togglevisibility']);

    manager.disable();
});
