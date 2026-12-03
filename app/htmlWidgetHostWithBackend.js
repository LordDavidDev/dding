/* DING: Desktop Icons New Generation for GNOME Shell
 *
 * Gtk4 Port Copyright (C) 2022 - 2025 Sundeep Mediratta (smedius@gmail.com)
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, version 3 of the License.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with this program.  If not, see <http://www.gnu.org/licenses/>.
*/

import {Gio, GLib} from '../dependencies/gi.js';
import {HtmlWidgetHost} from '../dependencies/localFiles.js';

export {HtmlWidgetHostWithBackend};

// Upper bound on bytes queued for a backend that is not reading its stdin.
const MAX_BACKEND_QUEUED_BYTES = 16 * 1024 * 1024;

const HtmlWidgetHostWithBackend = class extends HtmlWidgetHost {
    constructor(params) {
        super(params);
        this._backendProc = null;
        this._backendIn = null;
        this._backendOut = null;
        this._backendErr = null;
        this._backendWriter = null;
        // backend request id -> {requestId, target}
        this._backendPending = new Map();
        this._nextBackendRequestId = 1;
        this._decoder = new TextDecoder('utf-8');
        this._encoder = new TextEncoder();
        this._pendingBackendRequests = [];
        this._pendingBackendEvents = [];
        this._backendEnsurePromise = null;
        // Optional async (inst) => boolean, re-checks backend consent
        // against the current backend fingerprint before every spawn.
        this._ensureBackendConsent = params.ensureBackendConsent ?? null;
        // {fingerprint, generation} of a backend the user declined.
        this._declinedBackend = null;
    }

    // True while the backend the user declined is still the current one, so
    // repeated requests fail fast without a descriptor lookup or re-hashing.
    // A registry reload (widget files may have changed) re-checks once.
    _isDeclinedBackend(inst) {
        const declined = this._declinedBackend;
        return !!declined &&
            inst.backendConsent === false &&
            inst.backendConsentFingerprint === declined.fingerprint &&
            this._widgetRegistry?.generation === declined.generation;
    }

    async _ensureBackend(inst) {
        if (!inst || this._destroyed)
            return false;

        if (this._backendProc)
            return true;

        if (this._backendEnsurePromise)
            return this._backendEnsurePromise;

        if (this._isDeclinedBackend(inst)) {
            this._pendingBackendEvents.length = 0;
            this._failPendingBackendRequests(inst, {
                code: 'E_BACKEND_CONSENT',
                message: 'Backend not allowed',
            });
            return false;
        }

        const ensurePromise = this._startBackend(inst);

        this._backendEnsurePromise = ensurePromise;

        let result;
        try {
            result = await ensurePromise;
        } finally {
            if (this._backendEnsurePromise === ensurePromise)
                this._backendEnsurePromise = null;
        }

        if (result?.ok) {
            this._flushPendingBackendRequests();
            this._flushPendingBackendEvents();
            return true;
        }

        this._pendingBackendEvents.length = 0;
        this._failPendingBackendRequests(
            inst,
            result?.error ?? {
                code: 'E_NO_BACKEND',
                message: 'No backend configured',
            }
        );
        return false;
    }

    async _buildBackendSpec(inst) {
        if (!inst)
            return null;

        // Always resolve from the current manifest so the spawned command is
        // the one whose fingerprint was consented to.
        if (!this._widgetRegistry)
            return null;

        let desc = null;
        try {
            desc = await this._widgetRegistry.getDescriptor(inst.widgetId);
        } catch (e) {
            console.error(
                'HtmlWidgetHostWithBackend: failed to fetch descriptor:',
                e
            );
            return null;
        }

        if (!desc) {
            console.error(
                'HtmlWidgetHostWithBackend: no descriptor for widget',
                inst?.widgetId ?? '<unknown>'
            );
            return null;
        }

        const spec =
            this._widgetRegistry.normalizeBackendSpec(desc, inst);

        inst.backendSpec = spec || null;

        return spec;
    }

    _movePidToScope(pid, unitName, description) {
        const bus = Gio.bus_get_sync(Gio.BusType.SESSION, null);
        const appID = this._mainApp.get_application_id();
        const properties = [
            ['Description', new GLib.Variant('s', description)],
            ['Slice', new GLib.Variant('s', `app-${appID}.slice`)],
            ['PIDs', new GLib.Variant('au', [pid])],
            ['CollectMode', new GLib.Variant('s', 'inactive-or-failed')],
            ['CPUAccounting', new GLib.Variant('b', true)],
            ['MemoryAccounting', new GLib.Variant('b', true)],
            ['TasksAccounting', new GLib.Variant('b', true)],
        ];

        const params = new GLib.Variant('(ssa(sv)a(sa(sv)))', [
            unitName,
            'replace',
            properties,
            [],
        ]);

        try {
            bus.call_sync(
                'org.freedesktop.systemd1',
                '/org/freedesktop/systemd1',
                'org.freedesktop.systemd1.Manager',
                'StartTransientUnit',
                params,
                null,
                Gio.DBusCallFlags.NONE,
                -1,
                null
            );
        } catch (e) {
            console.error(`Failed to move ${description} to systemd scope:`, e);
        }
    }

    async _startBackend(inst) {
        const destroyedResult = {
            ok: false,
            error: {code: 'E_DESTROYED', message: 'Widget was removed'},
        };

        const spec = await this._buildBackendSpec(inst);

        if (this._destroyed)
            return destroyedResult;

        if (!spec?.argv?.length) {
            console.error(
                'HtmlWidgetHostWithBackend: no backend configured for widget',
                inst?.widgetId ?? '<unknown>'
            );
            return {
                ok: false,
                error: {code: 'E_NO_BACKEND', message: 'No backend configured'},
            };
        }

        if (this._ensureBackendConsent) {
            // Captured before the check so a reload during it re-checks.
            const generation = this._widgetRegistry?.generation;
            let allowed = false;
            try {
                allowed = await this._ensureBackendConsent(inst);
            } catch (e) {
                console.error(
                    'HtmlWidgetHostWithBackend: backend consent check failed:', e
                );
            }

            if (this._destroyed)
                return destroyedResult;

            if (!allowed) {
                if (inst.backendConsent === false) {
                    this._declinedBackend = {
                        fingerprint: inst.backendConsentFingerprint,
                        generation,
                    };
                }

                return {
                    ok: false,
                    error: {
                        code: 'E_BACKEND_CONSENT',
                        message: 'Backend not allowed',
                    },
                };
            }
        }

        let proc = null;
        try {
            const launcher = new Gio.SubprocessLauncher({
                flags: Gio.SubprocessFlags.STDIN_PIPE |
                    Gio.SubprocessFlags.STDOUT_PIPE |
                    Gio.SubprocessFlags.STDERR_PIPE,
            });

            if (spec.cwd)
                launcher.set_cwd(spec.cwd);

            if (spec.env) {
                for (const [key, value] of Object.entries(spec.env)) {
                    if (typeof key !== 'string')
                        continue;
                    launcher.setenv(key, String(value ?? ''), true);
                }
            }

            const argv = Array.isArray(spec.argv) ? [...spec.argv] : [];

            proc = launcher.spawnv(argv);
            this._backendProc = proc;

            try {
                const backendPid = Number(this._backendProc.get_identifier());

                if (backendPid) {
                    const appID = this._mainApp.get_application_id();
                    const backendScope =
                            `app-${appID}-backend-${inst.widgetId}-${inst.instanceId.slice(0, 8)}.scope`;

                    this._movePidToScope(
                        backendPid,
                        backendScope,
                        `${appID} ${inst.widgetId}`
                    );
                }
            } catch (e) {
                console.warn(
                    'HtmlWidgetHostWithBackend: failed to move backend to systemd scope:',
                    e
                );
            }

            // Writes go through an ordered async queue (see _sendBackend) so a
            // backend that stops reading cannot block the desktop process.
            this._backendIn = proc.get_stdin_pipe();
            this._backendWriter = {
                stream: this._backendIn,
                queue: [],
                queuedBytes: 0,
                writing: false,
                closed: false,
            };

            this._backendOut = new Gio.DataInputStream({
                base_stream: proc.get_stdout_pipe(),
            });

            this._backendErr = new Gio.DataInputStream({
                base_stream: proc.get_stderr_pipe(),
            });

            const streams = {open: 2};

            // Read stdout (protocol messages)
            this._readBackendStream(
                inst,
                proc,
                this._backendOut,
                msg => this._handleBackendMessage(inst, msg),
                'stdout',
                streams
            ).catch(e => {
                console.error('BACKEND stdout loop error:', e?.message ?? e);
            });

            // Read stderr (debug/logs)
            this._readBackendStream(
                inst,
                proc,
                this._backendErr,
                line => {
                    try {
                        console.warn(
                            'BACKEND stderr:',
                            inst?.instanceId ?? '<unknown>',
                            line.trim()
                        );
                    } catch (_e) {}
                },
                'stderr',
                streams
            ).catch(e => {
                console.error('BACKEND stderr loop error:', e?.message ?? e);
            });

            this._waitBackend(inst, proc);

            this._sendBackend({
                type: 'hello',
                instanceId: inst.instanceId,
                widgetId: inst.widgetId,
                mode: 'widget',
                config: inst.config || {},
            });

            return {ok: true};
        } catch (e) {
            console.error(
                'HtmlWidgetHostWithBackend: failed to start backend:', e
            );

            // Never leave a half-started backend running.
            try {
                proc?.force_exit();
            } catch {}

            this._handleBackendExit(inst, {
                code: 'E_BACKEND_START',
                message: e?.message ?? 'Failed to start backend',
            });

            return {
                ok: false,
                error: {
                    code: 'E_BACKEND_START',
                    message: e?.message ?? 'Failed to start backend',
                },
            };
        }
    }

    // Backend expects newline-delimited JSON objects. Known outbound shapes:
    //  - hello:  {type, instanceId, widgetId, mode, config}
    //  - request {type, id, method, params}
    // Returns false if the message could not be queued.
    _sendBackend(obj) {
        const writer = this._backendWriter;
        if (!writer || writer.closed)
            return false;

        let bytes;
        try {
            bytes = this._encoder.encode(`${JSON.stringify(obj)}\n`);
        } catch (e) {
            console.error(
                'HtmlWidgetHostWithBackend: write backend failed:', e
            );
            return false;
        }

        if (writer.queuedBytes + bytes.length > MAX_BACKEND_QUEUED_BYTES) {
            console.warn(
                'HtmlWidgetHostWithBackend: backend is not reading its input,',
                'dropping message for',
                this._instanceId
            );
            return false;
        }

        writer.queue.push(bytes);
        writer.queuedBytes += bytes.length;
        this._pumpBackendWriter(writer);
        return true;
    }

    // Drains one backend's write queue in order using async writes.
    async _pumpBackendWriter(writer) {
        if (writer.writing)
            return;

        writer.writing = true;

        try {
            while (writer.queue.length && !writer.closed) {
                const chunk = writer.queue[0];
                let offset = 0;

                while (offset < chunk.length) {
                    // eslint-disable-next-line no-await-in-loop
                    const written = await writer.stream.write_bytes_async(
                        new GLib.Bytes(chunk.subarray(offset)),
                        GLib.PRIORITY_DEFAULT,
                        null
                    );

                    if (!(written > 0))
                        throw new Error('Backend input closed');

                    offset += written;
                }

                writer.queue.shift();
                writer.queuedBytes -= chunk.length;
            }
        } catch (e) {
            if (!writer.closed && !this._destroyed) {
                console.error(
                    'HtmlWidgetHostWithBackend: write backend failed:',
                    e?.message ?? e
                );
            }

            writer.closed = true;
            writer.queue.length = 0;
            writer.queuedBytes = 0;
        } finally {
            writer.writing = false;
        }
    }

    _closeBackendWriter() {
        const writer = this._backendWriter;
        this._backendWriter = null;

        if (!writer)
            return;

        writer.closed = true;
        writer.queue.length = 0;
        writer.queuedBytes = 0;
    }

    async _readBackendStream(inst, proc, stream, onLine, label, streams) {
        if (!stream)
            return;

        while (!this._destroyed) {
            let line;

            try {
                // eslint-disable-next-line no-await-in-loop
                const [bytes] = await stream.read_line_async(
                    GLib.PRIORITY_DEFAULT,
                    null
                );

                if (!bytes)
                    break;

                line = this._decoder.decode(bytes);
            } catch (e) {
                if (!this._destroyed) {
                    console.error(
                        'BACKEND stream read error:', label, e?.message ?? e
                    );
                }
                break;
            }

            if (this._destroyed)
                break;

            try {
                let payload = line;
                if (label === 'stdout') {
                    try {
                        payload = JSON.parse(line);
                    } catch (e) {
                        console.error('BACKEND stdout JSON parse error:', e?.message ?? e);
                        continue;
                    }
                }
                onLine?.(payload);
            } catch (_e) {
                // Ignore per-line handler errors
            }
        }

        // One closed pipe does not mean the backend exited; _waitBackend()
        // reports the real exit. Once both pipes are closed a still-running
        // backend can no longer talk to us, so make sure it terminates
        // instead of orphaning it (its exit is then reported as usual).
        streams.open--;
        if (streams.open > 0 || this._destroyed)
            return;

        if (proc?.get_identifier?.()) {
            try {
                proc.force_exit();
            } catch {}
        }
    }

    _flushPendingBackendRequests() {
        if (!this._pendingBackendRequests.length)
            return;

        for (const entry of this._pendingBackendRequests)
            this._dispatchBackendRequest(entry.payload, entry.target);

        this._pendingBackendRequests.length = 0;
    }

    _flushPendingBackendEvents() {
        if (!this._pendingBackendEvents.length)
            return;

        for (const entry of this._pendingBackendEvents) {
            this._sendBackend({
                type: 'event',
                name: entry.name,
                payload: entry.payload || {},
            });
        }

        this._pendingBackendEvents.length = 0;
    }

    _handleBackendExit(inst, error) {
        const proc = this._backendProc;
        this._backendProc = null;
        this._backendIn = null;
        this._backendOut = null;
        this._backendErr = null;
        this._closeBackendWriter();

        if (this._destroyed)
            return;

        this._logBackendExit(inst, proc, error);
        this._failInFlightBackendRequests(inst, error);
        this._failPendingBackendRequests(inst, error);
        this._pendingBackendEvents.length = 0;
    }

    _failPendingBackendRequests(inst, error) {
        if (!this._pendingBackendRequests.length || this._destroyed) {
            this._pendingBackendRequests.length = 0;
            return;
        }

        const requests = [];
        for (const entry of this._pendingBackendRequests) {
            const requestId = entry.payload?.requestId;
            if (requestId)
                requests.push({requestId, target: entry.target});
        }

        this._failBackendRequests(inst, requests, error);
        this._pendingBackendRequests.length = 0;
    }

    _failInFlightBackendRequests(inst, error) {
        if (!this._backendPending.size || this._destroyed) {
            this._backendPending.clear();
            return;
        }

        const requests = Array.from(this._backendPending.values());
        this._backendPending.clear();
        this._failBackendRequests(inst, requests, error);
    }

    // requests: [{requestId, target}], target = host that asked (or null
    // for this widget host).
    _failBackendRequests(inst, requests, error) {
        if (!requests.length || this._destroyed)
            return;

        const instanceId = inst?.instanceId;
        if (!instanceId)
            return;

        const err = error || {
            code: 'E_BACKEND_FAILURE',
            message: 'Backend unavailable',
        };

        for (const {requestId, target} of requests) {
            (target ?? this).postMessage({
                _dingInternal: true,
                type: 'backendReply',
                instanceId,
                requestId,
                ok: false,
                error: err,
            });
        }
    }

    _dispatchBackendRequest(payload, target = null) {
        if (!payload || !this._backendProc || this._destroyed)
            return;

        const {requestId, method, params} = payload;
        if (requestId === undefined || requestId === null)
            return;

        // Page request ids are only unique per page (the widget and its
        // preferences page both count from 1), so the backend sees a
        // host-assigned id and the reply is mapped back to the asking page.
        const backendId = this._nextBackendRequestId++;
        const pending = {requestId, target: target ?? this};
        this._backendPending.set(backendId, pending);

        const sent = this._sendBackend({
            type: 'request',
            id: backendId,
            method,
            params: params || {},
        });

        if (!sent) {
            this._backendPending.delete(backendId);
            this._failBackendRequests({instanceId: this._instanceId}, [pending], {
                code: 'E_BACKEND_BUSY',
                message: 'Backend is not accepting requests',
            });
        }
    }

    // Inbound JSON objects are expected to be of type response, event or log.
    //  - response: {type, id, ok, result, error}
    //  - event:    {type, name, payload}
    //  - log:      {type, level, message}
    // with author-defined 'name' and custom JSON 'payload'

    _handleBackendMessage(inst, msg) {
        if (!msg || typeof msg !== 'object')
            return;

        switch (msg.type) {
        case 'response': {
            const pending = this._backendPending.get(msg.id);
            if (!pending)
                break;

            this._backendPending.delete(msg.id);

            pending.target.postMessage({
                _dingInternal: true,
                type: 'backendReply',
                instanceId: inst.instanceId,
                requestId: pending.requestId,
                ok: !!msg.ok,
                result: msg.result,
                error: msg.error,
            });
            break;
        }

        case 'event': {
            this.postMessage({
                _dingInternal: true,
                type: 'backendEvent',
                instanceId: inst.instanceId,
                name: msg.name,
                payload: msg.payload,
            });
            break;
        }

        case 'log': {
            const level = msg.level || 'log';
            const text = msg.message || '';
            console.log(`HtmlWidget backend ${level}:`, inst.instanceId, text);
            break;
        }

        default:
            break;
        }
    }

    // replyTarget: host whose page sent the request (preferences page), or
    // null for this widget's own page.
    async backendRequest(inst, payload, replyTarget = null) {
        if (!inst || !payload || this._destroyed)
            return;

        if (this._backendProc) {
            this._dispatchBackendRequest(payload, replyTarget);
            return;
        }

        this._pendingBackendRequests.push({
            instanceId: inst.instanceId,
            payload,
            target: replyTarget,
        });

        await this._ensureBackend(inst);
    }

    backendSend(inst, payload) {
        if (!inst || !payload || this._destroyed)
            return;

        const {name, payload: data} = payload || {};
        if (this._backendProc) {
            this._sendBackend({
                type: 'event',
                name,
                payload: data || {},
            });
            return;
        }

        this._pendingBackendEvents.push({
            name,
            payload: data || {},
        });

        this._ensureBackend(inst).catch(e => {
            console.error(
                'HtmlWidgetHostWithBackend: failed to start backend:', e
            );
        });
    }

    destroy() {
        this._destroyed = true;

        try {
            if (this._backendIn)
                this._sendBackend({type: 'shutdown'});
        } catch {}

        try {
            this._backendProc?.send_signal?.(15);
        } catch {}

        try {
            this._backendProc?.force_exit();
        } catch {}

        this._backendProc = null;
        this._backendIn = null;
        this._backendOut = null;
        this._backendErr = null;
        this._closeBackendWriter();
        this._backendPending.clear();
        this._pendingBackendRequests.length = 0;
        this._pendingBackendEvents.length = 0;
        this._backendEnsurePromise = null;

        super.destroy();
    }

    async _readBackendStderr(inst) {
        if (!this._backendErr)
            return;

        while (!this._destroyed && this._backendErr) {
            try {
                // eslint-disable-next-line no-await-in-loop
                const [bytes] = await this._backendErr.read_line_async(
                    GLib.PRIORITY_DEFAULT,
                    null
                );

                if (!bytes)
                    break;

                const line = this._decoder.decode(bytes);
                console.error(
                    'BACKEND STDERR:',
                    inst?.instanceId ?? '<unknown>',
                    line.trim()
                );
            } catch (_e) {
                break;
            }
        }
    }

    // The backend counts as exited only when the process really exits.
    async _waitBackend(inst, proc) {
        if (!proc)
            return;

        try {
            const ok = await new Promise((resolve, reject) => {
                proc.wait_check_async(null, (p, res) => {
                    try {
                        resolve(p.wait_check_finish(res));
                    } catch (e) {
                        reject(e);
                    }
                });
            });

            console.error(
                'BACKEND EXIT STATUS:',
                inst?.instanceId ?? '<unknown>',
                ok ? 'ok' : 'fail',
                'status:',
                proc.get_exit_status()
            );
        } catch (e) {
            if (this._destroyed)
                return;
            console.error(
                'BACKEND EXIT wait error:',
                inst?.instanceId ?? '<unknown>',
                e?.message ?? e
            );
        }

        if (!this._destroyed && proc === this._backendProc) {
            this._handleBackendExit(inst, {
                code: 'E_BACKEND_EXIT',
                message: 'Backend process exited',
            });
        }
    }

    _logBackendExit(inst, proc, error) {
        if (!proc)
            return;

        const pid = proc.get_identifier();

        const msg = error?.message ?? 'Backend process exited';
        const code = error?.code ? `(${error.code})` : '';
        const pidStr = pid ? `pid ${pid}` : 'pid unknown';

        console.error(
            'HtmlWidget backend exit:',
            inst?.instanceId ?? '<unknown>',
            pidStr,
            msg,
            code
        );
    }
};
