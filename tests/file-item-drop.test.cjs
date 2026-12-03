/* eslint-env node */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {test} = require('node:test');

const Gdk = {DragAction: {COPY: 1, MOVE: 2}};
const Enums = {
    FileType: {USER_DIRECTORY_TRASH: 1, USER_DIRECTORY_HOME: 2},
    DndTargetInfo: {URI_LIST: 1},
};

function loadClass(filename, name, globals) {
    const source = fs.readFileSync(path.join(__dirname, '../app', filename), 'utf8')
        .replace(/^import .*;\n/gm, '').replace(/^export \{.*\};\n/gm, '');
    return vm.runInNewContext(`${source}\n${name}`, {Gdk, ...globals}, {filename});
}

const FileItemIcon = loadClass('fileItemIcon.js', 'FileItemIcon', {DesktopIconItem: class {}});
const SpecialFolderIcon = loadClass('specialFolderIcon.js', 'SpecialFolderIcon', {FileItemIcon});
const DesktopFileIcon = loadClass('desktopFileIcon.js', 'DesktopFileIcon', {FileItemIcon});

const fileList = ['file:///example.txt'];
const event = {};

function dropOn(Icon, properties, action, isInAppDrag) {
    const icon = Object.assign(Object.create(Icon.prototype), {
        dropCapable: true,
        Enums,
        _dropOperations: {fileURIsFromReferences: references => references},
    }, properties);
    return icon.receiveDrop(
        100, 200, 10, 20, fileList, Enums.DndTargetInfo.URI_LIST,
        action, isInAppDrag, event
    );
}

test('dragging a desktop file onto Trash uses the desktop selection and drop event', async () => {
    const calls = [];
    const action = await dropOn(SpecialFolderIcon, {
        _fileTypeEnum: Enums.FileType.USER_DIRECTORY_TRASH,
        _desktopManager: {fileItemActions: {doTrash: (...args) => calls.push(args)}},
    }, Gdk.DragAction.MOVE, true);

    assert.deepEqual(calls, [[true, event]]);
    assert.equal(action, Gdk.DragAction.MOVE);
});

test('dragging an external file onto Trash sends its URI and drop event', async () => {
    const calls = [];
    const action = await dropOn(SpecialFolderIcon, {
        _fileTypeEnum: Enums.FileType.USER_DIRECTORY_TRASH,
        DBusUtils: {RemoteFileOperations: {TrashURIsRemote: (...args) => calls.push(args)}},
    }, Gdk.DragAction.COPY, false);

    assert.deepEqual(calls, [[fileList, event]]);
    assert.equal(action, Gdk.DragAction.COPY);
});

test('dragging a file onto Home forwards the URI, action and event to the base handler', async () => {
    const calls = [];
    const homeUri = 'file:///home/user';
    const action = await dropOn(SpecialFolderIcon, {
        _fileTypeEnum: Enums.FileType.USER_DIRECTORY_HOME,
        _file: {get_uri: () => homeUri},
        _dropOperations: {
            fileURIsFromReferences: references => references,
            copyOrMoveUris(uris, destination, dropEvent, {forceCopy}) {
                calls.push([uris, destination, dropEvent, forceCopy]);
                return Gdk.DragAction.COPY;
            },
        },
    }, Gdk.DragAction.COPY, false);

    assert.deepEqual(calls, [[fileList, homeUri, event, true]]);
    assert.equal(action, Gdk.DragAction.COPY);
});

test('dragging a file onto a desktop launcher passes its URI to the launcher', async () => {
    const calls = [];
    const action = await dropOn(DesktopFileIcon, {
        _isValidDesktopFile: true,
        doOpen: uris => calls.push(uris),
    }, Gdk.DragAction.COPY, true);

    assert.deepEqual(calls, [fileList]);
    assert.equal(action, Gdk.DragAction.COPY);
});
