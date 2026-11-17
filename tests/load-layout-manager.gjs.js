// Load the production class without importing the desktop GI bundle.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import {WebCola} from '../dependencies/webcola.js';

const sourceFile = Gio.File.new_for_uri(import.meta.url)
    .get_parent().get_parent().get_child('app/layoutManager.js');

const [, sourceBytes] = sourceFile.load_contents(null);
const source = new TextDecoder().decode(sourceBytes)
    .replace(/^import .*;\n/gm, '')
    .replace('export class LayoutManager', 'class LayoutManager');

// These tests flush explicitly rather than running automatic save timers.
const testGLib = {
    PRIORITY_DEFAULT: GLib.PRIORITY_DEFAULT,
    SOURCE_REMOVE: GLib.SOURCE_REMOVE,
    timeout_add: () => 0,
};

export const LayoutManager = new Function('Gio', 'GLib', 'WebCola', 'console',
    `return (${source});`)(Gio, testGLib, WebCola, {
    log() {},
    error: (...args) => console.error(...args),
});
