/* SPDX-License-Identifier: GPL-3.0-or-later */
// Run: gjs -m tests/non-utf8-names.gjs.js <folder with fixtures>
// The fixtures are made by non-utf8-names.test.cjs. GJS throws when it
// converts a file name that is not valid UTF-8 to a string, so these checks
// use real files with such names.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GdkPixbuf from 'gi://GdkPixbuf';
import GnomeDesktop from 'gi://GnomeDesktop?version=4.0';
import * as Enums from '../app/enums.js';
import * as FileUtils from '../utils/fileUtils.js';

const fileProto = Gio.File.prototype;
for (const method of ['enumerate_children_async', 'query_info_async',
    'delete_async'])
    Gio._promisify(fileProto, method);
Gio._promisify(Gio.FileEnumerator.prototype, 'next_files_async');
Gio._promisify(Gio.FileEnumerator.prototype, 'close_async');

const GioUnix = await import('gi://GioUnix?version=2.0')
    .then(module => module.default).catch(() => null);
const DesktopAppInfo = GioUnix?.DesktopAppInfo ?? Gio.DesktopAppInfo;

const assert = (condition, message) => {
    if (!condition)
        throw new Error(message);
};
const equal = (actual, expected, message) => {
    assert(actual === expected,
        `${message}: expected ${JSON.stringify(expected)}, ` +
        `got ${JSON.stringify(actual)}`);
};
const throws = (callback, message) => {
    try {
        callback();
    } catch (e) {
        return e;
    }
    throw new Error(message);
};

const [folderPath] = ARGV;
const folder = Gio.File.new_for_path(folderPath);
const desktop = folder.get_child('desktop');
const other = folder.get_child('other');
const child = (dir, escapedName) =>
    Gio.File.new_for_uri(`${dir.get_uri()}/${escapedName}`);

// Loads a class from its source without the application imports.
function loadClass(path, name, globals) {
    const [, bytes] = Gio.File.new_for_path(path).load_contents(null);
    const source = new TextDecoder().decode(bytes)
        .replace(/^import [^;]*;\n/gm, '').replace(/^export \{.*\};\n/gm, '');
    return new Function(...Object.keys(globals),
        `${source}\nreturn ${name};`)(...Object.values(globals));
}

const latin1 = child(desktop, 'caf%E9.txt');
const latin1Other = child(desktop, 'caf%E8.txt');
const hidden = child(desktop, '.caf%E9');
const normal = desktop.get_child('normal.txt');
const lookalike = desktop.get_child('caf%E9.txt');

// The fixtures really have names that GJS cannot convert.
throws(() => latin1.get_basename(), 'The fixture name is valid UTF-8');

// enumerateDir keeps returning infos unless children are asked for.
const infos = await FileUtils.enumerateDir(desktop);
assert(infos.every(info => info instanceof Gio.FileInfo),
    'enumerateDir changed its default result');

const pairs = await FileUtils.enumerateDirOrEmpty(desktop, null,
    GLib.PRIORITY_DEFAULT, Enums.DEFAULT_ATTRIBUTES, {withChildren: true});
equal(pairs.length, infos.length, 'Children were not all enumerated');
const pairFor = file => pairs.find(([, pairChild]) => pairChild.equal(file));
for (const file of [latin1, latin1Other, hidden, normal, lookalike])
    assert(pairFor(file), `${file.get_uri()} was not enumerated as a child`);
const [latin1Info, latin1Child] = pairFor(latin1);
equal(latin1Info.get_display_name(), 'caf�.txt (invalid encoding)',
    'Display name');
assert(latin1Info.has_attribute(Gio.FILE_ATTRIBUTE_UNIX_GID),
    'unix::gid is not queried');
(await latin1Child.query_info_async('standard::size',
    Gio.FileQueryInfoFlags.NONE, GLib.PRIORITY_DEFAULT, null)).get_size();

// Name keys: basenames are unchanged, other names get a unique key.
equal(FileUtils.getFileNameKey(normal), 'normal.txt', 'Normal key');
equal(FileUtils.getFileNameKey(lookalike), 'caf%E9.txt', 'Lookalike key');
equal(FileUtils.getFileNameKey(latin1), 'caf%E9.txt/', 'Latin-1 key');
equal(FileUtils.getFileNameKey(latin1Other), 'caf%E8.txt/', 'Other key');
equal(FileUtils.getFileNameKey(child(other, 'caf%E9.txt')), 'caf%E9.txt/',
    'The key depends on the folder');
