// Run: gjs -m tests/layout-stacking.gjs.js
import Gio from 'gi://Gio';
import {LayoutManager} from './load-layout-manager.gjs.js';

// Preserve the original implementation as the behavior oracle.
const originalMethods = {
    _sortAllFilesFromGridsByKindStacked(opts = {redisplay: false}) {
        /**
         * Looks through the generated fileItems
         */
        function determineStackTopSizeOrTime() {
            for (let item of otherFiles) {
                if (item.isStackMarker) {
                    for (let unstackitem of stackedFiles) {
                        if (item.attributeContentType ===
                            unstackitem.attributeContentType) {
                            item.size = unstackitem.fileSize;
                            item.time = unstackitem.modifiedTime;
                            break;
                        }
                    }
                }
            }
        }

        /**
         * Sorts fileItems by file size
         *
         * @param {integer} a the first file size
         * @param {integer} b the secondfile size
         */
        function bySize(a, b) {
            return a.fileSize - b.fileSize;
        }

        /**
         * Sorts fileItems by time
         *
         * @param {integer} a the first file timestamp
         * @param {integer} b the second file timestamp
         */
        function byTime(a, b) {
            return a._modifiedTime - b._modifiedTime;
        }

        let specialFiles = [];
        let directoryFiles = [];
        let validDesktopFiles = [];
        let otherFiles = [];
        let stackedFiles = [];
        let newFileList = [];
        let stackTopMarkerFolderList = [];
        let unstackList = this.Prefs.UnstackList;

        if (this._compositeStackList && opts.redisplay) {
            this._displayList.forEach(f => {
                if (f.isStackMarker)
                    f.onDestroy();
            });
            this._displayList = this._compositeStackList;
        }

        this._sortByName(this._displayList);

        for (let fileItem of this._displayList) {
            if (fileItem.isSpecial) {
                specialFiles.push(fileItem);
                continue;
            }

            if (fileItem.isDirectory) {
                directoryFiles.push(fileItem);
                continue;
            }

            if (fileItem._isValidDesktopFile) {
                validDesktopFiles.push(fileItem);
                continue;
            } else {
                let type = fileItem.attributeContentType;
                let stacked = false;

                for (let item of otherFiles) {
                    if (type === item.attributeContentType) {
                        stackedFiles.push(fileItem);
                        stacked = true;
                    }
                }

                if (!stacked) {
                    fileItem.isStackTop = true;
                    otherFiles.push(fileItem);
                }

                continue;
            }
        }

        for (let a of otherFiles) {
            let instack = false;

            for (let c of stackedFiles) {
                if (c.attributeContentType === a.attributeContentType) {
                    instack = true;
                    break;
                }
            }

            if (!instack)
                a.stackUnique = true;

            continue;
        }

        for (let item of otherFiles) {
            if (!item.stackUnique) {
                this._makeStackTopMarkerFolder(
                    item.attributeContentType,
                    stackTopMarkerFolderList
                );
                item.isStackTop = false;
                stackedFiles.push(item);
            }

            if (item.stackUnique)
                stackTopMarkerFolderList.push(item);

            item.updateIcon()
            .catch(e => console.error(e, 'Error loading stackMarker icon'));
        }

        otherFiles = [];
        this._sortByName(specialFiles);
        this._sortByName(directoryFiles);
        this._sortByName(validDesktopFiles);
        this._sortByKindByName(stackedFiles);
        this._sortByKindByName(stackTopMarkerFolderList);
        otherFiles.push(...specialFiles);
        otherFiles.push(...validDesktopFiles);
        otherFiles.push(...directoryFiles);
        otherFiles.push(...stackTopMarkerFolderList);

        switch (this.Prefs.sortOrder) {
        case this.Enums.SortOrder.NAME:
            this._sortByName(otherFiles);
            break;
        case this.Enums.SortOrder.DESCENDINGNAME:
            this._sortByName(otherFiles);
            otherFiles.reverse();
            this._sortByName(stackedFiles);
            stackedFiles.reverse();
            break;
        case this.Enums.SortOrder.MODIFIEDTIME:
            stackedFiles.sort(byTime);
            determineStackTopSizeOrTime();
            otherFiles.sort(byTime);
            break;
        case this.Enums.SortOrder.KIND:
            break;
        case this.Enums.SortOrder.SIZE:
            stackedFiles.sort(bySize);
            determineStackTopSizeOrTime();
            otherFiles.sort(bySize);
            break;
        default:
            break;
        }

        for (let item of otherFiles) {
            newFileList.push(item);
            let itemtype = item.attributeContentType;
            for (let unstackitem of stackedFiles) {
                if (unstackList.includes(unstackitem.attributeContentType) &&
                    (unstackitem.attributeContentType === itemtype))
                    newFileList.push(unstackitem);
            }
        }

        if (this._compositeStackList)
            this._compositeStackList = this._displayList;

        this._displayList = newFileList;
    }

};
const [, sourceBytes] = Gio.File.new_for_path('app/desktopManager.js')
    .load_contents(null);
