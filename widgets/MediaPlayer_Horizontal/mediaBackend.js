import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import GObject from 'gi://GObject';
import Soup from 'gi://Soup?version=3.0';
import {BackendApp, runBackend} from './backEndApp.js';

const MPRIS_PREFIX = 'org.mpris.MediaPlayer2.';
const SEEK_JUMP_THRESHOLD_US = 5 * 1000 * 1000;
const MIN_VOLUME = 0;
const MAX_VOLUME = 1;
const MAX_ART_BYTES = 4 * 1024 * 1024;
const ART_CHUNK_SIZE = 64 * 1024;
const MAX_ART_REDIRECTS = 3;

const ALLOWED_RASTER_EXTENSIONS = new Map([
    ['jpg', 'image/jpeg'],
    ['jpeg', 'image/jpeg'],
    ['png', 'image/png'],
    ['gif', 'image/gif'],
    ['webp', 'image/webp'],
    ['bmp', 'image/bmp'],
    ['ico', 'image/x-icon'],
    ['avif', 'image/avif'],
]);

const ALLOWED_RASTER_MIMES = new Set([
    'image/jpeg',
    'image/jpg',
    'image/png',
    'image/gif',
    'image/webp',
    'image/bmp',
    'image/x-icon',
    'image/vnd.microsoft.icon',
    'image/avif',
]);

function isBlockedIpv4Bytes(b0, b1, b2, _b3) {
    // 0.0.0.0/8 (unspecified), 10.0.0.0/8 (private), 127.0.0.0/8 (loopback)
    if (b0 === 0 || b0 === 10 || b0 === 127)
        return true;
    // 100.64.0.0/10 (CGNAT)
    if (b0 === 100 && b1 >= 64 && b1 <= 127)
        return true;
    // 169.254.0.0/16 (link-local / cloud metadata)
    if (b0 === 169 && b1 === 254)
        return true;
    // 172.16.0.0/12 (private)
    if (b0 === 172 && b1 >= 16 && b1 <= 31)
        return true;
    // 192.0.0.0/24, 192.0.2.0/24 (TEST-NET-1), 192.168.0.0/16 (private)
    if (b0 === 192 && (b1 === 168 || (b1 === 0 && (b2 === 0 || b2 === 2))))
        return true;
    // 198.18.0.0/15 (benchmarking), 198.51.100.0/24 (TEST-NET-2)
    if (b0 === 198 && (b1 === 18 || b1 === 19 || (b1 === 51 && b2 === 100)))
        return true;
    // 203.0.113.0/24 (TEST-NET-3)
    if (b0 === 203 && b1 === 0 && b2 === 113)
        return true;
    // 224.0.0.0/4 (multicast) and 240.0.0.0/4 (reserved / broadcast)
    if (b0 >= 224)
        return true;

    return false;
}

function parseIpv4Bytes(text) {
    const parts = text.split('.');
    if (parts.length !== 4)
        return null;
    const out = new Uint8Array(4);
    for (let i = 0; i < 4; i++) {
        if (!/^\d{1,3}$/.test(parts[i]))
            return null;
        const n = Number(parts[i]);
        if (n < 0 || n > 255)
            return null;
        out[i] = n;
    }
    return out;
}

function parseIpv6Bytes(text) {
    // Strip optional zone id (%eth0)
    const clean = text.split('%')[0];
    const halves = clean.split('::');
    if (halves.length > 2)
        return null;

    const parseGroups = segment => {
        if (!segment)
            return [];
        const parts = segment.split(':');
        const groups = [];
        for (let i = 0; i < parts.length; i++) {
            const p = parts[i];
            if (p.includes('.')) {
                if (i !== parts.length - 1)
                    return null;
                const v4 = parseIpv4Bytes(p);
                if (!v4)
                    return null;
                groups.push((v4[0] << 8) | v4[1], (v4[2] << 8) | v4[3]);
            } else {
                if (!/^[0-9a-f]{1,4}$/i.test(p))
                    return null;
                groups.push(parseInt(p, 16));
            }
        }
        return groups;
    };

    const left = parseGroups(halves[0]);
    const right = halves.length === 2 ? parseGroups(halves[1]) : [];
    if (!left || !right)
        return null;

    let groups;
    if (halves.length === 1) {
        if (left.length !== 8)
            return null;
        groups = left;
    } else {
        const missing = 8 - (left.length + right.length);
        if (missing < 0)
            return null;
        groups = [...left, ...new Array(missing).fill(0), ...right];
    }

    const out = new Uint8Array(16);
    for (let i = 0; i < 8; i++) {
        out[i * 2] = (groups[i] >> 8) & 0xff;
        out[i * 2 + 1] = groups[i] & 0xff;
    }
    return out;
}

