// Run: gjs -m tests/layout-file-grouping.gjs.js
import Gio from 'gi://Gio';
import {SortOrder} from '../app/enums.js';
import {LayoutManager} from './load-layout-manager.gjs.js';

// Original methods preserve the pre-migration behavior for comparison.
const originalMethods = {
    _reassignFilesToDesktop() {
        if (!this.Prefs.sortSpecialFolders) {
            this._reassignFilesToDesktopPreserveSpecialFiles();
            return;
        }

        for (let fileItem of this._displayList) {
            fileItem.temporarySavedPosition = null;
            fileItem.dropCoordinates = null;
        }

        this._addFilesToDesktop(
            this._displayList,
            this.Enums.StoredCoordinates.ASSIGN
        );
    },
    _reassignFilesToDesktopPreserveSpecialFiles() {
        let specialFiles = [];
        let otherFiles = [];
        let newFileList = [];

        for (let fileItem of this._displayList) {
            if (fileItem._isSpecial) {
                specialFiles.push(fileItem);
                continue;
            }

            if (!fileItem._isSpecial) {
                otherFiles.push(fileItem);
                fileItem.temporarySavedPosition = null;
                fileItem.dropCoordinates = null;
                continue;
            }
        }

        newFileList.push(...specialFiles);
        newFileList.push(...otherFiles);

        if (this._displayList.length === newFileList.length)
            this._displayList = newFileList;

        this._addFilesToDesktop(
            this._displayList,
            this.Enums.StoredCoordinates.PRESERVE
        );
    },
    _doSorts() {
        let specialFiles = [];
        let directoryFiles = [];
        let validDesktopFiles = [];
        let otherFiles = [];
        let newFileList = [];
        for (let fileItem of this._displayList) {
            if (fileItem._isSpecial) {
                specialFiles.push(fileItem);
                continue;
            }
            if (fileItem._isDirectory) {
                directoryFiles.push(fileItem);
                continue;
            }
            if (fileItem._isValidDesktopFile) {
                validDesktopFiles.push(fileItem);
                continue;
            } else {
                otherFiles.push(fileItem);
                continue;
            }
        }
        this._sortByName(specialFiles);
        this._sortByName(directoryFiles);
        this._sortByName(validDesktopFiles);
        this._sortByKindByName(otherFiles);
        newFileList.push(...specialFiles);
        newFileList.push(...validDesktopFiles);
        newFileList.push(...directoryFiles);
        newFileList.push(...otherFiles);
        if (this._displayList.length === newFileList.length)
            this._displayList = newFileList;

        this._reassignFilesToDesktop();
    }
};

const [, sourceBytes] = Gio.File.new_for_path('app/desktopManager.js')
    .load_contents(null);
const source = new TextDecoder().decode(sourceBytes);
const layoutManager = Object.create(LayoutManager.prototype);
const delegates = {};

for (const methodName of [
    '_reassignFilesToDesktop', '_doSorts',
]) {
    const start = source.indexOf(`    ${methodName}(`);
    const end = source.indexOf('\n    }', start) + 6;
    delegates[methodName] = new Function(
        `return ({${source.slice(start, end)}});`
    )()[methodName];
}

function makeDesktopManager(files, sortSpecialFolders, methods) {
    const desktopManager = {
        ...methods,
        layoutManager: Object.assign(Object.create(LayoutManager.prototype), {
            placeFilesOnDesktop(fileList) {
                desktopManager.placement = {fileList};
            },
        }),
        _rememberArrangedLayout() {},
        _getIconPlacementContext() {
            return {preferences: {sortSpecialFolders}};
        },
        Prefs: {sortSpecialFolders, sortOrder: SortOrder.KIND},
        Enums: {SortOrder, StoredCoordinates: {ASSIGN: 1, PRESERVE: 2}},
        _displayList: files.map(file => ({...file})),
        _sortByName(fileList) {
            layoutManager._sortFilesByName(fileList);
        },
        _sortByKindByName(fileList) {
            layoutManager._sortFilesByKindThenName(fileList);
        },
        _addFilesToDesktop(fileList, storeMode) {
            if (fileList !== this._displayList)
                throw new Error('Placement must see the live file list');

            this.placement = {fileList};
        },
    };
    return desktopManager;
}

let comparisons = 0;

for (const sortSpecialFolders of [false, true]) {
    for (const reverseInput of [false, true]) {
        for (const fileCount of [0, 1, 8, 24]) {
            for (const methodName of Object.keys(delegates)) {
                const files = Array.from({length: fileCount}, (_, index) => ({
                    id: index,
                    labelText: `${index % 3}.txt`,
                    attributeContentType: index % 2 ? 'image' : 'text',
                    _isSpecial: Boolean(index & 1),
                    _isDirectory: Boolean(index & 2),
                    _isValidDesktopFile: Boolean(index & 4),
                    temporarySavedPosition: [index, index + 1],
                    dropCoordinates: [index + 2, index + 3],
                }));

                if (reverseInput)
                    files.reverse();

                const expected = makeDesktopManager(
                    files, sortSpecialFolders, originalMethods
                );
                const actual = makeDesktopManager(
                    files, sortSpecialFolders, delegates
                );
                const originalLiveList = actual._displayList;
                expected[methodName]();
                actual[methodName]();

                if (JSON.stringify(expected.placement) !==
                    JSON.stringify(actual.placement))
                    throw new Error(`Grouping differs: ${methodName}`);

                if (methodName === '_reassignFilesToDesktop' &&
                    sortSpecialFolders &&
                    actual._displayList !== originalLiveList)
                    throw new Error('Full reassignment changed list identity');

                comparisons++;
            }
        }
    }
}

print(`Passed ${comparisons} grouping and reassignment comparisons`);

// No-sort mode must not clear established or pending coordinates.
const noSortManager = makeDesktopManager([{
    temporarySavedPosition: [10, 20], dropCoordinates: [30, 40],
}], false, delegates);
noSortManager.Prefs.sortOrder = SortOrder.ORDER;
noSortManager._reassignFilesToDesktop = () => {
    throw new Error('No-sort mode requested reassignment');
};
noSortManager._doSorts();
if (JSON.stringify(noSortManager.placement.fileList[0]) !==
    JSON.stringify({temporarySavedPosition: [10, 20],
        dropCoordinates: [30, 40]}))
    throw new Error('No-sort mode changed coordinate intent');

// Cleanup orders before reassignment and preserves special-icon coordinates.
const cleanupManager = makeDesktopManager([
    {id: 'later', x: 200, y: 0, temporarySavedPosition: [200, 0]},
    {id: 'special', x: 100, y: 0, _isSpecial: true,
        temporarySavedPosition: [100, 0]},
    {id: 'earlier', x: 0, y: 0, temporarySavedPosition: [0, 0]},
], false, delegates);
const cleanedFiles = cleanupManager.layoutManager.cleanUpFilesOnDesktop(
    cleanupManager._displayList,
    {preferences: {startCorner: [false, false], sortSpecialFolders: false}}
);
if (cleanedFiles.map(file => file.id).join() !== 'special,earlier,later' ||
    cleanedFiles !== cleanupManager.placement.fileList ||
    JSON.stringify(cleanedFiles[0].temporarySavedPosition) !== '[100,0]' ||
    cleanedFiles.slice(1).some(file => file.temporarySavedPosition !== null))
    throw new Error('Cleanup ordering or special-icon preservation changed');
