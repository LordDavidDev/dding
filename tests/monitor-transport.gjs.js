/* Run from the repository root: gjs tests/monitor-transport.gjs.js */
const {Gio, GLib} = imports.gi;
const read = path => new TextDecoder().decode(Gio.File.new_for_path(path).load_contents(null)[1]);
const assert = (value, message) => {
    if (!value)
        throw new Error(message);
};

// Load production methods without starting Shell, GTK, or desktop windows.
const source = read('app/windowManager.js');
const Manager = eval(`(${source.slice(source.indexOf('const WindowManager = class'))
    .replace('const WindowManager = ', '').trim().replace(/;$/, '')})`);
const shellSource = read('dingManager.js');
const methodStart = shellSource.indexOf('    _getDesktopGeometry() {');
const methodEnd = shellSource.indexOf('\n    /**', methodStart);
const physical = connector => ({
    get_connector: () => connector,
    get_vendor: () => 'vendor',
    get_product: () => 'product',
    get_serial: () => connector === 'DP-1' ? 'serial' : null,
});
const logical = {
    get_number: () => 0,
    get_monitors: () => [physical('DP-1'), physical('HDMI-1')],
};
const producer = new Function('GLib', 'global', 'Main', 'St',
    `return ({${shellSource.slice(methodStart, methodEnd)}});`)(
    GLib,
    {
        backend: {get_monitor_manager: () => ({get_logical_monitors: () => [logical]})},
        workspace_manager: {get_workspace_by_index: () => ({})},
        stage: {},
    },
    {layoutManager: {monitors: [{}], primaryIndex: 0}},
    {ThemeContext: {get_for_stage: () => ({scaleFactor: 1})}}
);
producer.visibleArea = {getMonitorGeometry: () => ({
    x: 0, y: 0, width: 1920, height: 1080, scale: 1,
    marginTop: 0, marginBottom: 0, marginLeft: 0, marginRight: 0,
})};

const manager = Object.create(Manager.prototype);
manager._desktopManager = {runSerializedDesktopMutation: callback => Promise.resolve().then(callback)};
const applied = [];
manager._applyGridWindowsUpdate = async data => applied.push(data);
const snapshot = producer._getDesktopGeometry();
assert(snapshot.get_type_string() === 'av', 'outer envelope changed');
const decoded = manager._decodeDesktopUpdate(snapshot);
assert(decoded.monitorMembers[0].length === 2, 'mirrored members lost');
assert(decoded.monitorMembers[0][1].serial === '', 'missing specification not handled');
const desktopList = decoded.geometry.recursiveUnpack();
assert(!('monitorMembers' in desktopList[0]), 'identity leaked into geometry');

const withoutMembers = new GLib.Variant('av', [
    decoded.geometry, new GLib.Variant('a{iaa{sv}}', {}),
]);

// Verify the command-line sender emits the same two-child protocol.
const appSource = read('app/adw-ding.js');
const extractMethod = name => {
    const start = appSource.indexOf(`        ${name}(`);
    const end = appSource.indexOf('\n        }', start) + '\n        }'.length;
    return appSource.slice(start, end);
};
const commandProducer = new Function('GLib', `return ({
    ${extractMethod('_initializeDesktopOptions')},
    ${extractMethod('_onCommandLine')}
});`)(GLib);
let commandSnapshot;
commandProducer.newdesktops = [{...desktopList[0]}];
commandProducer.primaryIndex = 0;
commandProducer._parseOptions = () => {};
commandProducer.desktopManager = {windowManager: {
    updateGridWindows: data => {
        commandSnapshot = data;
        return Promise.resolve();
    },
}};
commandProducer._onCommandLine({}, {
    get_arguments: () => [], get_is_remote: () => true, set_exit_status: () => {},
});
const commandDecoded = manager._decodeDesktopUpdate(commandSnapshot);
assert(commandDecoded.geometry.recursiveUnpack()[0].width === 1920, 'command-line geometry lost');
assert(Object.keys(commandDecoded.monitorMembers).length === 0, 'command-line invented membership');

// Exercise actual GLib equality, decoding, coalescing, and recovery.
const loop = new GLib.MainLoop(null, false);
let failure = null;
(async () => {
    await manager.updateGridWindows(withoutMembers);
    manager._decodeDesktopUpdate = update => {
        const result = Manager.prototype._decodeDesktopUpdate.call(manager, update);
        result.geometry.recursiveUnpack = () => { throw new Error('unchanged geometry unpacked'); };
        return result;
    };
    await manager.updateGridWindows(snapshot);
    delete manager._decodeDesktopUpdate;
    assert(applied.length === 1, 'identity-only update recomputed geometry');
    assert(manager.monitorMembers[0].length === 2, 'identity-only update was discarded');
    const changed = new GLib.Variant('av', [
        new GLib.Variant('av', [new GLib.Variant('a{sd}', {
            ...desktopList[0], width: 1280,
        })]),
        snapshot.get_child_value(1).get_variant(),
    ]);
    let release;
    let started;
    const running = new Promise(resolve => { started = resolve; });
    manager._applyGridWindowsUpdate = async data => {
        applied.push(data);
        if (data[0].width === 1280) {
            started();
            await new Promise(resolve => { release = resolve; });
        }
    };
    const b = manager.updateGridWindows(changed);
    await running;
    const a = manager.updateGridWindows(snapshot);
    release();
    await Promise.all([a, b]);
    assert(applied.length === 3 && applied[2][0].width === 1920, 'A-B-A update lost');
    manager._applyGridWindowsUpdate = async () => { throw new Error('partial apply'); };
    try {
        await manager.updateGridWindows(changed);
        throw new Error('failure not propagated');
    } catch (error) {
        assert(error.message === 'partial apply', 'unexpected failure');
    }
    let recovered = false;
    manager._applyGridWindowsUpdate = async () => { recovered = manager._geometryNeedsRecovery; };
    await manager.updateGridWindows(snapshot);
    assert(recovered && !manager._geometryNeedsRecovery, 'failed geometry not recovered');
})().catch(error => { failure = error; }).finally(() => loop.quit());
loop.run();
if (failure)
    throw failure;
print('Monitor transport, identity-only deduplication, A-B-A, and recovery passed');