equal(FileUtils.getFileNameKey(hidden)[0], '.', 'Hidden key');
equal(FileUtils.getPathOrNull(latin1), null, 'Path of a Latin-1 name');
equal(FileUtils.getPathOrNull(normal), normal.get_path(), 'Normal path');

// Links to such files fail with a clear error, not a conversion error.
let linkError = null;
try {
    await FileUtils.createUniqueSymbolicLink(other, latin1);
} catch (e) {
    linkError = e;
}
assert(linkError, 'Linking to a Latin-1 name did not fail');
assert(linkError.matches?.(Gio.IOErrorEnum,
    Gio.IOErrorEnum.INVALID_FILENAME), `Unclear link error ${linkError}`);
(await FileUtils.createUniqueSymbolicLink(other, normal)).delete(null);

// Deleting a folder deletes such names too.
const doomed = folder.get_child('doomed');
doomed.make_directory(null);
child(doomed, 'x%FF').create(Gio.FileCreateFlags.NONE, null).close(null);
await FileUtils.recursivelyDeleteDir(doomed, true);
assert(!doomed.query_exists(null), 'A folder with a Latin-1 name survived');

// Icons of real files.
const currentGid = (() => {
    const probe = folder.get_child('probe');
    probe.create(Gio.FileCreateFlags.NONE, null).close(null);
    const gid = probe.query_info('unix::gid', 0, null)
        .get_attribute_uint32('unix::gid');
    probe.delete(null);
    return gid;
})();
const DesktopIconItem = class {
    constructor(desktopManager, fileTypeEnum) {
        this._desktopManager = desktopManager;
        this.FileUtils = desktopManager.FileUtils;
        this.Prefs = desktopManager.Prefs;
        this.Enums = desktopManager.Enums;
        this._fileTypeEnum = fileTypeEnum;
    }
};
const FileItemIcon = loadClass('app/fileItemIcon.js', 'FileItemIcon', {
    Gtk: {}, Gdk: {}, Gio, GLib, DesktopIconItem, _: text => text,
});
const DesktopFileIcon = loadClass('app/desktopFileIcon.js',
    'DesktopFileIcon', {
        Gdk: {}, Gio, GLib, DesktopAppInfo, FileItemIcon, _: text => text,
    });
const desktopManager = {
    FileUtils, Enums, Prefs: {showLinkEmblem: false}, writableByOthers: false,
};
const query = file => file.query_info(Enums.DEFAULT_ATTRIBUTES,
    Gio.FileQueryInfoFlags.NONE, null);
const icon = (file, info = query(file), Icon = FileItemIcon) =>
    new Icon(desktopManager, file, info, Enums.FileType.NONE, null);

const latin1Icon = icon(latin1Child, latin1Info);
equal(latin1Icon.displayName, 'caf�.txt (invalid encoding)', 'Label');
equal(latin1Icon.fileName, 'caf%E9.txt/', 'fileName key');
equal(latin1Icon.editName, 'caf�.txt', 'Rename text');
equal(latin1Icon.path, null, 'Path');
equal(latin1Icon.uri, latin1.get_uri(), 'URI');
const executableIcon = icon(child(desktop, 'run%E9'));
assert(executableIcon.attributeCanExecute, 'The fixture is not executable');
equal(executableIcon.execLine, null, 'Executable without a path');
const normalIcon = icon(normal);
equal(normalIcon.fileName, 'normal.txt', 'Normal fileName');
equal(normalIcon.editName, 'normal.txt', 'Normal rename text');
equal(normalIcon.path, normal.get_path(), 'Normal path');

// A link to such a file is shown, its target is not followed.
const SymLinkIcon = loadClass('app/symLinkIcon.js', 'SymLinkIcon', {
    Gio, GLib, _: text => text,
});
const link = desktop.get_child('link');
const linkIcon = new SymLinkIcon(FileItemIcon, desktopManager, link,
    query(link), Enums.FileType.NONE, null);
assert(linkIcon._isSymlink && !linkIcon._symlinkFileMonitor,
    'A link to a Latin-1 name is not shown');

