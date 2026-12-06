import {_} from '../dependencies/gettext.js';

// app.actionName, Hint: Hint to display for action, Accel: Accelerator Key
// Editing this file will automatically set the hints and Accelerator when
// the program is started.
//
// Make sure file is not broken by edits!

export const DefaultShortcuts = {
    doNewFolder: {Hint: _('New Folder'), Accel: '<Control><Shift>N', Edit: true},
    doPaste: {Hint: _('Paste'), Accel: '<Control>V'},
    doUndo: {Hint: _('Undo'), Accel: '<Control>Z'},
    doRedo: {Hint: _('Redo'), Accel: '<Control><Shift>Z'},
    selectAll: {Hint: _('Select All'), Accel: '<Control>A'},
    showDesktopInFiles: {Hint: _('Show Desktop in Files'), Accel: '', Edit: true},
    changeBackGround: {Hint: _('Change Background'), Accel: '', Edit: true},
    changeDisplaySettings: {Hint: _('Change Display Settings'), Accel: '', Edit: true},
    changeDesktopIconSettings: {Hint: _('Change Desktop Icon Settings'), Accel: '', Edit: true},
    cleanUpIcons: {Hint: _('Clean Up Icons'), Accel: '', Edit: true},
    'keep-arranged': {Hint: _('Keep Arranged'), Accel: '', Edit: true},
    'keep-stacked': {Hint: _('Keep Stacked'), Accel: '', Edit: true},
    'sort-special-folders': {Hint: _('Sort Special Folders'), Accel: ''},
    arrangeByName: {Hint: _('Arrange Icons by Name'), Accel: '', Edit: true},
    arrangeByDescendingName: {Hint: _('Arrange Icons By Descending Name'), Accel: '', Edit: true},
    arrangeByModifiedTime: {Hint: _('Arrange Icons By Modified Time'), Accel: '', Edit: true},
    arrangeByKind: {Hint: _('Arrange Icons By Kind'), Accel: '', Edit: true},
    arrangeBySize: {Hint: _('Arrange Icons By Size'), Accel: '', Edit: true},
    findFiles: {Hint: _('Find Files'), Accel: '<Control>F', Edit: true},
    updateDesktop: {Hint: _('Update Desktop'), Accel: 'F5', Edit: true},
    showHideHiddenFiles: {Hint: _('Show Hidden Files'), Accel: '<Control>H'},
    unselectAll: {Hint: _('Unselect All'), Accel: 'Escape'},
    previewAction: {Hint: _('Preview'), Accel: 'space'},
    toggleKeyboardSelection: {
        Hint: _('Toggle Keyboard Selection'),
        Accel: '<Control>space',
    },
    toggleWidgetLayer: {Hint: _('Toggle Widget Layer'), Accel: '<Control><Shift>L', Edit: true},
    togglePinnedWidgetsBelowApps: {
        Hint: _('Toggle Pinned Widgets Below Applications'),
        Accel: '',
        Edit: true,
    },
    addWidget: {Hint: _('Add Widget'), Accel: '<Shift><Control>plus', Edit: true},
    // Allow navigation while holding Shift/Ctrl/Alt (and their shift combos)
    chooseIconLeft: {
        Hint: _('Choose Icon Left'),
        Accel: 'Left,<Shift>Left,<Control>Left,<Alt>Left,' +
            '<Shift><Control>Left,<Shift><Alt>Left',
    },
    chooseIconRight: {
        Hint: _('Choose Icon Right'),
        Accel: 'Right,<Shift>Right,<Control>Right,<Alt>Right,' +
            '<Shift><Control>Right,<Shift><Alt>Right',
    },
    chooseIconUp: {
        Hint: _('Choose Icon Up'),
        Accel: 'Up,<Shift>Up,<Control>Up,<Alt>Up,' +
            '<Shift><Control>Up,<Shift><Alt>Up',
    },
    chooseIconDown: {
        Hint: _('Choose Icon Down'),
        Accel: 'Down,<Shift>Down,<Control>Down,<Alt>Down,' +
            '<Shift><Control>Down,<Shift><Alt>Down',
    },
    menuKeyPressed: {Hint: _('Show Menu'), Accel: 'Menu,<Shift>F10'},
    displayShellBackgroundMenu: {Hint: _('Display Shell Background Menu'), Accel: ''},
    createDesktopShortcut: {Hint: _('Create Desktop Shortcut'), Accel: '', Edit: true},
    textEntryAccelsTurnOn: {Hint: _('Text Entry Accels Turn On'), Accel: ''},
    textEntryAccelsTurnOff: {Hint: _('Text Entry Accels Turn Off'), Accel: ''},
    newDocument: {Hint: _('New Document'), Accel: ''},
    showShortcutViewer: {Hint: _('Show Shortcut Viewer'), Accel: '', Edit: true},
    forceGC: {Hint: _('Force Garbage Collection'), Accel: '', Edit: false},
    toggleVisibility: {Hint: _('Show Or Hide Desktop Icons'), Accel: '', Global: true},
    // FileItem Menu Actions
    openMultipleFileAction: {Hint: _('Open All'), Accel: '<Control>Return', Edit: true},
    openOneFileAction: {Hint: _('Open Item'), Accel: 'Return', Edit: true},
    openInNewWindow: {
        Hint: _('Open Folder in New Window'), Accel: '<Shift>Return', Edit: true,
    },
    stackunstack: {Hint: _('Stack/Unstack'), Accel: ''},
    doopenwith: {Hint: _('Open With'), Accel: '', Edit: true},
    graphicslaunch: {Hint: _('Launch using Integrated Graphics Card'), Accel: ''},
    runasaprogram: {Hint: _('Run as a Program'), Accel: ''},
    docut: {Hint: _('Cut Item'), Accel: '<Control>X'},
    docopy: {Hint: _('Copy Item'), Accel: '<Control>C'},
    dorename: {Hint: _('Rename Item'), Accel: 'F2', Edit: true},
    movetotrash: {Hint: _('Move to Trash'), Accel: 'Delete'},
    deletepermanantly: {Hint: _('Delete Permanently'), Accel: '<Shift>Delete'},
    emptytrash: {Hint: _('Empty Trash'), Accel: '', Edit: true},
    allowdisallowlaunching: {Hint: _('Allow/Disallow Launching'), Accel: '', Edit: true},
    eject: {Hint: _('Eject'), Accel: '', Edit: true},
    unmount: {Hint: _('Unmount'), Accel: '', Edit: true},
    extractautoar: {Hint: _('Extract Here'), Accel: ''},
    extracthere: {Hint: _('Extract Here'), Accel: ''},
    extractto: {Hint: _('Extract To'), Accel: ''},
    sendto: {Hint: _('Email to'), Accel: '', Edit: true},
    compressfiles: {Hint: _('Compress Files'), Accel: '', Edit: true},
    newfolderfromselection: {Hint: _('New Folder from Selection'), Accel: '', Edit: true},
    properties: {Hint: _('Show Properties'), Accel: '<Control>I', Edit: true},
    showinfiles: {Hint: _('Show in Files'), Accel: '', Edit: true},
    openinterminal: {Hint: _('Open Terminal with Shell at this path'), Accel: '', Edit: true},
    openDesktopInTerminal: {Hint: _('Open Terminal at Desktop path'), Accel: '', Edit: true},
    makeLinks: {Hint: _('Create Link to Item'), Accel: '<Shift><Control>M', Edit: true},
    bulkCopy: {Hint: _('Copy to'), Accel: '', Edit: true},
    bulkMove: {Hint: _('Move to'), Accel: '', Edit: true},
    onScriptClicked: {Hint: _('Run Script'), Accel: ''},
    closeWidget: {Hint: _('Close Selected Widget'), Accel: '<Shift><Control>X', Edit: true},
    toggleWidgetGrid: {Hint: _('Toggle Widget Grid'), Accel: '<Control><Shift>G', Edit: true},
    // Internal actions without user-facing shortcuts. Keep them registered so
    // shortcut sync can ignore them safely when actions are added at runtime.
    updateGridWindows: {Hint: 'Update Grid Windows', Accel: ''},
    lowerWidgetLayer: {Hint: 'Lower Widget Layer', Accel: ''},
    raiseWidgetLayer: {Hint: 'Raise Widget Layer', Accel: ''},
    updatePinnedWindowPosition: {Hint: 'Update Pinned Window Position', Accel: ''},
    desktopAction: {Hint: 'Desktop Action', Accel: ''},
    sendfiles: {Hint: 'Send Files', Accel: ''},
    changeDesktop: {Hint: 'Change Desktop', Accel: ''},
    restoreDefaultDesktop: {Hint: 'Restore Default Desktop', Accel: ''},
    arrangeaction: {Hint: 'Arrange Action', Accel: ''},
    reloadCSS: {Hint: 'Reload CSS', Accel: ''},
};

// Following Global shortcuts will be added for editing and are editable
// However we need to add the key - the actioinName in lowercase to schemas
// for this to work, whithout the key added, it will not work.
// For example, for the one below, togglevisibility key added as {as} gvariant
// The program will automatically look for the lowercase key in schemas by
// converting the actionName.toLowerCase().

export const GlobalShortcuts = {
    toggleVisibility: DefaultShortcuts.toggleVisibility,
};