const source = new TextDecoder().decode(sourceBytes);
const start = source.indexOf('    _sortAllFilesFromGridsByKindStacked(');
const end = source.indexOf('\n    }', start) + '\n    }'.length;
const currentMethods = new Function(
    `return ({${source.slice(start, end)}});`
)();
const layoutManager = Object.create(LayoutManager.prototype);
const sortOrders = {
    NAME: 0, DESCENDINGNAME: 1, MODIFIEDTIME: 2, KIND: 3, SIZE: 4,
};

function makeManager(methods, sortOrder, unstackList, redisplay, fileCount) {
    const events = [];
    const files = Array.from({length: fileCount}, (_, index) => ({
        id: index,
        labelText: `${index % 4}.txt`,
        attributeContentType: `type/${index % 3}`,
        isSpecial: index === 0,
        isDirectory: index === 1,
        _isValidDesktopFile: index === 2,
        fileSize: index % 5,
        _modifiedTime: index % 7,
        modifiedTime: index % 6,
        updateIcon() {
            events.push(['icon', this.id]);
            return Promise.resolve();
        },
    }));
    return {
        ...methods,
        layoutManager,
        events,
        Prefs: {sortOrder, UnstackList: unstackList},
        Enums: {SortOrder: sortOrders},
        _displayList: redisplay ? [{
            isStackMarker: true,
            onDestroy() { events.push(['destroy']); },
        }] : files,
        _compositeStackList: redisplay ? files : null,
        _sortByName(fileList) {
            layoutManager._sortFilesByName(fileList);
        },
        _sortByKindByName(fileList) {
            layoutManager._sortFilesByKindThenName(fileList);
        },
        _makeStackTopMarkerFolder(type, markerList) {
            events.push(['marker', type]);
            markerList.push({
                id: type, attributeContentType: type,
                labelText: type, isStackMarker: true,
                updateIcon() {
                    events.push(['icon', this.id]);
                    return Promise.resolve();
                },
            });
        },
    };
}

function snapshot(manager) {
    return JSON.stringify({
        files: manager._displayList,
        composite: manager._compositeStackList,
        events: manager.events,
    });
}

let comparisons = 0;

for (const sortOrder of [...Object.values(sortOrders), 99]) {
    for (const unstackList of [[], ['type/0'], ['type/0', 'type/1']]) {
        for (const redisplay of [false, true]) {
            for (const fileCount of [0, 1, 5, 18]) {
                const expected = makeManager(originalMethods, sortOrder,
                    unstackList, redisplay, fileCount);
                const actual = makeManager(currentMethods, sortOrder,
                    unstackList, redisplay, fileCount);
                expected._sortAllFilesFromGridsByKindStacked({redisplay});
                actual._sortAllFilesFromGridsByKindStacked({redisplay});

                if (snapshot(expected) !== snapshot(actual))
                    throw new Error(`Stacking differs: ${sortOrder}`);

                // Repeated updates retain the existing stack flag behavior.
                if (!redisplay) {
                    expected._sortAllFilesFromGridsByKindStacked();
                    actual._sortAllFilesFromGridsByKindStacked();

                    if (snapshot(expected) !== snapshot(actual))
                        throw new Error('Repeated stacking differs');
                }

                comparisons++;
            }
        }
    }
}

print(`Passed ${comparisons} stacking and lifecycle comparisons`);
