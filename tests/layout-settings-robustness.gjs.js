/* eslint-disable require-await -- Test doubles preserve asynchronous contracts. */
// Run from the repository root: gjs -m tests/layout-settings-robustness.gjs.js
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import * as Enums from '../app/enums.js';

function assert(condition, message) {
    if (!condition)
        throw new Error(message);
}

function loadPreferencesClass() {
    const [, bytes] = Gio.File.new_for_path('app/preferences.js')
        .load_contents(null);
    const source = new TextDecoder().decode(bytes)
        .replace(/^import .*;\n/gm, '')
        .replace(/^export .*;\n/gm, '');

    return new Function(
        'Adw', 'GLib', 'Gtk', 'Gio', 'Gdk', 'DesktopAppInfo',
        'DesktopWidgetCapability', '_',
        `${source}\nreturn Preferences;`
    )(
        {
            StyleManager: {
                get_default: () => ({
                    get_dark: () => false,
                    connect: () => 0,
                }),
            },
        },
        GLib,
        {
            IconTheme: {get_for_display: () => ({connect: () => 0})},
            Settings: {
                get_for_display: () => ({
                    gtk_enable_animations: false,
                    connect: () => 0,
                }),
            },
        },
        Gio,
        {Display: {get_default: () => ({})}},
        {new: () => null},
        true,
        s => s
    );
}

function loadSyncArrangeOrder() {
    const [, bytes] = Gio.File.new_for_path('app/desktopMenu.js')
        .load_contents(null);
    const source = new TextDecoder().decode(bytes);
    const start = source.indexOf('    _syncArrangeOrder(');
    const end = source.indexOf('\n    }', start) + '\n    }'.length;
    return new Function(`return ({${source.slice(start, end)}})._syncArrangeOrder;`)();
}

function compileTempSchema(schemaXmlPath) {
    const dir = GLib.dir_make_tmp('ding-schema-test-XXXXXX');
    const sourceFile = Gio.File.new_for_path(schemaXmlPath);
    const destFile = Gio.File.new_for_path(`${dir}/org.gnome.shell.extensions.dding.gschema.xml`);
    sourceFile.copy(destFile, Gio.FileCopyFlags.OVERWRITE, null, null);

    const proc = new Gio.Subprocess({
        argv: ['glib-compile-schemas', dir],
        flags: Gio.SubprocessFlags.STDERR_PIPE,
    });
    proc.init(null);
    const [, , stderr] = proc.communicate_utf8(null, null);
    assert(proc.get_successful(), `glib-compile-schemas failed: ${stderr}`);
    return dir;
}

function removeTempDir(path) {
    const directory = Gio.File.new_for_path(path);
    const children = directory.enumerate_children(
        'standard::name', Gio.FileQueryInfoFlags.NONE, null
    );
    let childInfo;
    while ((childInfo = children.next_file(null)))
        directory.get_child(childInfo.get_name()).delete(null);
    children.close(null);
    directory.delete(null);
}

const Preferences = loadPreferencesClass();
const syncArrangeOrder = loadSyncArrangeOrder();
const schemaDir = compileTempSchema('schemas/org.gnome.shell.extensions.dding.gschema.xml');

