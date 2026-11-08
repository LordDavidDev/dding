// Run from repository root: gjs -m tests/layout-sorting.gjs.js
import Gio from 'gi://Gio';
import {LayoutManager} from './load-layout-manager.gjs.js';

// Original DesktopManager methods retained as the behavior oracle.
const originalMethods = {
    _sortByName(fileList) {
        /**
         * @param {string} a fileItem filename for A
         * @param {string} b fileItem filename for B
         */
        function byName(a, b) {
            // sort by label name instead of the the fileName or displayName so
            // that the "Home" folder is sorted in the correct order
            // alphabetical sort taking into account accent characters &
            // locale, natural language sort for numbers, ie 10.etc before 2.etc
            // other options for locale are best fit, or by specifying directly
            // in function below for translators
            return a.labelText
                .localeCompare(
                    b.labelText,
                    {
                        sensitivity: 'accent',
                        numeric: 'true',
                        localeMatcher: 'lookup',
                    }
                );
        }
        fileList.sort(byName);
    },
    _sortByKindByName(fileList) {
        /**
         * Sort by Kind, then by name
         *
         * @param {string} a fileItem
         * @param {string} b fileItem
         */
        function byKindByName(a, b) {
            return (
                a.attributeContentType
                    .localeCompare(b.attributeContentType) ||
                a.labelText
                    .localeCompare(
                        b.labelText,
                        {
                            sensitivity: 'accent',
                            numeric: 'true',
                            localeMatcher: 'lookup',
                        }
                    )
            );
        }
        fileList.sort(byKindByName);
    },
    _sortByOriginalPosition() {
        let cornerInversion = this.Prefs.StartCorner;
        if (!cornerInversion[0] && !cornerInversion[1]) {
            this._displayList.sort((a, b) => {
                if (a.X < b.X)
                    return -1;
                if (a.X > b.X)
                    return 1;
                if (a.Y < b.Y)
                    return -1;
                if (a.Y > b.Y)
                    return 1;
                return 0;
            });
        }
        if (cornerInversion[0] && cornerInversion[1]) {
            this._displayList.sort((a, b) => {
                if (a.X < b.X)
                    return 1;
                if (a.X > b.X)
                    return -1;
                if (a.Y < b.Y)
                    return 1;
                if (a.Y > b.Y)
                    return -1;
                return 0;
            });
        }
        if (cornerInversion[0] && !cornerInversion[1]) {
            this._displayList.sort((a, b) => {
                if (a.X < b.X)
                    return 1;
                if (a.X > b.X)
                    return -1;
                if (a.Y < b.Y)
                    return -1;
                if (a.Y > b.Y)
                    return 1;
                return 0;
            });
        }
        if (!cornerInversion[0] && cornerInversion[1]) {
            this._displayList.sort((a, b) => {
                if (a.X < b.X)
                    return -1;
                if (a.X > b.X)
                    return 1;
                if (a.Y < b.Y)
                    return 1;
                if (a.Y > b.Y)
                    return -1;
                return 0;
            });
        }
    },
    _sortByCurrentPosition() {
        let cornerInversion = this.Prefs.StartCorner;
        if (!cornerInversion[0] && !cornerInversion[1]) {
            this._displayList.sort((a, b) => {
                if (a.x < b.x)
                    return -1;
                if (a.x > b.x)
                    return 1;
                if (a.y < b.y)
                    return -1;
                if (a.y > b.y)
                    return 1;
                return 0;
            });
        }
        if (cornerInversion[0] && cornerInversion[1]) {
            this._displayList.sort((a, b) => {
                if (a.x < b.x)
                    return 1;
                if (a.x > b.x)
                    return -1;
                if (a.y < b.y)
                    return 1;
                if (a.y > b.y)
                    return -1;
                return 0;
            });
        }
        if (cornerInversion[0] && !cornerInversion[1]) {
            this._displayList.sort((a, b) => {
                if (a.x < b.x)
                    return 1;
                if (a.x > b.x)
                    return -1;
                if (a.y < b.y)
                    return -1;
                if (a.y > b.y)
                    return 1;
                return 0;
            });
        }
        if (!cornerInversion[0] && cornerInversion[1]) {
            this._displayList.sort((a, b) => {
                if (a.x < b.x)
                    return -1;
                if (a.x > b.x)
                    return 1;
                if (a.y < b.y)
                    return 1;
                if (a.y > b.y)
                    return -1;
                return 0;
            });
        }
    },
    _sortAllFilesFromGridsByModifiedTime() {
        /**
         * @param {integer} a fileItem file modified time
         * @param {integer} b fileItem file modified time
         */
        function byTime(a, b) {
            return a._modifiedTime - b._modifiedTime;
        }
        this._displayList.sort(byTime);
        this._reassignFilesToDesktop();
    },
    _sortAllFilesFromGridsBySize() {
        /**
         * @param {integer} a fileItem fileSize
         * @param {integer} b fileItem fileSize
         */
        function bySize(a, b) {
            return a.fileSize - b.fileSize;
        }
        this._displayList.sort(bySize);
        this._reassignFilesToDesktop();
    }
};

const [, contents] = Gio.File.new_for_path('app/desktopManager.js')
    .load_contents(null);
const source = new TextDecoder().decode(contents);
const manager = Object.create(LayoutManager.prototype);
const methodNames = Object.keys(originalMethods);
let comparisons = 0;

for (const reverseInput of [false, true]) {
    for (const horizontalCorner of [false, true]) {
        for (const verticalCorner of [false, true]) {
            for (const methodName of methodNames) {
                const files = [
                    ['10.txt', 1, 2], ['2.txt', 1, 1],
                    ['é.txt', 0, 2], ['a.txt', 0, 1],
                    ['a.txt', 0, 1], ['z.txt', NaN, undefined],
                ].map(([labelText, column, row], index) => ({
                    id: index,
                    labelText,
                    attributeContentType: index % 2 ? 'text' : 'image',
                    X: column, Y: row, x: row, y: column,
                    _modifiedTime: index % 3,
                    fileSize: index % 2,
                }));

                if (reverseInput)
                    files.reverse();

                const startCorner = [horizontalCorner, verticalCorner];
                const expected = {
                    _displayList: [...files],
                    Prefs: {StartCorner: startCorner},
                    _reassignFilesToDesktop() { this.reassigned = true; },
                };
                const actual = {
                    ...expected,
                    _displayList: [...files],
                    layoutManager: manager,
                };
                const methodStart = source.indexOf(`    ${methodName}(`);
                const methodEnd = source.indexOf('\n    }', methodStart);
                const methodText = source.slice(methodStart, methodEnd + 6);
                const delegate = new Function(
                    `return ({${methodText}});`
                )()[methodName];
                const hasListArgument = methodName === '_sortByName' ||
                    methodName === '_sortByKindByName';

                originalMethods[methodName].call(expected,
                    hasListArgument ? expected._displayList : undefined);
                delegate.call(actual,
                    hasListArgument ? actual._displayList : undefined);

                const expectedOrder = expected._displayList.map(f => f.id);
                const actualOrder = actual._displayList.map(f => f.id);

                if (JSON.stringify(expectedOrder) !==
                    JSON.stringify(actualOrder) ||
                    expected.reassigned !== actual.reassigned)
                    throw new Error(`Sorting differs: ${methodName}`);

                comparisons++;
            }
        }
    }
}

print(`Passed ${comparisons} sorting and delegate comparisons`);
