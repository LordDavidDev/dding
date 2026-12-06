/* eslint-env node */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {test} = require('node:test');

function loadClass(file, name, globals = {}) {
    const source = fs.readFileSync(path.join(__dirname, '../app', file), 'utf8')
        .replace(/^import .*;\n/gm, '').replace(/^export \{.*\};\n/gm, '');
    return vm.runInNewContext(`${source}\n${name}`, globals);
}

test('a drop read finishing after shutdown cannot create files or update feedback', async () => {
    const source = fs.readFileSync(path.join(__dirname, '../app/desktopGrid.js'), 'utf8');
    const controlSource = source.slice(source.indexOf('const ControlGrid ='),
        source.indexOf('const OffsetPicture ='));
    const Grid = vm.runInNewContext(`${controlSource}\nControlGrid`, {
        DrawGrid: class {},
        Gdk: {DragAction: {NONE: 0}},
    });
    const grid = Object.create(Grid.prototype);
    grid._stopSpringLoadedTimer = () => {};
    let finishRead;
    const cancellable = {
        cancelled: false,
        is_cancelled() {
            return this.cancelled;
        },
    };
    const session = {};
    grid._dropSession = session;
    session.readDropContents = () => new Promise(resolve => {
        finishRead = resolve;
    });
    session.completeDrop = (_drop, action) => assert.equal(action, 0);
    session.reportDropError = (_context, error) => assert.fail(error);
    session.destroy = () => {
        cancellable.cancelled = true;
    };
    grid._clearDropFeedback = () => assert.fail('feedback after teardown');
    grid._dropOperations = {
        createDroppedContent: () => assert.fail('creation after teardown'),
    };
    const pending = grid._completeAcceptedDrop({cancellable, drop: {}});
    grid.stopDragHandling();
    finishRead({type: 'text', text: 'pending paste'});
    await pending;
});

function dropFixture() {
    let callback;
    const actions = [];
    const cancellables = [];
    const Gdk = {DragAction: {NONE: 0, MOVE: 2, COPY: 1, LINK: 4}};
    const Operations = loadClass('desktopDropOperations.js', 'DesktopDropOperations', {
        Gdk,
        Gtk: {
            ResponseType: {CANCEL: -6},
            AlertDialog: class {
                set_message() {}
                set_modal() {}
                set_cancel_button() {}
                set_default_button() {}
                choose(_window, _cancellable, handler) {
                    callback = handler;
                }
            },
        },
        Gio: {
            Cancellable: {
                new() {
                    const cancellable = {
                        cancelled: false,
                        cancel() {
                            this.cancelled = true;
                        },
                        is_cancelled() {
                            return this.cancelled;
                        },
                    };
                    cancellables.push(cancellable);
                    return cancellable;
                },
            },
        },
        _: text => text,
        console,
    });
    const operations = new Operations({
        mainApp: {activate_action: action => actions.push(action)},
        getDialogParentWindow: () => null,
    });
    return {
        operations, actions, cancellables,
        choose: button => callback({choose_finish: () => button}, {}),
    };
}

test('drop teardown cancels the chooser and ignores a late Link response', async () => {
    const {operations, actions, choose} = dropFixture();
    operations.createSymbolicLinks = () => assert.fail('late link creation');
    const pending = operations.askWhatToDoWithFiles([], 'file:///desktop', 0, 0);
    operations.destroy();
    await choose(2);
    assert.equal(await pending, 0);
    assert.deepEqual(actions, [
        'textEntryAccelsTurnOff', 'textEntryAccelsTurnOn',
    ]);
});

test('shutdown during placement preparation prevents the subsequent file copy', async () => {
    const {operations, actions, choose} = dropFixture();
    let finishPlacement;
    operations.prepareIncomingFilePlacement = () => new Promise(resolve => {
        finishPlacement = resolve;
    });
    operations.copyOrMoveUris = () => assert.fail('copy after shutdown');
    const pending = operations.askWhatToDoWithFiles([], 'file:///desktop', 0, 0);
    const response = choose(1);
    operations.destroy();
    finishPlacement();
    await response;
    assert.equal(await pending, 0);
    assert.deepEqual(actions, [
        'textEntryAccelsTurnOff', 'textEntryAccelsTurnOn',
    ]);
});

test('a cancelled chooser always requests accelerator restoration', async () => {
    const {operations, actions, cancellables, choose} = dropFixture();
    const pending = operations.askWhatToDoWithFiles([], 'file:///desktop', 0, 0);
    cancellables[0].cancel();
    await choose(3);
    assert.equal(await pending, 0);
    assert.deepEqual(actions, [
        'textEntryAccelsTurnOff', 'textEntryAccelsTurnOn',
    ]);
});