try {
    const schemaSource = Gio.SettingsSchemaSource.new_from_directory(
        schemaDir,
        Gio.SettingsSchemaSource.get_default(),
        false
    );
    const ddingSchema = schemaSource.lookup(Enums.SCHEMA, true);
    assert(ddingSchema !== null, 'Failed to load compiled DDING schema');

    const backend = Gio.memory_settings_backend_new();
    const desktopSettings = new Gio.Settings({
        settings_schema: ddingSchema,
        backend,
    });

    // Optional schemas from the host system share the same memory backend when present.
    const gtkSchema = schemaSource.lookup(Enums.SCHEMA_GTK, true);
    const gtkSettings = gtkSchema
        ? new Gio.Settings({settings_schema: gtkSchema, backend})
        : {
            get_boolean: () => false,
            connect: () => 0,
        };

    const nautilusSchema = schemaSource.lookup(Enums.SCHEMA_NAUTILUS, true);
    const nautilusSettings = nautilusSchema
        ? new Gio.Settings({settings_schema: nautilusSchema, backend})
        : null;

    const terminalSchema = schemaSource.lookup(Enums.TERMINAL_SCHEMA, true);
    const schemaTerminalSettings = terminalSchema
        ? new Gio.Settings({settings_schema: terminalSchema, backend})
        : null;

    const events = [];
    const prefs = Object.create(Preferences.prototype);
    prefs._Enums = Enums;
    prefs.desktopSettings = desktopSettings;
    prefs.gtkSettings = gtkSettings;
    prefs.nautilusSettings = nautilusSettings;
    prefs.schemaTerminalSettings = schemaTerminalSettings;
    prefs.schemaGnomeThemeSettings = null;
    prefs.accentColorsAvailable = true;
    prefs._adwStyleManager = {
        get_dark: () => false,
        connect: () => 0,
    };
    prefs._updateTerminalSettings = async () => {
        events.push('terminal');
    };
    prefs._cacheInitialSettings();

    const actions = new Map();
    const mainApp = {
        add_action(action) {
            actions.set(action.get_name(), action);
        },
        lookup_action(name) {
            return actions.get(name) ?? null;
        },
        activate_action(name, parameter) {
            const action = actions.get(name);
            assert(action, `Unknown action: ${name}`);
            if (!action.get_enabled())
                return;
            action.activate(parameter);
        },
    };

    const desktopManager = {
        mainApp,
        widgetManager: {
            refreshPinnedWindowStacking() {
                events.push('refreshPinnedWindowStacking');
            },
        },
        async redrawDesktop() {
            events.push('redrawDesktop');
        },
        async reLoadDesktop() {
            events.push('reLoadDesktop');
        },
        async onIconSizeChanged(direction) {
            events.push(`iconSize:${direction}`);
        },
        async onUnstackedTypesChanged() {
            events.push('unstackedTypes');
        },
        async onkeepStackedChanged() {
            events.push('keepStacked');
        },
        async onKeepArrangedChanged() {
            events.push('keepArranged');
        },
        async onFreePositionChanged() {
            events.push('freePosition');
        },
        async onWidgetDisplayChanged() {
            events.push('widgetDisplay');
        },
        async onGtkSettingsChanged() {
            events.push('gtkShowHidden');
        },
        async onSortOrderChanged() {
            events.push(`sortOrder:${prefs.sortOrder}`);
        },
    };

    const desktopActionsContext = {
        _Prefs: prefs,
        _Enums: Enums,
        _desktopManager: desktopManager,
    };
    const arrangeAction = Gio.SimpleAction.new_stateful(
        'arrangeaction',
        GLib.VariantType.new('s'),
        GLib.Variant.new_string(desktopSettings.get_string(Enums.SortOrder.ORDER))
    );
    arrangeAction.connect('change-state', (action, value) => {
        syncArrangeOrder.call(desktopActionsContext, action, value);
    });
    mainApp.add_action(arrangeAction);

    prefs._desktopManager = desktopManager;
    prefs._monitorDesktopSettings();

    // 1. Simulate `dconf update` broadcasting path_changed("/") across all schemas.
    //    All 21 DDING keys emit "changed" with unchanged values.
    let rawChangedCount = 0;
    desktopSettings.connect('changed', () => rawChangedCount++);
    backend.path_changed('/', null);

    assert(rawChangedCount === ddingSchema.list_keys().length,
        `Expected all ${ddingSchema.list_keys().length} keys to emit changed, got ${rawChangedCount}`);
    assert(events.length === 0,
        `dconf update root path_changed triggered desktop mutations: ${events.join(', ')}`);

    // 2. Writing the same value to arrangeorder / free-position-icons / show-home
    //    (e.g. `gsettings set` or `dconf load` with identical values) must be a no-op.
    desktopSettings.set_string(Enums.SortOrder.ORDER, 'NAME');
    desktopSettings.set_boolean('free-position-icons', false);
    desktopSettings.set_boolean('keep-arranged', false);
    desktopSettings.set_boolean('keep-stacked', false);
    desktopSettings.set_boolean('show-home', true);
    desktopSettings.set_boolean('show-trash', true);
    desktopSettings.set_boolean('show-volumes', true);
    desktopSettings.set_boolean('show-network-volumes', false);
    desktopSettings.set_boolean('dark-text-in-labels', false);
    desktopSettings.set_boolean('show-link-emblem', true);
    desktopSettings.set_boolean('show-desktop-widgets', false);
    desktopSettings.set_boolean('keep-pinned-widgets-below-apps', false);
    desktopSettings.set_strv('unstackedtypes', []);
    assert(events.length === 0,
        `No-op setting writes triggered desktop mutations: ${events.join(', ')}`);

    // 3. External arrangeorder change while in manual layout mode (!keepArranged && !keepStacked)
    //    syncs cached sortOrder and menu radio state without sorting the desktop.
    desktopSettings.set_string(Enums.SortOrder.ORDER, 'SIZE');
    assert(prefs.sortOrder === Enums.SortOrder.SIZE,
        'External arrangeorder change did not update cached sortOrder');
    assert(arrangeAction.get_state().deep_unpack() === 'SIZE',
        'External arrangeorder change did not sync arrangeaction radio state');
    assert(events.length === 0,
        `External arrangeorder change in manual mode sorted the desktop: ${events.join(', ')}`);

    // 4. Explicit user menu/shortcut activation still sorts — even for the already-selected order.
    mainApp.activate_action('arrangeaction', GLib.Variant.new_string('SIZE'));
    assert(events.join(',') === `sortOrder:${Enums.SortOrder.SIZE}`,
        `Explicit same-order arrange failed: ${events.join(',')}`);
    events.length = 0;

    mainApp.activate_action('arrangeaction', GLib.Variant.new_string('KIND'));
    assert(prefs.sortOrder === Enums.SortOrder.KIND,
        'Explicit new-order arrange did not update cached sortOrder');
    assert(desktopSettings.get_string(Enums.SortOrder.ORDER) === 'KIND',
        'Explicit new-order arrange did not persist arrangeorder');
    assert(events.join(',') === `sortOrder:${Enums.SortOrder.KIND}`,
        `Explicit new-order arrange ran wrong count: ${events.join(',')}`);
    events.length = 0;

    // 5. While keep-arranged is enabled, real external arrangeorder changes do re-sort once,
    //    and a subsequent `dconf update` still triggers nothing.
    desktopSettings.set_boolean('keep-arranged', true);
    assert(events.join(',') === 'keepArranged',
        `Enabling keep-arranged did not trigger handler: ${events.join(',')}`);
    events.length = 0;

    backend.path_changed('/', null);
    assert(events.length === 0,
        `dconf update with keep-arranged=true triggered mutations: ${events.join(', ')}`);

    desktopSettings.set_string(Enums.SortOrder.ORDER, 'MODIFIEDTIME');
    assert(events.join(',') === `sortOrder:${Enums.SortOrder.MODIFIEDTIME}`,
        `External arrangeorder change with keep-arranged=true failed: ${events.join(',')}`);
    events.length = 0;

    // Explicit menu click while keep-arranged=true must still sort exactly once.
    mainApp.activate_action('arrangeaction', GLib.Variant.new_string('DESCENDINGNAME'));
    assert(events.join(',') === `sortOrder:${Enums.SortOrder.DESCENDINGNAME}`,
        `Explicit arrange with keep-arranged=true sorted wrong count: ${events.join(',')}`);
    events.length = 0;

    desktopSettings.set_boolean('keep-arranged', false);
    events.length = 0;

    // 6. Real free-position-icons transitions still work; spurious repeats do not.
    desktopSettings.set_boolean('free-position-icons', true);
    desktopSettings.set_boolean('free-position-icons', false);
    assert(events.join(',') === 'freePosition,freePosition',
        `Real free-position transitions failed: ${events.join(',')}`);
    events.length = 0;
    backend.path_changed('/', null);
    assert(events.length === 0,
        `Spurious free-position notification after toggle triggered: ${events.join(',')}`);

    // 7. UnstackList setter triggers onUnstackedTypesChanged once; repeated broadcast does not.
    prefs.UnstackList = ['image'];
    assert(events.join(',') === 'unstackedTypes',
        `UnstackList setter did not notify desktopManager: ${events.join(',')}`);
    assert(prefs.UnstackList.join(',') === 'image',
        'UnstackList getter did not reflect updated value');
    events.length = 0;
    backend.path_changed('/', null);
    assert(events.length === 0,
        `dconf update after UnstackList change triggered mutations: ${events.join(',')}`);

    // 8. Real changes to visibility/appearance keys still propagate once each.
    desktopSettings.set_boolean('show-home', false);
    desktopSettings.set_boolean('show-trash', false);
    desktopSettings.set_boolean('show-volumes', false);
    desktopSettings.set_boolean('show-network-volumes', true);
    desktopSettings.set_boolean('dark-text-in-labels', true);
    desktopSettings.set_boolean('show-link-emblem', false);
    desktopSettings.set_boolean('show-desktop-widgets', true);
    desktopSettings.set_boolean('keep-pinned-widgets-below-apps', true);
    assert(events.join(',') === [
        'reLoadDesktop',
        'reLoadDesktop',
        'reLoadDesktop',
        'reLoadDesktop',
        'redrawDesktop',
        'redrawDesktop',
        'widgetDisplay',
        'refreshPinnedWindowStacking',
    ].join(','), `Real setting changes produced unexpected events: ${events.join(',')}`);
    events.length = 0;

    // Final root path_changed after all mutations must still produce zero events.
    backend.path_changed('/', null);
    assert(events.length === 0,
        `Final dconf update simulation triggered mutations: ${events.join(', ')}`);

    print('GSettings path_changed/dconf-update robustness checks passed');
} finally {
    removeTempDir(schemaDir);
}