function inetAddressToBytes(addr) {
    const str = addr?.to_string?.();
    if (typeof str !== 'string' || !str)
        return null;

    const family = addr.get_family?.();
    if (family === Gio.SocketFamily.IPV4)
        return parseIpv4Bytes(str);
    if (family === Gio.SocketFamily.IPV6)
        return parseIpv6Bytes(str);

    return str.includes(':') ? parseIpv6Bytes(str) : parseIpv4Bytes(str);
}

function isBlockedInetAddress(addr) {
    if (!addr)
        return true;

    if (addr.get_is_any?.() ||
        addr.get_is_loopback?.() ||
        addr.get_is_link_local?.() ||
        addr.get_is_site_local?.() ||
        addr.get_is_multicast?.())
        return true;

    const bytes = inetAddressToBytes(addr);
    if (!bytes || (bytes.length !== 4 && bytes.length !== 16))
        return true;

    if (bytes.length === 4)
        return isBlockedIpv4Bytes(bytes[0], bytes[1], bytes[2], bytes[3]);

    // IPv6: all-zero (::) or loopback (::1)
    let allZeroPrefix = true;
    for (let i = 0; i < 15; i++) {
        if (bytes[i] !== 0) {
            allZeroPrefix = false;
            break;
        }
    }
    if (allZeroPrefix && (bytes[15] === 0 || bytes[15] === 1))
        return true;

    // fc00::/7 (Unique Local Address)
    if ((bytes[0] & 0xfe) === 0xfc)
        return true;
    // fe80::/10 (Link-local) and fec0::/10 (deprecated Site-local)
    if (bytes[0] === 0xfe && (bytes[1] & 0xc0) >= 0x80)
        return true;
    // ff00::/8 (Multicast)
    if (bytes[0] === 0xff)
        return true;

    // IPv4-mapped (::ffff:0:0/96) or IPv4-compatible (::/96)
    let first10Zero = true;
    for (let i = 0; i < 10; i++) {
        if (bytes[i] !== 0) {
            first10Zero = false;
            break;
        }
    }
    if (first10Zero &&
        ((bytes[10] === 0xff && bytes[11] === 0xff) ||
         (bytes[10] === 0 && bytes[11] === 0)))
        return isBlockedIpv4Bytes(bytes[12], bytes[13], bytes[14], bytes[15]);

    // NAT64 well-known prefix (64:ff9b::/96)
    if (bytes[0] === 0x00 && bytes[1] === 0x64 &&
        bytes[2] === 0xff && bytes[3] === 0x9b &&
        bytes[4] === 0 && bytes[5] === 0 && bytes[6] === 0 && bytes[7] === 0 &&
        bytes[8] === 0 && bytes[9] === 0 && bytes[10] === 0 && bytes[11] === 0)
        return isBlockedIpv4Bytes(bytes[12], bytes[13], bytes[14], bytes[15]);

    return false;
}

function isBlockedHostname(host) {
    if (!host || typeof host !== 'string')
        return true;

    const normalized = host.trim().toLowerCase().replace(/\.+$/, '');
    if (!normalized)
        return true;

    return normalized === 'localhost' ||
        normalized === 'ip6-localhost' ||
        normalized === 'ip6-loopback' ||
        normalized.endsWith('.localhost') ||
        normalized.endsWith('.local') ||
        normalized.endsWith('.internal');
}

function lookupHostAddressesAsync(host) {
    return new Promise((resolve, reject) => {
        const resolver = Gio.Resolver.get_default();
        resolver.lookup_by_name_async(host, null, (src, res) => {
            try {
                resolve(src.lookup_by_name_finish(res) ?? []);
            } catch (e) {
                reject(e);
            }
        });
    });
}