test('AppChooserDialog settles when parent or dialog unrealizes without emitting destroy', async () => {
    const parentHandlers = new Map();
    const dialogHandlers = new Map();
    let nextId = 1;
    let destroyed = false;
    const makeEmitter = map => ({
        connect(signal, cb) {
            const id = nextId++;
            map.set(id, {signal, cb});
            return id;
        },
        disconnect(id) {
            assert.ok(map.delete(id), `disconnect handler ${id}`);
        },
        emit(signal) {
            for (const entry of [...map.values()]) {
                if (entry.signal === signal)
                    entry.cb();
            }
        },
    });
    const parentEmitter = makeEmitter(parentHandlers);
    const dialogEmitter = makeEmitter(dialogHandlers);
    const fakeWidget = () => ({
        connect() {},
        set_hexpand() {},
        set_halign() {},
        set_vexpand() {},
        set_visible() {},
        set_markup() {},
        set_title_widget() {},
        set_subtitle() {},
        set_sensitive() {},
        set_active() {},
        set_state() {},
        get_sensitive: () => false,
        get_active: () => false,
        append() {},
    });
    const objects = {
        DingAppChooser: {
            ...dialogEmitter,
            set_transient_for() {},
            set_title() {},
            set_name() {},
            set_visible() {},
            present() {},
            destroy() {
                destroyed = true;
            },
        },
        app_chooser_widget_box: fakeWidget(),
        label_description: fakeWidget(),
        header_bar: fakeWidget(),
        set_default_box: fakeWidget(),
        set_default_row: fakeWidget(),
        set_as_default_switch: fakeWidget(),
        ok_button: fakeWidget(),
        cancel_button: fakeWidget(),
    };
    const AppChooserDialog = loadClass('appChooser.js', 'AppChooserDialog', {
        Gtk: {
            Align: {FILL: 0},
            Builder: {
                new_from_resource: () => ({
                    set_translation_domain() {},
                    get_object: name => objects[name],
                }),
            },
            AppChooserWidget: {
                new: () => ({
                    ...fakeWidget(),
                    set_show_default() {},
                    set_show_fallback() {},
                    set_show_other() {},
                    get_app_info: () => null,
                }),
            },
        },
        Gio: {
            content_type_get_description: () => 'Plain text',
            AppInfo: {get_default_for_type: () => null},
        },
        GLib: {markup_escape_text: text => text},
        Adw: {WindowTitle: {new: () => ({})}},
        _: text => text,
    });

    const item = {displayName: 'file.txt', attributeContentType: 'text/plain'};
    const util = {windowHidePagerTaskbarModal() {}};
    const chooser = new AppChooserDialog([item], item, {}, util, parentEmitter);
    const pending = chooser.getApplicationSelected();

    // Simulate GTK4 parent.destroy(): parent unrealizes while 'destroy' never
    // fires on the dialog because JS still holds strong references.
    parentEmitter.emit('unrealize');
    assert.equal(await pending, null);

    chooser.finalize();
    assert.equal(destroyed, true);
    assert.equal(parentHandlers.size, 0, 'parent unrealize handler must be disconnected');

    // Settling before getApplicationSelected() must also resolve immediately.
    const chooser2 = new AppChooserDialog([item], item, {}, util, parentEmitter);
    dialogEmitter.emit('unrealize');
    assert.equal(await chooser2.getApplicationSelected(), null);
    chooser2.finalize();
    assert.equal(parentHandlers.size, 0);
});

test('WebWidgetContext.newViewForInstance does not initialize WebKit after destroy', async () => {
    let resolveLoad;
    let initCalls = 0;
    const WebWidgetContext = loadClass('widgetWebContext.js', 'WebWidgetContext', {
        Gtk: {}, Gdk: {}, Gio: {}, GLib: {}, Adw: {},
        WebKit: null,
        WidgetApi: {CSP_STRICT: "default-src 'self'"},
        loadWebKit: () => new Promise(resolve => {
            resolveLoad = resolve;
        }),
        _: text => text,
        console,
    });
    const ctx = new WebWidgetContext(
        {
            Prefs: {},
            Enums: {DEFAULT_CSP_PROFILE: 'strict', CspProfile: {STRICT: 'strict'}},
            mainApp: {},
            DesktopIconsUtil: {},
        },
        {}
    );
    ctx._initWebKitRuntime = () => {
        initCalls++;
    };

    const pending = ctx.newViewForInstance('clock', 'inst-1', 'widget');
    ctx.destroy();
    resolveLoad({});
    assert.equal(await pending, null);
    assert.equal(initCalls, 0, 'destroyed context must not init WebKit runtime');
});
