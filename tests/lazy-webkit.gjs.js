/* SPDX-License-Identifier: GPL-3.0-or-later */
// WebKit, JavaScriptCore and Soup must stay unloaded until a caller asks
// for them, and the loaders must import them only once.
import GLib from 'gi://GLib';

const assert = (condition, message) => {
    if (!condition)
        throw new Error(message);
};

function webLibraries() {
    const [, maps] = GLib.file_get_contents('/proc/self/maps');
    const paths = new TextDecoder().decode(maps).split('\n')
        .map(line => line.split(/\s+/)[5])
        .filter(path => path && /webkit|javascriptcore|soup/i.test(path));
    return [...new Set(paths)];
}

const gi = await import('../dependencies/gi.js');
// Every app module, as the desktop process imports them at startup.
await import('../dependencies/localFiles.js');

assert(webLibraries().length === 0,
    `web libraries loaded at import: ${webLibraries().join(', ')}`);
assert(gi.WebKit === null && gi.Soup === null,
    'WebKit/Soup bindings must be null before loading');
assert(typeof gi.DesktopWidgetCapability === 'boolean',
    'capability must be a boolean');

const soupPromise = gi.loadSoup();
assert(gi.loadSoup() === soupPromise, 'loadSoup() must share one promise');
const soup = await soupPromise;

if (!gi.DesktopWidgetCapability) {
    print('lazy-webkit checks passed (WebKit 6.0 not installed)');
} else {
    assert(soup && gi.Soup === soup, 'Soup binding must update after load');
    assert(!webLibraries().some(path => /webkit|javascriptcore/i.test(path)),
        'loading Soup must not load WebKit');

    const webKitPromise = gi.loadWebKit();
    assert(gi.loadWebKit() === webKitPromise,
        'loadWebKit() must share one promise');
    const webKit = await webKitPromise;
    assert(webKit && gi.WebKit === webKit,
        'WebKit binding must update after load');
    assert(await gi.loadWebKit() === webKit,
        'loading again must return the same module');
    assert(gi.Soup === soup, 'loading WebKit must keep the same Soup');
    assert(webLibraries().some(path => /webkit/i.test(path)),
        'WebKit must be loaded after loadWebKit()');
    print('lazy-webkit checks passed');
}