async function isSafeRemoteArtUrl(urlStr) {
    if (typeof urlStr !== 'string' || !urlStr)
        return false;

    let parsedUri;
    try {
        parsedUri = GLib.Uri.parse(urlStr, GLib.UriFlags.NONE);
    } catch {
        return false;
    }

    const scheme = parsedUri?.get_scheme?.()?.toLowerCase?.() ?? '';
    if (scheme !== 'http' && scheme !== 'https')
        return false;

    const rawHost = parsedUri?.get_host?.() ?? '';
    const bareHost = rawHost.trim().replace(/^\[|\]$/g, '');
    if (isBlockedHostname(bareHost))
        return false;

    // Check literal IPv4 / IPv6 addresses first.
    const literalAddr = Gio.InetAddress.new_from_string(bareHost);
    if (literalAddr)
        return !isBlockedInetAddress(literalAddr);

    // Reject non-standard numeric IP notations (e.g. decimal/octal/hex IPv4).
    if (/^(?:0x[\da-f]+|\d+)(?:\.(?:0x[\da-f]+|\d+)){0,3}$/i.test(bareHost))
        return false;

    try {
        const addresses = await lookupHostAddressesAsync(bareHost);
        if (!addresses || !addresses.length)
            return false;

        return addresses.every(addr => !isBlockedInetAddress(addr));
    } catch {
        return false;
    }
}

async function readBoundedStreamAsync(stream, maxBytes) {
    const chunks = [];
    let totalBytes = 0;

    try {
        while (true) {
            // eslint-disable-next-line no-await-in-loop
            const chunk = await new Promise((resolve, reject) => {
                stream.read_bytes_async(
                    ART_CHUNK_SIZE,
                    GLib.PRIORITY_DEFAULT,
                    null,
                    (src, res) => {
                        try {
                            resolve(src.read_bytes_finish(res));
                        } catch (e) {
                            reject(e);
                        }
                    }
                );
            });

            const size = chunk?.get_size?.() ?? 0;
            if (size <= 0)
                break;

            totalBytes += size;
            if (totalBytes > maxBytes)
                return null;

            chunks.push(chunk.toArray());
        }
    } finally {
        try {
            stream.close(null);
        } catch {}
    }

    if (totalBytes <= 0)
        return null;

    const combined = new Uint8Array(totalBytes);
    let offset = 0;
    for (const chunk of chunks) {
        combined.set(chunk, offset);
        offset += chunk.length;
    }
    return combined;
}

function queryFileInfoAsync(file, attributes, flags) {
    return new Promise((resolve, reject) => {
        file.query_info_async(
            attributes,
            flags,
            GLib.PRIORITY_DEFAULT,
            null,
            (src, res) => {
                try {
                    resolve(src.query_info_finish(res));
                } catch (e) {
                    reject(e);
                }
            }
        );
    });
}

function openFileReadAsync(file) {
    return new Promise((resolve, reject) => {
        file.read_async(GLib.PRIORITY_DEFAULT, null, (src, res) => {
            try {
                resolve(src.read_finish(res));
            } catch (e) {
                reject(e);
            }
        });
    });
}

function isRedirectStatus(status) {
    return status === 301 || status === 302 || status === 303 ||
        status === 307 || status === 308;
}