// Thumbnails made locally read the image without its path.
const ThumbnailLoader = loadClass('app/thumbnails.js', 'ThumbnailLoader', {
    Cairo: null, Gdk: {}, GdkPixbuf, GLib, Gio, GnomeDesktop, Poppler: null,
});
const thumbnail = Object.create(ThumbnailLoader.prototype)
    ._loadImageAsIcon(icon(child(desktop, 'img%E9.png')), null);
assert(thumbnail?.get_width() > 0, 'No thumbnail for a Latin-1 image name');

// Copied and dragged text lists the URI when there is no path string.
const ClipboardManager = loadClass('app/clipboardManager.js',
    'ClipboardManager', {
        Gdk: {}, Gio, ContentReader: null, WebUtils: null,
    });
const clipboard = Object.create(ClipboardManager.prototype);
equal(clipboard._getPathText(latin1), latin1.get_uri(), 'Clipboard text');
equal(clipboard._getPathText(normal), normal.get_path(), 'Normal text');
equal(clipboard._hasPath(latin1.get_uri()), false, 'Latin-1 link');
equal(clipboard._hasPath(normal.get_uri()), true, 'Normal link');
const DragManager = loadClass('app/dragManager.js', 'DragManager', {
    Gdk: {}, Gtk: {}, Graphene: {}, Gsk: {}, Pango: {},
});
const dragManager = Object.create(DragManager.prototype);
dragManager._Enums = Enums;
dragManager._desktopManager = {
    getCurrentSelection: () => [latin1Icon, normalIcon],
};
equal(dragManager.getSelectionData(Enums.DndTargetInfo.TEXT_PLAIN),
    `${latin1.get_uri()}\n${normal.get_path()}\n`, 'Dragged text');

// Launchers.
const launcher = desktop.get_child('launcher.desktop');
const launcherInfo = (mode, gid, trusted = true) => {
    const info = query(launcher);
    info.set_attribute_uint32('unix::mode', mode);
    if (gid === null)
        info.remove_attribute('unix::gid');
    else
        info.set_attribute_uint32('unix::gid', gid);
    info.set_attribute_string('metadata::trusted', trusted ? 'true' : 'false');
    return info;
};
const launcherIcon = info => icon(launcher, info, DesktopFileIcon);
assert(launcherIcon(launcherInfo(0o100755, currentGid)).trustedDesktopFile,
    'A 0755 launcher is not trusted');
assert(launcherIcon(launcherInfo(0o100764, currentGid)).trustedDesktopFile,
    'A launcher writable by the own group is not trusted');
assert(launcherIcon(launcherInfo(0o100764, null)).trustedDesktopFile,
    'A launcher without a gid is not trusted');
assert(launcherIcon(launcherInfo(0o100755, currentGid + 1))
    .trustedDesktopFile, 'A launcher of another read-only group is refused');
const foreign = launcherIcon(launcherInfo(0o100774, currentGid + 1));
assert(!foreign.trustedDesktopFile && foreign.writableByOthers,
    'A launcher writable by another group is trusted');
assert(!launcherIcon(launcherInfo(0o100766, currentGid)).trustedDesktopFile,
    'A world-writable launcher is trusted');
const errors = [];
foreign._showerrorpopup = (title, error) => errors.push([title, error]);
foreign._launchDesktopFile(null, []);
equal(errors[0]?.[0], 'Invalid Permissions on Desktop File', 'Group error');
assert(errors[0][1].includes('"Group Access"'), 'Group error text');

const latin1Launcher = icon(child(desktop, 'l%E9.desktop'), undefined,
    DesktopFileIcon);
assert(latin1Launcher.isDesktopFile && !latin1Launcher.isValidDesktopFile &&
    !latin1Launcher.trustedDesktopFile, 'A Latin-1 launcher is valid');
latin1Launcher._showerrorpopup = (title, error) => errors.push([title, error]);
latin1Launcher._launchDesktopFile(null, []);
assert(errors[1]?.[1].includes('not valid UTF-8'), 'Launcher name error');

// Pending drop positions use the same key as the desktop icon.
const DesktopDropOperations = loadClass('app/desktopDropOperations.js',
    'DesktopDropOperations', {Gtk: {}, Gdk: {}, Gio, GLib, _: text => text});
