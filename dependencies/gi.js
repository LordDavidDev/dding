import Adw from 'gi://Adw';
import Gdk from 'gi://Gdk?version=4.0';
import GdkPixbuf from 'gi://GdkPixbuf';
import GdkWayland from 'gi://GdkWayland?version=4.0';
import GdkX11 from 'gi://GdkX11?version=4.0';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
let GLibUnix;
GLibUnix = await import('gi://GLibUnix').then(module => module.default).catch(_e => {
    console.log('GLibUnix not found.');
    return null;
});

if (GLibUnix) {
    GLibUnix.signalAdd = GLibUnix.signal_add ?? GLibUnix.signal_add_full;
} else if (GLib.unix_signal_add) {
    // Older GLib without the GLibUnix namespace
    GLibUnix = {signalAdd: GLib.unix_signal_add};
}

import GnomeDesktop from 'gi://GnomeDesktop?version=4.0';
const GnomeAutoar = await import('gi://GnomeAutoar')
    .then(module => module.default)
    .catch(e => {
        console.error(e);
        return null;
    });
import GObject from 'gi://GObject';
import Graphene from 'gi://Graphene';
import Gsk from 'gi://Gsk';
import Gtk from 'gi://Gtk';
import Pango from 'gi://Pango';
const Poppler = await import('gi://Poppler')
    .then(module => module.default)
    .catch(e => {
        console.error(`Install Poppler for proper fallback pdf thumbnailing \n ${e}`);
        return null;
    });
const Cairo = await import('gi://cairo')
    .then(module => module.default)
    .catch(e => {
        console.error(`Install Cairo for proper fallback pdf thumbnailing \n ${e}`);
        return null;
    });
import gettext from 'gettext';

const GioUnix = await import('gi://GioUnix?version=2.0')
    .then(module => module.default)
    .catch(_e => {
        console.log('GioUnix not found, falling back to Gio...');
        return null;
    });

var DesktopAppInfo;
// Prefer GioUnix if available (newer GLib ≥ 2.80)
if (GioUnix?.DesktopAppInfo)
    DesktopAppInfo = GioUnix.DesktopAppInfo;
else if (Gio?.DesktopAppInfo)
    DesktopAppInfo = Gio.DesktopAppInfo;

if (!DesktopAppInfo)
    console.error('DesktopAppInfo is not available on this system!');

// WebKit, JavaScriptCore and Soup are large libraries, so they are only
// imported when widgets or a download need them: call loadWebKit() or
// loadSoup() and await it first. The WebKit and Soup bindings are live and
// stay null until then. The capability below only checks the typelibs.
const GIRepository = await import('gi://GIRepository?version=3.0')
    .then(module => module.default)
    .catch(_e => null);

let WebKit = null;
let Soup = null;
let webKitPromise = null;
let soupPromise = null;

/**
 * Whether a typelib is installed, without loading it or its library.
 *
 * @param {string} namespace GI namespace
 * @param {string} version GI version
 * @returns {boolean}
 */
function hasTypelib(namespace, version) {
    try {
        if (GIRepository) {
            return GIRepository.Repository.dup_default()
                .enumerate_versions(namespace).includes(version);
        }

        // No GIRepository: look where this process found its own typelibs.
        const [, maps] = GLib.file_get_contents('/proc/self/maps');
        const dirs = new Set(
            (GLib.getenv('GI_TYPELIB_PATH') ?? '').split(':').filter(d => d)
        );
        for (const line of new TextDecoder().decode(maps).split('\n')) {
            const path = line.match(/\s(\/\S+)\/[^/\s]+\.typelib$/)?.[1];
            if (path)
                dirs.add(path);
        }
        return [...dirs].some(dir => GLib.file_test(
            GLib.build_filenamev([dir, `${namespace}-${version}.typelib`]),
            GLib.FileTest.EXISTS
        ));
    } catch (e) {
        console.log(`Cannot look up the ${namespace} typelib\n${e}`);
        return false;
    }
}

const DesktopWidgetCapability =
    hasTypelib('WebKit', '6.0') && hasTypelib('Soup', '3.0');

/**
 * Import Soup once; later calls share the first result.
 *
 * @returns {Promise<object|null>} Soup, or null if it is unavailable
 */
function loadSoup() {
    soupPromise ??= import('gi://Soup?version=3.0')
        .then(m => {
            Soup = m.default;
            return Soup;
        })
        .catch(e => {
            console.log(`Soup GI not found; desktop widgets disabled\n${e}`);
            return null;
        });

    return soupPromise;
}

/**
 * Import WebKit (and Soup, which widget responses use) once; later calls
 * share the first result.
 *
 * @returns {Promise<object|null>} WebKit, or null if either is unavailable
 */
function loadWebKit() {
    webKitPromise ??= loadSoup()
        .then(soup => soup ? import('gi://WebKit?version=6.0') : null)
        .then(m => {
            WebKit = m?.default ?? null;
            return WebKit;
        })
        .catch(e => {
            console.log(`WebKit GI not found; desktop widgets disabled\n${e}`);
            return null;
        });

    return webKitPromise;
}

export {
    Adw,
    Cairo,
    DesktopAppInfo,
    DesktopWidgetCapability,
    Gdk,
    GdkPixbuf,
    GdkX11,
    GdkWayland,
    gettext,
    GLib,
    GLibUnix,
    GnomeDesktop,
    GnomeAutoar,
    GObject,
    Gio,
    Graphene,
    Gsk,
    Gtk,
    loadSoup,
    loadWebKit,
    Pango,
    Poppler,
    Soup,
    WebKit
};