export const MediaBackend = GObject.registerClass(
class MediaBackend extends BackendApp {
    constructor(params) {
        super(params);
        this._refreshSource = 0;
        this._signalSubscriptions = [];
        this._activePlayerName = null;
        this._activePlayerOwner = null;
        this._lastSnapshot = null;
        this._soupSession = null;
        this.registerMethod('getSnapshot', async () => {
            await this._refresh();
            return this._toPublicSnapshot(this._lastSnapshot);
        });
        this.registerMethod('getArt', ({artId}) => {
            if (!artId)
                return null;
            if (!this._lastSnapshot || this._lastSnapshot.artId !== artId)
                return null;
            return this._getArtUrl(this._lastSnapshot._rawArtUrl);
        });
        this.registerMethod('playPause', () => this._invokePlayerMethod('PlayPause'));
        this.registerMethod('next', () => this._invokePlayerMethod('Next'));
        this.registerMethod('previous', () => this._invokePlayerMethod('Previous'));
        this.registerMethod('setVolume', ({volume}) => this._setPlayerVolume(volume));
    }

    onHello(_ctx) {
        this._ensureSignalSubscriptions();
        this._scheduleRefresh();
    }

    onShutdown() {
        this._clearRefreshSource();
        this._clearSignalSubscriptions();
        if (this._soupSession) {
            try {
                this._soupSession.abort();
            } catch {}
            this._soupSession = null;
        }
    }

    _getSoupSession() {
        this._soupSession ??= new Soup.Session({timeout: 5});
        return this._soupSession;
    }

    _toPublicSnapshot(snapshot) {
        if (!snapshot)
            return null;
        const {_rawArtUrl: unusedRawArtUrl_, ...publicSnapshot} = snapshot;
        return publicSnapshot;
    }

    _clearRefreshSource() {
        if (this._refreshSource)
            GLib.Source.remove(this._refreshSource);
        this._refreshSource = 0;
    }

    _scheduleRefresh() {
        if (this._refreshSource)
            return;

        this._refreshSource = GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
            this._refreshSource = 0;
            this._refresh();
            return GLib.SOURCE_REMOVE;
        });
    }

    _ensureSignalSubscriptions() {
        if (this._signalSubscriptions.length)
            return;

        const bus = Gio.DBus.session;
        this._signalSubscriptions.push(
            bus.signal_subscribe(
                null,
                'org.freedesktop.DBus',
                'NameOwnerChanged',
                '/org/freedesktop/DBus',
                null,
                Gio.DBusSignalFlags.NONE,
                (_conn, _sender, _path, _iface, _signal, params) => {
                    const [name, oldOwner, newOwner] = params.deep_unpack();
                    if (typeof name === 'string' && name.startsWith(MPRIS_PREFIX)) {
                        if ((this._activePlayerName === name ||
                            this._activePlayerOwner === oldOwner) &&
                            typeof newOwner === 'string' && newOwner) {
                            this._activePlayerName = name;
                            this._activePlayerOwner = newOwner;
                        } else if (this._activePlayerName === name && !newOwner) {
                            this._activePlayerName = null;
                            this._activePlayerOwner = null;
                        }
                        this._scheduleRefresh();
                    }
                }
            )
        );

        this._signalSubscriptions.push(
            bus.signal_subscribe(
                null,
                'org.freedesktop.DBus.Properties',
                'PropertiesChanged',
                '/org/mpris/MediaPlayer2',
                null,
                Gio.DBusSignalFlags.NONE,
                (_conn, sender, _path, _iface, _signal, params) => {
                    const [ifaceName] = params.deep_unpack();
                    if (ifaceName === 'org.mpris.MediaPlayer2.Player') {
                        if (typeof sender === 'string' && sender)
                            this._activePlayerOwner = sender;
                        this._scheduleRefresh();
                    }
                }
            )
        );

        this._signalSubscriptions.push(
            bus.signal_subscribe(
                null,
                'org.mpris.MediaPlayer2.Player',
                'Seeked',
                '/org/mpris/MediaPlayer2',
                null,
                Gio.DBusSignalFlags.NONE,
                (_conn, sender) => {
                    if (typeof sender === 'string' && sender)
                        this._activePlayerOwner = sender;
                    this._scheduleRefresh();
                }
            )
        );
    }

    _clearSignalSubscriptions() {
        const bus = Gio.DBus.session;
        for (const id of this._signalSubscriptions) {
            try {
                bus.signal_unsubscribe(id);
            } catch (e) {}
        }
        this._signalSubscriptions = [];
    }

    _listPlayerCandidates() {
        const bus = Gio.DBus.session;
        const names = bus.call_sync(
            'org.freedesktop.DBus',
            '/org/freedesktop/DBus',
            'org.freedesktop.DBus',
            'ListNames',
            null,
            null,
            Gio.DBusCallFlags.NONE,
            -1,
            null
        ).deep_unpack()[0];

        let candidates = [];
        for (const name of names) {
            if (!name.startsWith(MPRIS_PREFIX))
                continue;
            try {
                let status = bus.call_sync(
                    name,
                    '/org/mpris/MediaPlayer2',
                    'org.freedesktop.DBus.Properties',
                    'Get',
                    GLib.Variant.new_tuple([
                        GLib.Variant.new_string('org.mpris.MediaPlayer2.Player'),
                        GLib.Variant.new_string('PlaybackStatus'),
                    ]),
                    null,
                    Gio.DBusCallFlags.NONE,
                    -1,
                    null
                ).deep_unpack()[0].deep_unpack();
                let owner = null;
                if (this._activePlayerName || this._activePlayerOwner) {
                    try {
                        owner = bus.call_sync(
                            'org.freedesktop.DBus',
                            '/org/freedesktop/DBus',
                            'org.freedesktop.DBus',
                            'GetNameOwner',
                            GLib.Variant.new_tuple([
                                GLib.Variant.new_string(name),
                            ]),
                            null,
                            Gio.DBusCallFlags.NONE,
                            -1,
                            null
                        ).deep_unpack()[0];
                    } catch (e) {
                        owner = null;
                    }
                }
                candidates.push({name, status, owner});
            } catch (e) {
            }
        }

        return candidates;
    }

    _selectPlayer(candidates = []) {
        const pickByActivePlayer = () => {
            if (this._activePlayerOwner) {
                const matching = candidates.find(candidate =>
                    candidate.owner === this._activePlayerOwner
                );
                if (matching)
                    return matching.status === 'Stopped' ? null : matching;
            }

            if (this._activePlayerName) {
                const matching = candidates.find(candidate =>
                    candidate.name === this._activePlayerName
                );
                if (matching)
                    return matching.status === 'Stopped' ? null : matching;
            }

            return null;
        };

        const activeCandidate = pickByActivePlayer();
        if (activeCandidate)
            return activeCandidate;

        return candidates.find(candidate => candidate.status === 'Playing') ||
            candidates.find(candidate => candidate.status === 'Paused') ||
            candidates[0] ||
            null;
    }

    async _invokePlayerMethod(method) {
        const selected = this._selectPlayer(this._listPlayerCandidates());
        if (!selected)
            return {ok: false, reason: 'no-player'};

        this._activePlayerName = selected.name;
        this._activePlayerOwner = selected.owner ?? this._activePlayerOwner;

        Gio.DBus.session.call_sync(
            selected.name,
            '/org/mpris/MediaPlayer2',
            'org.mpris.MediaPlayer2.Player',
            method,
            null,
            null,
            Gio.DBusCallFlags.NONE,
            -1,
            null
        );

        await this._refresh();
        return {ok: true, player: selected.name, method};
    }

    _getPlayerProperty(player, iface, property) {
        return Gio.DBus.session.call_sync(
            player,
            '/org/mpris/MediaPlayer2',
            'org.freedesktop.DBus.Properties',
            'Get',
            GLib.Variant.new_tuple([
                GLib.Variant.new_string(iface),
                GLib.Variant.new_string(property),
            ]),
            null,
            Gio.DBusCallFlags.NONE,
            -1,
            null
        ).deep_unpack()[0].deep_unpack();
    }

    _setPlayerProperty(player, iface, property, value) {
        Gio.DBus.session.call_sync(
            player,
            '/org/mpris/MediaPlayer2',
            'org.freedesktop.DBus.Properties',
            'Set',
            GLib.Variant.new_tuple([
                GLib.Variant.new_string(iface),
                GLib.Variant.new_string(property),
                GLib.Variant.new_variant(value),
            ]),
            null,
            Gio.DBusCallFlags.NONE,
            -1,
            null
        );
    }

    async _setPlayerVolume(volume) {
        const selected = this._selectPlayer(this._listPlayerCandidates());
        if (!selected)
            return {ok: false, reason: 'no-player'};

        let canControl = false;
        try {
            canControl = !!this._getPlayerProperty(
                selected.name,
                'org.mpris.MediaPlayer2.Player',
                'CanControl'
            );
        } catch (_e) {
            canControl = false;
        }
        if (!canControl)
            return {ok: false, reason: 'cannot-control'};

        const nextVolume = Math.max(
            MIN_VOLUME,
            Math.min(MAX_VOLUME, Number(volume))
        );
        if (!Number.isFinite(nextVolume))
            return {ok: false, reason: 'invalid-volume'};

        this._activePlayerName = selected.name;
        this._activePlayerOwner = selected.owner ?? this._activePlayerOwner;

        this._setPlayerProperty(
            selected.name,
            'org.mpris.MediaPlayer2.Player',
            'Volume',
            GLib.Variant.new_double(nextVolume)
        );

        await this._refresh();
        return {ok: true, player: selected.name, volume: nextVolume};
    }

    _refresh() {
        let player = null;
        let identity = null;
        let metadata = null;
        let position = 0;
        let length = 0;
        let artId = null;
        let _rawArtUrl = null;
        let artist = null;
        let title = null;
        let playbackStatus = null;
        let volume = null;
        let canControlVolume = false;
        try {
            let candidates = this._listPlayerCandidates();
            let selected = this._selectPlayer(candidates);
            if (selected) {
                player = selected.name;
                playbackStatus = selected.status;
                try {
                    identity = this._getPlayerProperty(
                        player,
                        'org.mpris.MediaPlayer2',
                        'Identity'
                    );
                } catch (_e) {
                    identity = null;
                }
                try {
                    metadata = this._getPlayerProperty(
                        player,
                        'org.mpris.MediaPlayer2.Player',
                        'Metadata'
                    );
                } catch (_e) {
                    metadata = null;
                }
                try {
                    const rawPosition = this._getPlayerProperty(
                        player,
                        'org.mpris.MediaPlayer2.Player',
                        'Position'
                    );
                    if (typeof rawPosition === 'number')
                        position = rawPosition;
                    else if (typeof rawPosition === 'bigint')
                        position = Number(rawPosition);
                } catch (_e) {
                    position = 0;
                }
                let canControl = false;
                try {
                    canControl = !!this._getPlayerProperty(
                        player,
                        'org.mpris.MediaPlayer2.Player',
                        'CanControl'
                    );
                } catch (_e) {
                    canControl = false;
                }
                try {
                    let rawVolume = this._getPlayerProperty(
                        player,
                        'org.mpris.MediaPlayer2.Player',
                        'Volume'
                    );
                    if (typeof rawVolume === 'number')
                        volume = rawVolume;
                    else if (typeof rawVolume === 'bigint')
                        volume = Number(rawVolume);
                } catch (_e) {
                    volume = null;
                }
                canControlVolume = canControl && Number.isFinite(volume);

                if (metadata && typeof metadata === 'object') {
                    // Parse metadata, always to string
                    let rawTitle = metadata['xesam:title'];
                    if (rawTitle && typeof rawTitle.deep_unpack === 'function')
                        rawTitle = rawTitle.deep_unpack();
                    if (Array.isArray(rawTitle))
                        rawTitle = rawTitle[0];
                    title = rawTitle !== undefined && rawTitle !== null ? String(rawTitle) : '';

                    let rawArtist = metadata['xesam:artist'];
                    if (rawArtist && typeof rawArtist.deep_unpack === 'function')
                        rawArtist = rawArtist.deep_unpack();
                    if (Array.isArray(rawArtist))
                        rawArtist = rawArtist[0];
                    artist = rawArtist !== undefined && rawArtist !== null ? String(rawArtist) : '';

                    let rawLength = metadata['mpris:length'];
                    if (rawLength && typeof rawLength.deep_unpack === 'function')
                        rawLength = rawLength.deep_unpack();
                    if (typeof rawLength === 'number')
                        length = rawLength;
                    else if (typeof rawLength === 'bigint')
                        length = Number(rawLength);
                    else
                        length = 0;

                    let rawArtUrl = metadata['mpris:artUrl'];
                    if (rawArtUrl && typeof rawArtUrl.deep_unpack === 'function')
                        rawArtUrl = rawArtUrl.deep_unpack();
                    if (Array.isArray(rawArtUrl))
                        rawArtUrl = rawArtUrl[0];
                    _rawArtUrl = rawArtUrl;
                    artId = rawArtUrl;
                } else {
                    title = '';
                    artist = '';
                }
            }
        } catch (e) {
            this.log(`MPRIS backend error: ${e?.message ?? e}`);
        }

        let prev = this._lastSnapshot;
        if (prev && prev.player === player && playbackStatus === 'Paused' &&
            !artId && !_rawArtUrl && prev.artId && prev._rawArtUrl) {
            artId = prev.artId;
            _rawArtUrl = prev._rawArtUrl;
        }
        if (prev && prev.artId === artId && prev._rawArtUrl && !_rawArtUrl)
            _rawArtUrl = prev._rawArtUrl;

        const nextSnapshot = {
            player,
            identity,
            title,
            artist,
            length,
            position,
            volume,
            canControlVolume,
            artId,
            playbackStatus,
            ts: Date.now(),
            _rawArtUrl,
        };
        this._lastSnapshot = nextSnapshot;

        if (!this._shouldSendUpdate(prev, nextSnapshot))
            return;

        this.sendEvent('update', this._toPublicSnapshot(nextSnapshot));
    }

    _shouldSendUpdate(prev, next) {
        if (!next)
            return false;

        if (!prev)
            return true;

        if (prev.player !== next.player ||
            prev.identity !== next.identity ||
            prev.title !== next.title ||
            prev.artist !== next.artist ||
            prev.length !== next.length ||
            prev.volume !== next.volume ||
            prev.canControlVolume !== next.canControlVolume ||
            prev.artId !== next.artId ||
            prev.playbackStatus !== next.playbackStatus)
            return true;

        if (!next.player)
            return false;

        const previousTs = Number(prev.ts) || 0;
        const nextTs = Number(next.ts) || previousTs;
        const previousPosition = Number(prev.position) || 0;
        const nextPosition = Number(next.position) || 0;
        const expectedPosition =
            prev.playbackStatus === 'Playing'
                ? previousPosition + Math.max(0, nextTs - previousTs) * 1000
                : previousPosition;

        if (Math.abs(nextPosition - expectedPosition) >= SEEK_JUMP_THRESHOLD_US)
            return true;

        return false;
    }

    _makeArtId(urlStr) {
        if (!urlStr)
            return null;
        if (urlStr.startsWith('data:'))
            return urlStr.slice(0, 64);
        return urlStr;
    }


    async _loadLocalArtAsDataUri(urlStr) {
        try {
            const parsedUri = GLib.Uri.parse(urlStr, GLib.UriFlags.NONE);
            if (parsedUri?.get_scheme?.()?.toLowerCase?.() !== 'file')
                return null;

            const host = parsedUri?.get_host?.()?.toLowerCase?.() ?? '';
            if (host && host !== 'localhost')
                return null;

            const rawFile = Gio.File.new_for_uri(urlStr);
            const rawPath = rawFile.get_path?.();
            if (!rawPath)
                return null;

            const canonPath = GLib.canonicalize_filename(rawPath, null);
            if (!canonPath || canonPath !== rawPath)
                return null;

            const file = Gio.File.new_for_path(canonPath);
            const info = await queryFileInfoAsync(
                file,
                'standard::type,standard::size,standard::is-symlink',
                Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS
            );
            if (info.get_is_symlink() ||
                info.get_file_type() !== Gio.FileType.REGULAR)
                return null;

            const size = info.get_size();
            if (size <= 0 || size > MAX_ART_BYTES)
                return null;

            const stream = await openFileReadAsync(file);
            const contents = await readBoundedStreamAsync(stream, MAX_ART_BYTES);
            if (!contents || contents.length === 0)
                return null;

            // Verify actual image magic bytes so extensionless browser temp
            // files work and non-image files renamed to .png are rejected.
            const [contentType, uncertain] = Gio.content_type_guess(
                null,
                contents
            );
            let mime = contentType
                ? Gio.content_type_get_mime_type(contentType)?.toLowerCase?.() ?? null
                : null;
            if ((!mime || uncertain) && !ALLOWED_RASTER_MIMES.has(mime)) {
                const extMatch = canonPath.match(/\.([a-zA-Z0-9]+)$/);
                if (extMatch) {
                    mime = ALLOWED_RASTER_EXTENSIONS.get(
                        extMatch[1].toLowerCase()
                    ) ?? null;
                }
            }
            if (!mime || !ALLOWED_RASTER_MIMES.has(mime))
                return null;

            const base64 = GLib.base64_encode(contents);
            return `data:${mime};base64,${base64}`;
        } catch (_e) {
            return null;
        }
    }

    async _fetchRemoteArtAsDataUri(urlStr) {
        const session = this._getSoupSession();
        let currentUrl = urlStr;

        for (let hop = 0; hop <= MAX_ART_REDIRECTS; hop++) {
            // eslint-disable-next-line no-await-in-loop
            if (!await isSafeRemoteArtUrl(currentUrl))
                return null;

            const message = Soup.Message.new('GET', currentUrl);
            if (!message)
                return null;

            message.set_flags(Soup.MessageFlags.NO_REDIRECT);

            let stream = null;
            try {
                // eslint-disable-next-line no-await-in-loop
                stream = await new Promise((resolve, reject) => {
                    session.send_async(
                        message,
                        GLib.PRIORITY_DEFAULT,
                        null,
                        (soupSession, result) => {
                            try {
                                resolve(soupSession.send_finish(result));
                            } catch (e) {
                                reject(e);
                            }
                        }
                    );
                });
            } catch (_e) {
                return null;
            }

            const status = message.get_status();
            const headers = message.get_response_headers();

            if (isRedirectStatus(status)) {
                try {
                    stream?.close?.(null);
                } catch {}

                if (hop >= MAX_ART_REDIRECTS)
                    return null;

                const location = headers?.get_one?.('Location')?.trim?.() ?? '';
                if (!location)
                    return null;

                try {
                    currentUrl = GLib.Uri.resolve_relative(
                        currentUrl,
                        location,
                        GLib.UriFlags.NONE
                    );
                } catch {
                    return null;
                }
                continue;
            }

            if (status !== Soup.Status.OK || !stream) {
                try {
                    stream?.close?.(null);
                } catch {}
                return null;
            }

            const mimeTuple = headers?.get_content_type?.();
            const mime = mimeTuple?.[0]?.toLowerCase?.() ?? '';
            if (!ALLOWED_RASTER_MIMES.has(mime)) {
                try {
                    stream.close(null);
                } catch {}
                return null;
            }

            const contentLength = headers?.get_content_length?.() ?? 0;
            if (contentLength > MAX_ART_BYTES) {
                try {
                    stream.close(null);
                } catch {}
                return null;
            }

            // eslint-disable-next-line no-await-in-loop
            const contents = await readBoundedStreamAsync(stream, MAX_ART_BYTES);
            if (!contents)
                return null;

            const base64 = GLib.base64_encode(contents);
            return `data:${mime};base64,${base64}`;
        }

        return null;
    }

    _validateDataArtUri(urlStr) {
        const match = /^data:([a-z0-9.+-]+\/[a-z0-9.+-]+);base64,([A-Za-z0-9+/=\s]+)$/i
            .exec(urlStr);
        if (!match)
            return null;

        const mime = match[1].toLowerCase();
        if (!ALLOWED_RASTER_MIMES.has(mime))
            return null;

        const payload = match[2].replace(/\s+/g, '');
        if (!payload.length)
            return null;

        // Upper-bound decoded size before decoding.
        const estimatedBytes = Math.floor((payload.length * 3) / 4);
        if (estimatedBytes > MAX_ART_BYTES)
            return null;

        try {
            const decoded = GLib.base64_decode(payload);
            if (!decoded || decoded.length === 0 || decoded.length > MAX_ART_BYTES)
                return null;

            const [contentType, uncertain] = Gio.content_type_guess(
                null,
                decoded
            );
            const sniffed = contentType
                ? Gio.content_type_get_mime_type(contentType)?.toLowerCase?.() ?? null
                : null;
            if (sniffed && !uncertain && !ALLOWED_RASTER_MIMES.has(sniffed))
                return null;

            return `data:${mime};base64,${payload}`;
        } catch (_e) {
            return null;
        }
    }

    _getArtUrl(rawArtUrl) {
        if (!rawArtUrl)
            return null;
        const urlStr = String(rawArtUrl).trim();
        if (urlStr.startsWith('file://'))
            return this._loadLocalArtAsDataUri(urlStr);
        if (urlStr.startsWith('http://') || urlStr.startsWith('https://'))
            return this._fetchRemoteArtAsDataUri(urlStr);
        if (urlStr.startsWith('data:'))
            return this._validateDataArtUri(urlStr);
        return null;
    }
});

runBackend(MediaBackend);