const operations = Object.create(DesktopDropOperations.prototype);
Object.defineProperty(operations, 'currentWorkingList', {value: [normalIcon]});
operations._desktopManager = {FileUtils};
operations._resetPendingFilePositions();
operations._registerIncomingFilePosition(child(other, 'caf%E9.txt'), [1, 2]);
operations._registerIncomingFilePosition(normal, [3, 4]);
assert(Object.hasOwn(operations.positionsForNewFiles, latin1Icon.fileName),
    'A Latin-1 file from another folder is not placed where it was dropped');
assert(Object.hasOwn(operations.positionsForNewFiles,
    'normal.txtCOPYEXPECTED'), 'A copy of a normal file changed its key');

const notices = [];
operations._dbusManager = {doNotify: (...args) => notices.push(args)};
operations._DesktopIconsUtil = {
    createSymbolicLinks: (_dir, uris) => notices.push(['linked', uris]),
};
await operations.createSymbolicLinks(
    [latin1.get_uri(), normal.get_uri()], other.get_uri());
equal(notices.length, 2, 'Linking notices');
equal(notices[0][0], 'Making SymLink Failed', 'Skipped link notice');
equal(JSON.stringify(notices[1]),
    JSON.stringify(['linked', [normal.get_uri()]]), 'Other links');

// The folder monitor shows changes to such files, but not hidden ones.
const DesktopMonitor = loadClass('app/desktopFolderMonitor.js',
    'DesktopMonitor', {
        IconCreator: null, DesktopFolderUtils: class {}, Gio, GLib,
        _: text => text,
    });
const monitor = Object.create(DesktopMonitor.prototype);
let updates = 0;
Object.assign(monitor, {
    FileUtils, Prefs: {showHidden: false},
    _updateFileList: () => {
        updates++;
        return Promise.resolve();
    },
});
const created = Gio.FileMonitorEvent.CREATED;
await monitor._updateFileListIfChanged(latin1, null, created);
equal(updates, 1, 'A change of a Latin-1 file was ignored');
await monitor._updateFileListIfChanged(hidden, null, created);
equal(updates, 1, 'A change of a hidden Latin-1 file was shown');
await monitor._updateFileListIfChanged(hidden, latin1,
    Gio.FileMonitorEvent.RENAMED);
equal(updates, 2, 'Renaming a hidden file to a shown one was ignored');

// Self-copy suffix stripping handles URI-escaped '%20' before '(Copy)'.
const DesktopIconsUtil = loadClass('app/utils/desktopIconsUtil.js',
    'DesktopIconsUtil', {
        Gtk: {}, Gdk: {}, Gio, GLib, Pango: {}, Enums: {}, FileUtils,
        _: text => text,
    });
const util = Object.create(DesktopIconsUtil.prototype);
equal(util.getBasenameBeforeCopySuffix('caf%E9%20(Copy).txt/'), 'caf%E9',
    'URI-escaped copy suffix before (Copy) should strip %20');
assert('caf%E9.txt/COPYEXPECTED'.startsWith(
    util.getBasenameBeforeCopySuffix('caf%E9%20(Copy).txt/')
), 'Duplicate of a non-UTF-8 file must match pending COPYEXPECTED key');
equal(util.getBasenameBeforeCopySuffix('%20(Copy)%E9.txt/'), null,
    'Empty prefix before %20(Copy) must return null');
equal(util.getBasenameBeforeCopySuffix('normal (Copy).txt'), 'normal',
    'Normal UTF-8 copy suffix stripping stays intact');

// Shortcut-triggered Open in Terminal refuses a non-UTF-8 folder instead of
// falling back to the Desktop directory.
const FileItemActions = loadClass('app/fileItemMenu.js', 'FileItemActions', {
    Gtk: {}, Gdk: {}, Gio, GLib,
    TemplateManager: {}, AppChooser: {}, Enums: {}, FileUtils,
    _: text => text,
});
const menu = Object.create(FileItemActions.prototype);
const terminalNotices = [];
let terminalLaunches = 0;
Object.defineProperty(menu, 'activeFileItem', {
    value: {isDirectory: true, path: null},
});
menu._dbusManager = {doNotify: (...args) => terminalNotices.push(args)};
menu.launchTerminal = () => terminalLaunches++;
menu._openInTerminal();
equal(terminalLaunches, 0, 'openinterminal shortcut must not launch Desktop');
equal(terminalNotices.length, 1, 'openinterminal shortcut must notify user');
assert(terminalNotices[0][1].includes('not valid UTF-8'),
    'openinterminal notice must explain invalid UTF-8 name');

print('non-UTF-8 name checks passed');
