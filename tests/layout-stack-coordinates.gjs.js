// Run: gjs -m tests/layout-stack-coordinates.gjs.js
import Gio from 'gi://Gio';
import {LayoutManager} from './load-layout-manager.gjs.js';

const originalMethods = {
    _saveStackInitialCoordinates() {
        this.stackInitialCoordinates = [];
        for (let fileItem of this._displayList) {
            this.stackInitialCoordinates.push({
                fileName: fileItem.fileName,
                savedCoordinates: fileItem.savedCoordinates,
                _normalCoordinates: fileItem._normalCoordinates,
                _monitorIndex: fileItem._monitorIndex,
            });
        }
    },
    _restoreStackInitialCoordinates() {
        if (this.stackInitialCoordinates &&
            this.stackInitialCoordinates.length) {
            this._compositeStackList.forEach(fileItem => {
                this.stackInitialCoordinates.forEach(savedItem => {
                    if (savedItem.fileName === fileItem.fileName) {
                        fileItem.savedCoordinates = savedItem.savedCoordinates;
                        fileItem._normalCoordinates =
                            savedItem._normalCoordinates;
                        fileItem._monitorIndex = savedItem._monitorIndex;
                    }
                });
            });
        }

        this.stackInitialCoordinates = null;
    }
};
const [, sourceBytes] = Gio.File.new_for_path('app/desktopManager.js')
    .load_contents(null);
const source = new TextDecoder().decode(sourceBytes);
const delegates = {};
const layoutManager = Object.create(LayoutManager.prototype);

for (const methodName of Object.keys(originalMethods)) {
    const start = source.indexOf(`    ${methodName}(`);
    const end = source.indexOf('\n    }', start) + 6;
    delegates[methodName] = new Function(
        `return ({${source.slice(start, end)}});`
    )()[methodName];
}

let comparisons = 0;

for (const fileCount of [0, 1, 6]) {
    for (const duplicateNames of [false, true]) {
        const files = Array.from({length: fileCount}, (_, index) => ({
            fileName: duplicateNames ? 'same.txt' : `${index}.txt`,
            savedCoordinates: index % 2 ? null : [index, index + 1],
            _normalCoordinates: [index / 10, index / 20],
            _monitorIndex: index % 2,
        }));
        const expected = {_displayList: files};
        const actual = {_displayList: files, layoutManager};
        originalMethods._saveStackInitialCoordinates.call(expected);
        delegates._saveStackInitialCoordinates.call(actual);

        if (JSON.stringify(expected.stackInitialCoordinates) !==
            JSON.stringify(actual.stackInitialCoordinates))
            throw new Error('Captured coordinates differ');

        for (let index = 0; index < fileCount; index++) {
            const captured = actual.stackInitialCoordinates[index];

            if (captured === files[index] ||
                captured.savedCoordinates !== files[index].savedCoordinates ||
                captured._normalCoordinates !==
                    files[index]._normalCoordinates)
                throw new Error('Capture changed coordinate references');
        }

        for (const savedState of [null, [], actual.stackInitialCoordinates]) {
            // Reversed order and unmatched files exercise filename matching.
            const targetFiles = [...files].reverse().map(file => ({
                ...file,
                savedCoordinates: [90, 91],
                _normalCoordinates: [0.9, 0.91],
                _monitorIndex: 99,
            }));
            targetFiles.push({fileName: 'unmatched.txt'});
            expected._compositeStackList =
                targetFiles.map(file => ({...file}));
            actual._compositeStackList =
                targetFiles.map(file => ({...file}));
            expected.stackInitialCoordinates = savedState;
            actual.stackInitialCoordinates = savedState;
            originalMethods._restoreStackInitialCoordinates.call(expected);
            delegates._restoreStackInitialCoordinates.call(actual);

            if (JSON.stringify(expected._compositeStackList) !==
                JSON.stringify(actual._compositeStackList) ||
                actual.stackInitialCoordinates !== null)
                throw new Error('Restored coordinates differ');

            for (let index = 0; index < targetFiles.length; index++) {
                const expectedFile = expected._compositeStackList[index];
                const actualFile = actual._compositeStackList[index];

                if (expectedFile.savedCoordinates !==
                    actualFile.savedCoordinates ||
                    expectedFile._normalCoordinates !==
                        actualFile._normalCoordinates)
                    throw new Error('Restore changed coordinate references');
            }

            comparisons++;
        }
    }
}

// No saved coordinates must not require a composite list.
layoutManager.restoreStackCoordinates(null, null);
layoutManager.restoreStackCoordinates(null, []);
print(`Passed ${comparisons} stack coordinate comparisons`);
