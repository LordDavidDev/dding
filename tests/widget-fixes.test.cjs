/* eslint-env node */
const assert = require('node:assert/strict');
const {spawn, spawnSync} = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const {test} = require('node:test');

const ROOT = path.join(__dirname, '..');

function readRepoFile(relPath) {
    return fs.readFileSync(path.join(ROOT, relPath), 'utf8');
}

function loadEsmClass(relPath, exportName, globals = {}) {
    const source = readRepoFile(relPath)
        .replace(/^import[\s\S]*?;\n/gm, '')
        .replace(/^export\s+\{[^}]*\};\n/gm, '')
        .replace(/^export\s+const\s+/gm, 'const ')
        .replace(/^export\s+class\s+/gm, 'class ')
        .replace(/^export\s+async\s+function\s+/gm, 'async function ')
        .replace(/^export\s+function\s+/gm, 'function ');
    return vm.runInNewContext(`${source}\n${exportName}`, globals);
}

function hasGjs() {
    return spawnSync('gjs', ['--version']).error?.code !== 'ENOENT';
}

function runGjsModuleAsync(code, args = []) {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ding-widget-fix-test-'));
    const scriptPath = path.join(tmpDir, 'run.mjs');
    fs.writeFileSync(scriptPath, code, 'utf8');
    return new Promise((resolve, reject) => {
        const child = spawn('gjs', ['-m', scriptPath, ...args], {
            cwd: ROOT,
            stdio: ['ignore', 'pipe', 'pipe'],
        });
        let stdout = '';
        let stderr = '';
        child.stdout.on('data', chunk => {
            stdout += chunk.toString('utf8');
        });
        child.stderr.on('data', chunk => {
            stderr += chunk.toString('utf8');
        });
        const timer = setTimeout(() => {
            child.kill('SIGKILL');
        }, 30000);
        child.on('error', err => {
            clearTimeout(timer);
            fs.rmSync(tmpDir, {recursive: true, force: true});
            reject(err);
        });
        child.on('close', status => {
            clearTimeout(timer);
            fs.rmSync(tmpDir, {recursive: true, force: true});
            resolve({status, stdout, stderr});
        });
    });
}

// ---------------------------------------------------------------------------
// 1. Shared copies stay identical across Widget Helpers and bundled widgets
// ---------------------------------------------------------------------------

test('shared widget helper and backend copies stay in sync', () => {
    const groups = [
        [
            'Widget Helpers/backEndApp.js',
            'widgets/MediaPlayer_Horizontal/backEndApp.js',
            'widgets/MediaPlayer_Vertical/backEndApp.js',
            'widgets/Metrics_Medium/backEndApp.js',
            'widgets/Metrics_Small/backEndApp.js',
            'widgets/Today/backEndApp.js',
        ],
        [
            'Widget Helpers/calendarBackend.js',
            'widgets/Today/calendarBackend.js',
        ],
        [
            'Widget Helpers/metricsBackend.js',
            'widgets/Metrics_Medium/metricsBackend.js',
            'widgets/Metrics_Small/metricsBackend.js',
        ],
        [
            'widgets/MediaPlayer_Horizontal/mediaBackend.js',
            'widgets/MediaPlayer_Vertical/mediaBackend.js',
        ],
        [
            'Widget Helpers/widgetHelper.js',
            'widgets/MediaPlayer_Horizontal/widgetHelper.js',
            'widgets/MediaPlayer_Vertical/widgetHelper.js',
            'widgets/Metrics_Medium/widgetHelper.js',
            'widgets/Metrics_Small/widgetHelper.js',
            'widgets/Sticky_Note/widgetHelper.js',
            'widgets/Today/widgetHelper.js',
            'widgets/Weather_Large/widgetHelper.js',
            'widgets/Weather_Medium/widgetHelper.js',
            'widgets/Weather_Small/widgetHelper.js',
            'widgets/World_Clock_Large_480x240/widgetHelper.js',
            'widgets/World_Clock_Medium_320x160/widgetHelper.js',
            'widgets/World_Clock_Small_240x120/widgetHelper.js',
        ],
        [
            'widgets/Metrics_Medium/metrics.js',
            'widgets/Metrics_Small/metrics.js',
        ],
        [
            'widgets/Metrics_Medium/prefs.js',
            'widgets/Metrics_Small/prefs.js',
        ],
        [
            'widgets/MediaPlayer_Horizontal/prefs.js',
            'widgets/MediaPlayer_Vertical/prefs.js',
        ],
        [
            'widgets/Weather_Large/js/weather.js',
            'widgets/Weather_Medium/js/weather.js',
            'widgets/Weather_Small/js/weather.js',
        ],
        [
            'widgets/Weather_Large/js/prefs.js',
            'widgets/Weather_Medium/js/prefs.js',
            'widgets/Weather_Small/js/prefs.js',
        ],
        [
            'widgets/World_Clock_Large_480x240/prefs.js',
            'widgets/World_Clock_Medium_320x160/prefs.js',
            'widgets/World_Clock_Small_240x120/prefs.js',
        ],
    ];

    for (const group of groups) {
        const expected = readRepoFile(group[0]);
        for (const candidate of group.slice(1)) {
            assert.equal(
                readRepoFile(candidate),
                expected,
                `${candidate} drifted from ${group[0]}`
            );
        }
    }
});

// ---------------------------------------------------------------------------
// 2. dependencies/gi.js optional import catch handlers explicitly return null
// ---------------------------------------------------------------------------

test('dependencies/gi.js optional typelib catch handlers return null', () => {
    const src = readRepoFile('dependencies/gi.js');
    for (const name of ['GnomeAutoar', 'Poppler', 'Cairo']) {
        const match = src.match(new RegExp(`const ${name} = await import[\\s\\S]*?\\.catch\\([\\s\\S]*?\\n\\s*\\}\\);`));
        assert.ok(match, `expected optional import for ${name}`);
        assert.match(match[0], /return null;/, `${name} .catch() must explicitly return null`);
    }
});

// ---------------------------------------------------------------------------
// 3. app/widgetApi.js: CSP_STRICT & timeout eviction of pending Maps
// ---------------------------------------------------------------------------

test('CSP_STRICT removes unsafe-inline from script-src and drops dead navigate-to', () => {
    const api = loadEsmClass('app/widgetApi.js', '({CSP_STRICT, WIDGET_API})');
    const scriptSrc = api.CSP_STRICT.match(/script-src[^;]*;/);
    assert.ok(scriptSrc, 'CSP_STRICT must define script-src');
    assert.equal(scriptSrc[0].includes('unsafe-inline'), false, 'script-src must not include unsafe-inline');
    assert.equal(api.CSP_STRICT.includes('navigate-to'), false, 'CSP_STRICT must not include dead navigate-to');
});

test('widgetApi evicts timed-out pending getConfig and backendRequest entries', async () => {
    const api = loadEsmClass('app/widgetApi.js', '({WIDGET_API})');
    const posted = [];
    const listeners = new Map();
    const fakeDoc = {
        readyState: 'complete',
        documentElement: {insertAdjacentElement() {}, dir: 'ltr'},
        body: {dataset: {}, classList: {toggle() {}}},
        createElement() {
            return {id: '', textContent: ''};
        },
        addEventListener() {},
        removeEventListener() {},
    };
    const fakeWin = {
        location: {
            href: 'ding-widget://inst-1/index.html?dingInstanceId=inst-1&dingMode=widget',
            search: '?dingInstanceId=inst-1&dingMode=widget',
        },
        document: fakeDoc,
        navigator: {language: 'en-US'},
        webkit: {
            messageHandlers: {
                dingWidget: {
                    postMessage(json) {
                        posted.push(JSON.parse(json));
                    },
                },
            },
        },
        addEventListener(type, fn) {
            if (!listeners.has(type))
                listeners.set(type, []);
            listeners.get(type).push(fn);
        },
        setTimeout,
        clearTimeout,
        console,
        Map,
        Set,
        Promise,
        Error,
        Number,
        Object,
        Array,
        String,
        Date,
        JSON,
        URL,
    };
    fakeWin.window = fakeWin;
    vm.runInNewContext(api.WIDGET_API, fakeWin);

    const cfg = await fakeWin.ding.getConfig({timeoutMs: 25});
    assert.deepEqual({...cfg}, {});

    await assert.rejects(
        () => fakeWin.ding.backendRequest('slowMethod', {}, {timeoutMs: 25}),
        err => err?.code === 'E_TIMEOUT'
    );

    // Late replies after eviction must be harmless no-ops.
    const messageListeners = listeners.get('message') ?? [];
    const getCfgMsg = posted.find(m => m.type === 'getConfig');
    const backendMsg = posted.find(m => m.type === 'backendRequest');
    assert.ok(getCfgMsg && backendMsg);
    for (const fn of messageListeners) {
        fn({
            source: fakeWin,
            data: {_dingInternal: true, requestId: getCfgMsg.requestId, config: {late: true}},
        });
        fn({
            source: fakeWin,
            data: {_dingInternal: true, type: 'backendReply', requestId: backendMsg.requestId, ok: true, result: 1},
        });
    }
});

// ---------------------------------------------------------------------------
// 4. app/widgetWebContext.js: strict decide-policy, log guard, routeMode,
//    external link guard, instanceRoots invalidation, dead code removal
// ---------------------------------------------------------------------------

test('WebWidgetContext enforces strict decide-policy allowlist and hardens bridge', async () => {
    const WebKit = {
        PolicyDecisionType: {
            NAVIGATION_ACTION: 0,
            NEW_WINDOW_ACTION: 1,
            RESPONSE: 2,
        },
        WebProcessTerminationReason: {
            CRASHED: 0,
            EXCEEDED_MEMORY_LIMIT: 1,
            TERMINATED_BY_API: 2,
        },
    };
    const GLib = {
        UriFlags: {NONE: 0},
        Uri: {
            parse(uri) {
                const u = new URL(uri);
                return {
                    get_scheme: () => u.protocol.replace(/:$/, ''),
                    get_host: () => u.hostname,
                    get_path: () => u.pathname,
                };
            },
        },
        markup_escape_text: s => String(s),
    };
    const WebWidgetContext = loadEsmClass('app/widgetWebContext.js', 'WebWidgetContext', {
        Gdk: {},
        Gio: {},
        GLib,
        Gtk: {},
        Soup: {},
        WebKit,
        loadWebKit: () => Promise.resolve(WebKit),
        _: s => s,
        HtmlWidgetHost: class {},
        WidgetApi: {
            CSP_STRICT: '',
            CSP_DEV: '',
            CSP_RELAXED: '',
            WIDGET_UNAVAILABLE_HTML: '<div>__REASON__</div>',
        },
        console: {log() {}, warn() {}, error() {}},
        URL,
    });

    assert.equal(
        'userContentManager' in WebWidgetContext.prototype,
        false,
        'dead shared userContentManager getter must be removed'
    );
    assert.equal(
        'webContext' in WebWidgetContext.prototype,
        true,
        'webContext getter must remain intact'
    );

    const openedLinks = [];
    let pushedConfigMode = null;
    const fakeInst = {instanceId: 'inst-1', widgetId: 'w1', monitorIndex: 0, config: {}};
    let registryGeneration = 1;

    const ctx = new WebWidgetContext(
        {
            Prefs: {},
            Enums: {
                DEFAULT_CSP_PROFILE: 'strict',
                CspProfile: {STRICT: 'strict', DEV: 'dev', RELAXED: 'relaxed'},
                WIDGET_MANAGER_DEBUG: 0,
                WidgetManagerDebugFlags: {HOST_STATE: 1, WIDGET_MESSAGES: 2},
            },
            mainApp: {activate_action() {}},
            DesktopIconsUtil: {trySpawn() {}},
        },
        {
            getInstance: id => id === 'inst-1' ? fakeInst : null,
            updateInstanceConfig: () => true,
            getSurfaceWindow: () => null,
            _getConsentCancellable: () => ({is_cancelled: () => false}),
            _widgetRegistry: {
                get generation() {
                    return registryGeneration;
                },
                getDescriptor: () => Promise.resolve({dir: {tag: `dir-gen-${registryGeneration}`}}),
            },
        }
    );
    ctx._openExternalLinkForWidget = (inst, payload) => {
        openedLinks.push({inst, payload});
    };
    ctx._pushConfigChangedForInstance = (_inst, mode) => {
        pushedConfigMode = mode;
    };

    const makeNavDecision = (uri, userGesture = false) => {
        const state = {used: false, ignored: false};
        return {
            state,
            use() {
                state.used = true;
            },
            ignore() {
                state.ignored = true;
            },
            get_navigation_action: () => ({
                get_request: () => ({get_uri: () => uri}),
                is_user_gesture: () => userGesture,
            }),
        };
    };

    const makeRespDecision = (uri, supported, attachment = false) => {
        const state = {used: false, ignored: false};
        return {
            state,
            use() {
                state.used = true;
            },
            ignore() {
                state.ignored = true;
            },
            is_mime_type_supported: () => supported,
            get_response: () => ({
                get_uri: () => uri,
                get_http_headers: () => ({
                    get_content_disposition: () => attachment ? [true, 'attachment', {}] : [false, '', {}],
                }),
            }),
        };
    };

    // Allow own ding-widget:// and about:blank on NAVIGATION_ACTION
    let d = makeNavDecision('ding-widget://inst-1/index.html');
    ctx._handlePolicyDecision('inst-1', d, WebKit.PolicyDecisionType.NAVIGATION_ACTION);
    assert.deepEqual(d.state, {used: true, ignored: false});

    d = makeNavDecision('about:blank');
    ctx._handlePolicyDecision('inst-1', d, WebKit.PolicyDecisionType.NAVIGATION_ACTION);
    assert.deepEqual(d.state, {used: true, ignored: false});

    // Block cross-instance ding-widget:// and NEW_WINDOW_ACTION
    d = makeNavDecision('ding-widget://inst-2/index.html');
    ctx._handlePolicyDecision('inst-1', d, WebKit.PolicyDecisionType.NAVIGATION_ACTION);
    assert.deepEqual(d.state, {used: false, ignored: true});

    d = makeNavDecision('about:blank');
    ctx._handlePolicyDecision('inst-1', d, WebKit.PolicyDecisionType.NEW_WINDOW_ACTION);
    assert.deepEqual(d.state, {used: false, ignored: true});

    // Block dangerous schemes completely
    for (const uri of ['file:///etc/passwd', 'javascript:alert(1)', 'data:text/html,hi', 'blob:https://x/1', 'mailto:a@b.com']) {
        d = makeNavDecision(uri, true);
        ctx._handlePolicyDecision('inst-1', d, WebKit.PolicyDecisionType.NAVIGATION_ACTION);
        assert.deepEqual(d.state, {used: false, ignored: true}, `${uri} must be ignored`);
    }
    assert.equal(openedLinks.length, 0);

    // http/https without user gesture: ignored and NO prompt
    d = makeNavDecision('https://example.com/', false);
    ctx._handlePolicyDecision('inst-1', d, WebKit.PolicyDecisionType.NAVIGATION_ACTION);
    assert.deepEqual(d.state, {used: false, ignored: true});
    assert.equal(openedLinks.length, 0);

    // http/https WITH user gesture: ignored AND prompts external link
    d = makeNavDecision('https://example.com/', true);
    ctx._handlePolicyDecision('inst-1', d, WebKit.PolicyDecisionType.NEW_WINDOW_ACTION);
    assert.deepEqual(d.state, {used: false, ignored: true});
    assert.equal(openedLinks.length, 1);
    assert.equal(openedLinks[0].payload.url, 'https://example.com/');

    // RESPONSE policy: ignore unsupported mime or attachment or foreign URI
    d = makeRespDecision('ding-widget://inst-1/file.bin', false, false);
    ctx._handlePolicyDecision('inst-1', d, WebKit.PolicyDecisionType.RESPONSE);
    assert.deepEqual(d.state, {used: false, ignored: true});

    d = makeRespDecision('ding-widget://inst-1/index.html', true, true);
    ctx._handlePolicyDecision('inst-1', d, WebKit.PolicyDecisionType.RESPONSE);
    assert.deepEqual(d.state, {used: false, ignored: true});

    d = makeRespDecision('https://example.com/', true, false);
    ctx._handlePolicyDecision('inst-1', d, WebKit.PolicyDecisionType.RESPONSE);
    assert.deepEqual(d.state, {used: false, ignored: true});

    d = makeRespDecision('ding-widget://inst-1/index.html', true, false);
    ctx._handlePolicyDecision('inst-1', d, WebKit.PolicyDecisionType.RESPONSE);
    assert.deepEqual(d.state, {used: true, ignored: false});

    // updateConfig must use trusted binding.mode, never payload.mode
    ctx._getSenderWebView = () => ({
        _dingViewToken: 7,
        get_uri: () => 'ding-widget://inst-1/index.html',
    });
    await ctx._dispatchWidgetMessage(
        ctx._widgetManager,
        {instanceId: 'inst-1', type: 'updateConfig', config: {a: 1}, mode: 'prefs'},
        {instanceId: 'inst-1', mode: 'widget', viewToken: 7}
    );
    assert.equal(pushedConfigMode, 'widget');

    // _instanceRoots clears when registry generation increments
    const r1 = await ctx._getInstanceRoot('inst-1');
    assert.equal(r1.tag, 'dir-gen-1');
    registryGeneration = 2;
    const r2 = await ctx._getInstanceRoot('inst-1');
    assert.equal(r2.tag, 'dir-gen-2');
});

test('WebWidgetContext gates log messages behind binding and rate limit and guards external link overlap', async () => {
    const logs = [];
    const WebWidgetContext = loadEsmClass('app/widgetWebContext.js', 'WebWidgetContext', {
        Gdk: {},
        Gio: {},
        GLib: {
            UriFlags: {NONE: 0},
            Uri: {
                parse(uri) {
                    const u = new URL(uri);
                    return {get_scheme: () => u.protocol.replace(/:$/, '')};
                },
            },
            markup_escape_text: s => String(s),
        },
        Gtk: {},
        Soup: {},
        WebKit: {},
        loadWebKit: () => Promise.resolve({}),
        _: s => s,
        HtmlWidgetHost: class {},
        WidgetApi: {CSP_STRICT: '', WIDGET_UNAVAILABLE_HTML: ''},
        console: {
            log(...args) {
                logs.push(args);
            },
            warn() {},
            error() {},
        },
        URL,
    });

    let askCount = 0;
    let resolveAsk = null;
    const fakeInst = {instanceId: 'inst-1', widgetId: 'w1', monitorIndex: 0};
    const ctx = new WebWidgetContext(
        {
            Prefs: {},
            Enums: {
                DEFAULT_CSP_PROFILE: 'strict',
                CspProfile: {STRICT: 'strict'},
                WIDGET_MANAGER_DEBUG: 0,
                WidgetManagerDebugFlags: {HOST_STATE: 1, WIDGET_MESSAGES: 2},
            },
            mainApp: {activate_action() {}},
            DesktopIconsUtil: {trySpawn() {}},
        },
        {
            getInstance: id => id === 'inst-1' ? fakeInst : null,
            getSurfaceWindow: () => null,
            _getConsentCancellable: () => ({is_cancelled: () => false}),
            _asyncAskYesNo: () => {
                askCount++;
                return new Promise(r => {
                    resolveAsk = r;
                });
            },
        }
    );

    // Spoofed instanceId on log must be dropped
    ctx._onWidgetScriptMessage(
        {instanceId: 'inst-2', mode: 'widget', viewToken: 1},
        {is_string: () => true, to_string: () => JSON.stringify({type: 'log', instanceId: 'inst-1', message: 'spoof'})}
    );
    assert.equal(logs.length, 0);

    // Valid bound log passes until rate limit is hit
    for (let i = 0; i < 130; i++) {
        ctx._onWidgetScriptMessage(
            {instanceId: 'inst-1', mode: 'widget', viewToken: 1},
            {is_string: () => true, to_string: () => JSON.stringify({type: 'log', instanceId: 'inst-1', message: `m${i}`})}
        );
    }
    assert.equal(logs.length, 120);

    // Overlapping _openExternalLinkForWidget calls are coalesced/blocked while in flight
    const p1 = ctx._openExternalLinkForWidget(fakeInst, {url: 'https://example.com/1'});
    const p2 = ctx._openExternalLinkForWidget(fakeInst, {url: 'https://example.com/2'});
    assert.equal(askCount, 1);
    resolveAsk(false);
    await Promise.all([p1, p2]);
});

// ---------------------------------------------------------------------------
// 5. app/widgetManager.js: stopWidgetDisplay order, prefs closing,
//    createInstanceForWidget cleanup, teardown pruning, consent details,
//    downloadLatestWidgets lock, TOCTOU verification
// ---------------------------------------------------------------------------

test('WidgetManager lifecycle, cleanup, consent disclosure and TOCTOU checks', async () => {
    const WidgetManager = loadEsmClass('app/widgetManager.js', 'WidgetManager', {
        Adw: {},
        Gio: {},
        GLib: {
            DIR_SEPARATOR_S: '/',
            build_filenamev: parts => parts.join('/'),
            markup_escape_text: s => String(s)
                .replaceAll('&', '&amp;')
                .replaceAll('<', '&lt;')
                .replaceAll('>', '&gt;'),
        },
        Gtk: {},
        Gdk: {},
        loadWebKit: () => Promise.resolve(null),
        _: s => s,
        WidgetRegistry: class {},
        FileUtils: {},
        HtmlWidgetHost: class {},
        HtmlWidgetHostWithBackend: class {},
        PinnedWindowManager: class {},
        WebWidgetContext: class {},
        WebUtils: {},
        console: {log() {}, warn() {}, error() {}},
    });

    // 5a. stopWidgetDisplay saves z-order BEFORE clearFromGrids, detaches chrome,
    //     clears selection & editMode, syncs accels, disconnects screensaver
    const events = [];
    const wm = Object.create(WidgetManager.prototype);
    wm._stateChanged = () => events.push('stateChanged');
    wm.clearFromGrids = () => events.push('clearFromGrids');
    wm._detachChrome = () => events.push('detachChrome');
    wm._syncTextEntryAccelState = () => events.push('syncAccels');
    wm._stopWebkitIfUnneeded = () => events.push('stopWebkit');
    wm._cancelPendingPinnedWindowReload = () => {};
    wm._downloadCancellable = {cancel: () => events.push('cancelDownload')};
    wm._consentCancellable = {cancel: () => events.push('cancelConsent')};
    wm._dbusScreenSaverActiveChangedId = 42;
    wm._desktopManager = {
        DBusUtils: {
            disconnect(id) {
                events.push(`disconnect:${id}`);
            },
        },
    };
    wm._webWidgetContext = {
        closePreferencesIfAny: () => events.push('closePrefs'),
        closePreferencesForInstance: id => events.push(`closePrefsFor:${id}`),
        forgetInstance: () => {},
    };
    wm._pinnedWindowManager = {destroyInstanceWindow: () => {}};
    wm._surfaces = new Map([
        [0, {grid: {lowerWidgetContainer: () => events.push('lower')}}],
    ]);
    const inst = {
        instanceId: 'i1',
        monitorIndex: 0,
        widgetEditMode: true,
        host: {destroy: () => events.push('hostDestroy')},
        actor: {
            remove_css_class: () => {},
            add_css_class: () => {},
        },
    };
    wm._instances = new Map([['i1', inst]]);
    wm._selectedInstanceId = 'i1';

    wm.stopWidgetDisplay();
    assert.ok(
        events.indexOf('stateChanged') < events.indexOf('clearFromGrids'),
        'stopWidgetDisplay must call _stateChanged before clearFromGrids'
    );
    assert.equal(events.filter(e => e === 'stateChanged').length, 1);
    assert.ok(events.includes('detachChrome'));
    assert.ok(events.includes('syncAccels'));
    assert.ok(events.includes('disconnect:42'));
    assert.equal(wm._dbusScreenSaverActiveChangedId, 0);
    assert.equal(wm._selectedInstanceId, null);
    assert.equal(inst.widgetEditMode, false);

    // 5b. selectInstance (invalid), clearSelectedInstance, and _removeActor close prefs
    events.length = 0;
    wm._clearInvalidWidgetEditModes = () => {};
    wm._updateWidgetsSelectionState = () => {};
    wm.selectInstance('missing-id');
    assert.ok(events.includes('closePrefs'));

    events.length = 0;
    wm.clearSelectedInstance();
    assert.ok(events.includes('closePrefs'));

    events.length = 0;
    wm._instances.set('i2', {instanceId: 'i2', actor: null, host: null});
    wm._removeActor('i2');
    assert.ok(events.includes('closePrefsFor:i2'));
    assert.equal(wm._instances.has('i2'), false);

    // 5c. _teardownSurface prunes add & grid-toggle button entries from _instances
    wm._instances.set('__ding-add-button-3', {_isAddButton: true, actor: {}});
    wm._instances.set('__ding-widget-grid-toggle-button-3', {_isGridToggleButton: true, actor: {}});
    wm._teardownSurface({monitorIndex: 3, addButton: null, gridToggleButton: null});
    assert.equal(wm._instances.has('__ding-add-button-3'), false);
    assert.equal(wm._instances.has('__ding-widget-grid-toggle-button-3'), false);

    // 5d. createInstanceForWidget removes newly created instance when _ensureInstanceActor returns false
    wm._preferences = {showDesktopWidgets: true};
    wm._widgetRegistry = {
        getDescriptor: () => Promise.resolve({kind: 'html', defaultWidth: 100, defaultHeight: 100, defaultConfig: {}}),
    };
    wm._surfaces = new Map([[0, {grid: {normalizedWidth: 1000, normalizedHeight: 1000}}]]);
    wm._createInstance = () => {
        const created = {instanceId: 'orphan-1', widgetId: 'w1', hasBackend: false};
        wm._instances.set('orphan-1', created);
        return created;
    };
    wm._ensureInstanceActor = () => Promise.resolve(false);
    const res = await wm.createInstanceForWidget('w1', {monitorIndex: 0});
    assert.equal(res, null);
    assert.equal(wm._instances.has('orphan-1'), false);

    // 5e. downloadLatestWidgets in-flight lock + null cancellable
    wm._downloadInFlight = false;
    let releaseDownload;
    wm._downloadLatestWidgetsInner = () => new Promise(r => {
        releaseDownload = () => r(true);
    });
    const d1 = wm.downloadLatestWidgets();
    const d2 = await wm.downloadLatestWidgets();
    assert.equal(d2, false, 'concurrent downloadLatestWidgets must be rejected');
    releaseDownload();
    assert.equal(await d1, true);
    assert.equal(wm._downloadInFlight, false);

    // 5f. _askBackendConsent displays cwd and custom env (excluding DING_WIDGET_ID/DING_INSTANCE_ID)
    let capturedBody = '';
    wm.getSurfaceWindow = () => null;
    wm._getConsentCancellable = () => ({is_cancelled: () => false});
    wm._asyncAskYesNo = (_heading, body) => {
        capturedBody = body;
        return Promise.resolve(true);
    };
    await wm._askBackendConsent(
        {instanceId: 'i1', widgetId: 'w1', monitorIndex: 0},
        {
            argv: ['/usr/bin/gjs', '-m', 'backend.js'],
            cwd: '/home/user/widgets/w1',
            env: {
                DING_WIDGET_ID: 'w1',
                DING_INSTANCE_ID: 'i1',
                CUSTOM_API: 'https://api.example',
                EMPTY_VAR: '',
            },
        }
    );
    assert.match(capturedBody, /\/home\/user\/widgets\/w1/);
    assert.match(capturedBody, /CUSTOM_API=https:\/\/api\.example/);
    assert.equal(capturedBody.includes('DING_WIDGET_ID'), false);
    assert.equal(capturedBody.includes('EMPTY_VAR'), false);

    // 5g. ensureBackendConsent rejects TOCTOU drift during dialog
    let fpCall = 0;
    const instDrift = {
        instanceId: 'drift-1',
        widgetId: 'w1',
        monitorIndex: 0,
        backendConsent: null,
        backendConsentFingerprint: null,
    };
    wm._instances.set('drift-1', instDrift);
    wm._widgetRegistry = {
        getDescriptor: () => Promise.resolve({id: 'w1', backend: {command: 'gjs', args: ['-m', 'b.js']}}),
        normalizeBackendSpec: () => ({argv: ['/usr/bin/gjs', '-m', 'b.js'], cwd: '/w1', env: {}}),
        computeBackendFingerprint: () => Promise.resolve(++fpCall === 1 ? 'fp-before' : 'fp-after-tamper'),
    };
    wm._askBackendConsent = () => Promise.resolve(true);
    const allowed = await wm.ensureBackendConsent(instDrift);
    assert.equal(allowed, false, 'drifted backend during consent must be rejected');
    assert.equal(instDrift.backendConsent, null, 'consent must not be persisted on drift');
});

// ---------------------------------------------------------------------------
// 6. PinnedWindowManager & WidgetWindow fixes
// ---------------------------------------------------------------------------

test('PinnedWindowManager matches GtkWindow via WidgetWindow.window and WidgetWindow cleans up cleanly', () => {
    const PinnedWindowManager = loadEsmClass('app/pinnedWindowManager.js', 'PinnedWindowManager', {
        WidgetWindow: class {},
    });
    const WidgetWindow = loadEsmClass('app/widgetWindow.js', 'WidgetWindow', {
        Gdk: {Display: {get_default: () => null}},
        Graphene: {},
        Gtk: {
            Align: {CENTER: 0},
            Button: class {
                constructor() {
                    this.classes = new Set();
                    this.name = '';
                    this.tooltip = '';
                    this.child = null;
                    this.controllers = [];
                }

                set_name(n) {
                    this.name = n;
                }

                set_child(c) {
                    this.child = c;
                }

                set_tooltip_text(t) {
                    this.tooltip = t;
                }

                add_css_class(c) {
                    this.classes.add(c);
                }

                remove_css_class(c) {
                    this.classes.delete(c);
                }

                connect() {}
                add_controller(c) {
                    this.controllers.push(c);
                }

                get_prev_sibling() {
                    return this._prev ?? null;
                }
            },
            Image: {new_from_icon_name: name => ({iconName: name})},
            GestureClick: class {
                connect() {}
            },
        },
        _: s => s,
    });

    // getInstanceIdForWindow matches the underlying Gtk.Window
    const fakeGtkWin = {tag: 'gtk-win'};
    const ww = Object.create(WidgetWindow.prototype);
    ww._window = fakeGtkWin;
    assert.equal(ww.window, fakeGtkWin);

    const pwm = new PinnedWindowManager();
    pwm._windows.set('inst-abc', ww);
    assert.equal(pwm.getInstanceIdForWindow(fakeGtkWin), 'inst-abc');
    assert.equal(pwm.getInstanceIdForWindow(ww), 'inst-abc');
    assert.equal(pwm.getInstanceIdForWindow({other: true}), null);

    // _beginWindowMoveFromPoint returns false cleanly on null native/seat
    ww._overlay = {get_native: () => null};
    assert.equal(ww._beginWindowMoveFromPoint({}), false);

    // _rebuildControlsStrip updates buttons in place instead of recreating
    const boxChildren = [];
    const specs = [
        {id: 'pin', cssName: 'ding-widget-pin-button', iconName: 'pin', tooltip: 'Pin widget', classes: []},
        {id: 'close', cssName: 'ding-widget-close-button', iconName: 'close', tooltip: 'Close', classes: []},
    ];
    ww._instanceId = 'inst-abc';
    ww._widgetManager = {
        getHostActionSpecsForInstance: () => specs,
        updatePinnedHostChromeVisible: () => {},
    };
    ww._overlayButtons = new Map();
    ww._overlayButtonMeta = new Map();
    ww._controlsBox = {
        append(child) {
            child._prev = boxChildren.at(-1) ?? null;
            boxChildren.push(child);
        },
        remove(child) {
            const idx = boxChildren.indexOf(child);
            if (idx >= 0)
                boxChildren.splice(idx, 1);
        },
        reorder_child_after() {},
    };
    ww._rebuildControlsStrip();
    const firstPinBtn = ww._overlayButtons.get('pin');
    const firstCloseBtn = ww._overlayButtons.get('close');

    // Update tooltip + classes on pin; buttons must be reused in place!
    specs[0].tooltip = 'Unpin widget';
    specs[0].classes = ['pinned'];
    ww._rebuildControlsStrip();
    assert.equal(ww._overlayButtons.get('pin'), firstPinBtn);
    assert.equal(ww._overlayButtons.get('close'), firstCloseBtn);
    assert.equal(firstPinBtn.tooltip, 'Unpin widget');
    assert.equal(firstPinBtn.classes.has('pinned'), true);

    // destroy() updates chrome visibility and destroys controls strip BEFORE window.destroy()
    const destroyOrder = [];
    ww._destroyed = false;
    ww._widgetManager = {
        updatePinnedHostChromeVisible(id, visible) {
            destroyOrder.push(`chrome:${id}:${visible}`);
        },
    };
    ww.detachActor = () => destroyOrder.push('detachActor');
    ww._disconnectSignals = () => destroyOrder.push('disconnectSignals');
    ww._controlsBar = {
        get_parent: () => ww._overlay,
        unparent: () => destroyOrder.push('unparentControls'),
    };
    ww._overlay = {
        remove_overlay: () => destroyOrder.push('removeControls'),
    };
    ww._window = {
        destroy: () => destroyOrder.push('windowDestroy'),
    };
    ww.destroy();
    assert.ok(destroyOrder.indexOf('chrome:inst-abc:false') < destroyOrder.indexOf('windowDestroy'));
    assert.ok(destroyOrder.indexOf('removeControls') < destroyOrder.indexOf('windowDestroy'));
});

// ---------------------------------------------------------------------------
// 7. HtmlWidgetHost & HtmlWidgetHostWithBackend source/behavior checks
// ---------------------------------------------------------------------------

test('HtmlWidgetHost uses GLib.SOURCE_* and HtmlWidgetHostWithBackend uses async DBus & fails pending on writer error', async () => {
    const hostSrc = readRepoFile('app/htmlWidgetHost.js');
    assert.equal(hostSrc.includes('GObject.SOURCE_CONTINUE'), false);
    assert.equal(hostSrc.includes('GObject.SOURCE_REMOVE'), false);
    assert.match(hostSrc, /GLib\.SOURCE_CONTINUE/);
    assert.match(hostSrc, /GLib\.SOURCE_REMOVE/);

    const backendHostSrc = readRepoFile('app/htmlWidgetHostWithBackend.js');
    assert.equal(backendHostSrc.includes('bus_get_sync'), false);
    assert.equal(backendHostSrc.includes('call_sync'), false);
    assert.match(backendHostSrc, /Gio\.DBus\.session\.call\(/);

    const HtmlWidgetHostWithBackend = loadEsmClass(
        'app/htmlWidgetHostWithBackend.js',
        'HtmlWidgetHostWithBackend',
        {
            Gio: {IOErrorEnum: {CANCELLED: 19}},
            GLib: {
                PRIORITY_DEFAULT: 0,
                Bytes: class {
                    constructor(arr) {
                        this._arr = arr;
                    }
                },
            },
            HtmlWidgetHost: class {
                constructor() {
                    this._destroyed = false;
                }
            },
            console: {log() {}, warn() {}, error() {}},
        }
    );

    const host = Object.create(HtmlWidgetHostWithBackend.prototype);
    host._destroyed = false;
    host._instanceId = 'inst-w';
    const failedMessages = [];
    host._backendPending = new Map([
        [1, {requestId: 99, target: {postMessage: m => failedMessages.push(m)}}],
    ]);
    host._pendingBackendRequests = [];
    const writer = {
        stream: {
            write_bytes_async: () => Promise.reject(new Error('EPIPE')),
            close() {},
        },
        queue: [new Uint8Array([1, 2, 3])],
        queuedBytes: 3,
        writing: false,
        closed: false,
    };
    host._backendWriter = writer;
    await host._pumpBackendWriter(writer);
    assert.equal(host._backendPending.size, 0);
    assert.equal(failedMessages.length, 1);
    assert.equal(failedMessages[0].ok, false);
    assert.equal(failedMessages[0].error.code, 'E_BACKEND_WRITE');

    // _pumpBackendWriter shifts the active chunk before awaiting write_bytes_async,
    // so destroy() queuing {type: 'shutdown'} during an in-flight write does not lose it.
    let resolveFirstWrite;
    const writtenPayloads = [];
    const decoder = new TextDecoder();
    const gracefulHost = Object.create(HtmlWidgetHostWithBackend.prototype);
    gracefulHost._destroyed = false;
    gracefulHost._instanceId = 'inst-grace';
    gracefulHost._encoder = new TextEncoder();
    gracefulHost._backendPending = new Map();
    gracefulHost._pendingBackendRequests = [];
    const activeWriter = {
        stream: {
            write_bytes_async: bytes => {
                const text = decoder.decode(bytes._arr);
                writtenPayloads.push(text);
                if (writtenPayloads.length === 1) {
                    return new Promise(resolve => {
                        resolveFirstWrite = () => resolve(bytes._arr.length);
                    });
                }
                return Promise.resolve(bytes._arr.length);
            },
            close() {},
        },
        queue: [],
        queuedBytes: 0,
        writing: false,
        closed: false,
        closeAfterDrain: false,
    };
    gracefulHost._backendWriter = activeWriter;
    gracefulHost._sendBackend({type: 'request', id: 1, method: 'ping'});
    // First chunk is now in-flight; enqueue shutdown as destroy() does.
    assert.equal(activeWriter.queue.length, 0, 'in-flight chunk must already be shifted off queue');
    gracefulHost._sendBackend({type: 'shutdown'});
    assert.equal(activeWriter.queue.length, 1, 'shutdown message must remain queued behind in-flight write');
    resolveFirstWrite();
    await new Promise(resolve => setImmediate(resolve));
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(
        writtenPayloads.map(p => JSON.parse(p.trim()).type),
        ['request', 'shutdown'],
        'shutdown message must be delivered after in-flight write completes'
    );

    // Scope unit name includes backendPid so restarted backends do not collide.
    assert.match(
        backendHostSrc,
        /`app-\$\{appID\}-backend-\$\{safeWidgetId\}-\$\{safeInstPrefix\}-\$\{backendPid\}\.scope`/,
        'systemd scope name must include backendPid'
    );
});

// ---------------------------------------------------------------------------
// 8. GJS integration tests:
//    - DingRoundedClip radius & vfunc_dispose
//    - _asyncAskYesNo Gio.Cancellable no self-deadlock
//    - WidgetRegistry cwd/env/symlink/reload-race
//    - WebUtils decodeEntities, downloadBytes cap, extractTarGzArchive symlink rejection
//    - MediaBackend SSRF/file:// art/CanControl/getSnapshot/_rawArtUrl
//    - BackendApp non-blocking dispatch
// ---------------------------------------------------------------------------

test('GJS runtime fixes: DingRoundedClip, Cancellable deadlock, WidgetRegistry, WebUtils, MediaBackend, BackendApp', async t => {
    if (!hasGjs()) {
        t.skip('GJS is not installed');
        return;
    }

    // Spin up a tiny local HTTP server for testing downloadBytes byte cap
    const server = http.createServer((req, res) => {
        if (req.url === '/small') {
            res.writeHead(200, {'Content-Type': 'application/octet-stream'});
            res.end(Buffer.alloc(128, 65));
        } else if (req.url === '/large') {
            res.writeHead(200, {'Content-Type': 'application/octet-stream'});
            res.end(Buffer.alloc(4096, 66));
        } else {
            res.writeHead(404);
            res.end('not found');
        }
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const {port} = server.address();

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ding-gjs-suite-'));
    try {
        // Prepare test files & tarballs
        const widgetDir = path.join(tmpDir, 'widget');
        const outsideDir = path.join(tmpDir, 'outside');
        fs.mkdirSync(widgetDir, {recursive: true});
        fs.mkdirSync(outsideDir, {recursive: true});
        fs.writeFileSync(path.join(widgetDir, 'backend.js'), 'export const ok = 1;\n');
        fs.writeFileSync(path.join(outsideDir, 'evil.js'), 'export const evil = 1;\n');
        fs.symlinkSync(path.join(outsideDir, 'evil.js'), path.join(widgetDir, 'linked.js'));
        fs.symlinkSync(outsideDir, path.join(widgetDir, 'linkeddir'));

        // Valid minimal PNG file + extensionless PNG + fake .png text file + invalid SVG + symlink PNG
        const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
        const pngPath = path.join(tmpDir, 'cover.png');
        fs.writeFileSync(pngPath, pngBytes);
        const noExtPngPath = path.join(tmpDir, 'chrome_art_tmp');
        fs.writeFileSync(noExtPngPath, pngBytes);
        const fakePngPath = path.join(tmpDir, 'fake.png');
        fs.writeFileSync(fakePngPath, '<html>not an image</html>');
        const svgPath = path.join(tmpDir, 'cover.svg');
        fs.writeFileSync(svgPath, '<svg xmlns="http://www.w3.org/2000/svg"></svg>');
        const symPngPath = path.join(tmpDir, 'symcover.png');
        fs.symlinkSync(pngPath, symPngPath);

        // Tarball with a symlink inside
        const tarSrc = path.join(tmpDir, 'tar-src');
        fs.mkdirSync(path.join(tarSrc, 'widgets'), {recursive: true});
        fs.symlinkSync('/etc/passwd', path.join(tarSrc, 'widgets', 'badlink'));
        const badTar = path.join(tmpDir, 'bad.tar.gz');
        const tarRes = spawnSync('tar', ['-czf', badTar, '-C', tarSrc, 'widgets']);
        assert.equal(tarRes.status, 0);

        const gjsCode = `
import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import {WidgetRegistry} from 'file://${path.join(ROOT, 'app/widgetRegistry.js')}';
import * as WebUtils from 'file://${path.join(ROOT, 'app/utils/webutils.js')}';

const [tmpDir, portStr, badTarPath, pngPath, svgPath, symPngPath] = ARGV;
const assert = (cond, msg) => { if (!cond) throw new Error(msg); };

// 1. WidgetRegistry confinement, env blocklist, DING_* precedence, symlink rejection
const registry = Object.create(WidgetRegistry.prototype);
const dirFile = Gio.File.new_for_path(GLib.build_filenamev([tmpDir, 'widget']));
const inst = {widgetId: 'real-widget', instanceId: 'real-inst'};

const goodDesc = {
    id: 'w1',
    dir: dirFile,
    backend: {
        command: 'gjs',
        args: ['-m', 'backend.js'],
        env: {
            LD_PRELOAD: '/tmp/evil.so',
            PYTHONPATH: '/tmp/py',
            PATH: '/tmp/bin',
            NODE_OPTIONS: '--require=/tmp/x',
            DING_WIDGET_ID: 'spoofed',
            DING_INSTANCE_ID: 'spoofed-inst',
            SAFE_VAR: 'hello',
        },
    },
};
const spec = registry.normalizeBackendSpec(goodDesc, inst);
assert(spec !== null, 'valid backend spec must resolve');
assert(spec.env.LD_PRELOAD === undefined, 'LD_PRELOAD must be blocked');
assert(spec.env.PYTHONPATH === undefined, 'PYTHONPATH must be blocked');
assert(spec.env.PATH === undefined, 'PATH must be blocked');
assert(spec.env.NODE_OPTIONS === undefined, 'NODE_OPTIONS must be blocked');
assert(spec.env.DING_WIDGET_ID === 'real-widget', 'DING_WIDGET_ID must not be overridable');
assert(spec.env.DING_INSTANCE_ID === 'real-inst', 'DING_INSTANCE_ID must not be overridable');
assert(spec.env.SAFE_VAR === 'hello', 'safe custom env must remain');

// Confine cwd
assert(registry.normalizeBackendSpec({...goodDesc, backend: {command: 'gjs', args: ['-m', 'backend.js'], cwd: '../outside'}}, inst) === null, 'escaping cwd must be rejected');
assert(registry.normalizeBackendSpec({...goodDesc, backend: {command: 'gjs', args: ['-m', 'backend.js'], cwd: '/tmp'}}, inst) === null, 'absolute cwd must be rejected');
assert(registry.normalizeBackendSpec({...goodDesc, backend: {command: 'gjs', args: ['-m', 'backend.js'], cwd: 'linkeddir'}}, inst) === null, 'symlink cwd must be rejected');

// Reject escaping / symlinked entry scripts
assert(registry.normalizeBackendSpec({...goodDesc, backend: {command: 'gjs', args: ['-m', '../outside/evil.js']}}, inst) === null, 'escaping entry script must be rejected');
assert(registry.normalizeBackendSpec({...goodDesc, backend: {command: 'gjs', args: ['-m', '/tmp/evil.js']}}, inst) === null, 'absolute entry script must be rejected');
assert(registry.normalizeBackendSpec({...goodDesc, backend: {command: 'gjs', args: ['-m', 'linked.js']}}, inst) === null, 'symlink entry script must be rejected');
assert(registry.normalizeBackendSpec({...goodDesc, backend: {command: 'gjs', args: ['-m', 'linkeddir/evil.js']}}, inst) === null, 'symlink parent dir entry script must be rejected');
assert(await registry.computeBackendFingerprint({...goodDesc, backend: {command: 'gjs', args: ['-m', 'linked.js']}}) === null, 'fingerprint must reject symlink entry script');
const dotFp = await registry.computeBackendFingerprint({...goodDesc, backend: {command: 'gjs', args: ['.', 'backend.js']}});
assert(typeof dotFp === 'string' && dotFp.length === 64, 'fingerprint must allow widget-root "." argument');
const dotSlashFp = await registry.computeBackendFingerprint({...goodDesc, backend: {command: 'gjs', args: ['./', 'backend.js']}});
assert(typeof dotSlashFp === 'string' && dotSlashFp.length === 64, 'fingerprint must allow widget-root "./" argument');

// reload() generation race guard
const raceReg = Object.create(WidgetRegistry.prototype);
raceReg._widgets = new Map();
raceReg._loaded = false;
raceReg._loadingPromise = null;
raceReg._generation = 0;
raceReg._userRoot = null;
raceReg._systemRoots = [];
let scanCalls = 0;
let releaseFirstScan = null;
raceReg._scanRootAsync = async (_root, _isUser, outMap) => {
    const n = ++scanCalls;
    if (n === 1) {
        await new Promise(r => { releaseFirstScan = r; });
        outMap.set('stale', {id: 'stale'});
    } else {
        outMap.set('fresh', {id: 'fresh'});
    }
};
raceReg._userRoot = dirFile;
const pFirst = raceReg._ensureLoadedAsync();
raceReg.reload();
const pSecond = raceReg._ensureLoadedAsync();
releaseFirstScan();
await Promise.all([pFirst, pSecond]);
assert(raceReg._widgets.has('fresh') && !raceReg._widgets.has('stale'), 'stale reload scan must not overwrite fresh widgets');

// 2. WebUtils decodeEntities prototype safety + downloadBytes byte cap + symlink archive rejection
const parsedLink = WebUtils.parseHTMLLink('<a href="https://example.com/a?x=1&AMP;y=2">&toString; &constructor; &AMP;</a>');
assert(parsedLink && parsedLink.url === 'https://example.com/a?x=1&y=2', 'uppercase &AMP; must decode');
assert(parsedLink.title === '&toString; &constructor; &', 'prototype entity names must not resolve to Object.prototype');

const smallRes = await WebUtils.downloadBytes('http://127.0.0.1:' + portStr + '/small', 10, null, 1024);
assert(smallRes.bytes.get_size() === 128, 'small download within cap must succeed');

let capFailed = false;
try {
    await WebUtils.downloadBytes('http://127.0.0.1:' + portStr + '/large', 10, null, 1024);
} catch (e) {
    capFailed = /maximum size/i.test(e.message);
}
assert(capFailed, 'download exceeding byte cap must throw');

const extractTarget = Gio.File.new_for_path(GLib.build_filenamev([tmpDir, 'extract-bad']));
GLib.mkdir_with_parents(extractTarget.get_path(), 0o755);
let symlinkTarRejected = false;
try {
    await WebUtils.extractTarGzArchive(Gio.File.new_for_path(badTarPath), extractTarget, null);
} catch (e) {
    symlinkTarRejected = /symlink/i.test(e.message);
}
assert(symlinkTarRejected, 'tarball containing symlink must be rejected');

// 3. Gio.Cancellable deferred-close pattern (no g_cancellable_disconnect self-deadlock)
const cancelTest = await new Promise(resolve => {
    const cancellable = new Gio.Cancellable();
    let settled = false;
    let cancelId = 0;
    let closeIdleId = 0;
    const onResponse = () => {
        if (settled) return;
        settled = true;
        if (closeIdleId) { GLib.source_remove(closeIdleId); closeIdleId = 0; }
        const id = cancelId;
        cancelId = 0;
        if (id) cancellable.disconnect(id);
        resolve('closed-cleanly');
    };
    const id = cancellable.connect(() => {
        cancelId = 0;
        closeIdleId = GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
            closeIdleId = 0;
            onResponse();
            return GLib.SOURCE_REMOVE;
        });
    });
    cancelId = id;
    cancellable.cancel();
});
assert(cancelTest === 'closed-cleanly', 'cancellable callback must not deadlock');

// 4. MediaBackend SSRF / file:// art / CanControl / getSnapshot / _rawArtUrl
const mediaSrc = new TextDecoder().decode(GLib.file_get_contents('./widgets/MediaPlayer_Horizontal/mediaBackend.js')[1]);
assert(!mediaSrc.includes('imports.byteArray'), 'mediaBackend should not use deprecated imports.byteArray');

print('gjs-suite-part1 ok');
`;
        const res = await runGjsModuleAsync(gjsCode, [tmpDir, String(port), badTar, pngPath, svgPath, symPngPath]);
        assert.equal(res.status, 0, `${res.stdout}\n${res.stderr}\n${res.error ?? ''}`);
        assert.match(res.stdout, /gjs-suite-part1 ok/);

        // Separate GJS test for MediaBackend & BackendApp behavior (stripping runBackend call)
        const mediaSource = readRepoFile('widgets/MediaPlayer_Horizontal/mediaBackend.js')
            .replace(/^import \{BackendApp, runBackend\} from '\.\/backEndApp\.js';$/m,
                `import {BackendApp} from 'file://${path.join(ROOT, 'Widget Helpers/backEndApp.js')}';`)
            .replace(/^runBackend\(MediaBackend\);$/m, '');
        const mediaTestPath = path.join(tmpDir, 'media-test.mjs');
        fs.writeFileSync(mediaTestPath, `${mediaSource}
const [pngPath, noExtPngPath, fakePngPath, svgPath, symPngPath] = ARGV;
const assert = (c, m) => { if (!c) throw new Error(m); };

// SSRF host / IP validation
for (const bad of [
    'http://127.0.0.1/a.png',
    'http://localhost/a.png',
    'http://foo.localhost/a.png',
    'http://[::1]/a.png',
    'http://[::ffff:127.0.0.1]/a.png',
    'http://10.0.0.1/a.png',
    'http://172.16.0.1/a.png',
    'http://192.168.1.1/a.png',
    'http://169.254.169.254/latest/meta-data',
    'http://[fc00::1]/a.png',
    'http://[fe80::1]/a.png',
    'ftp://8.8.8.8/a.png',
]) {
    assert(await isSafeRemoteArtUrl(bad) === false, 'SSRF URL must be blocked: ' + bad);
}
assert(await isSafeRemoteArtUrl('https://8.8.8.8/cover.png') === true, 'public IP must be allowed');

const mb = new MediaBackend({});
// file:// art checks (MIME sniffing + extensionless + fake extension) and data: URI validation
const okPng = await mb._getArtUrl('file://' + pngPath);
assert(typeof okPng === 'string' && okPng.startsWith('data:image/png;base64,'), 'valid raster PNG must load');
const okNoExtPng = await mb._getArtUrl('file://' + noExtPngPath);
assert(typeof okNoExtPng === 'string' && okNoExtPng.startsWith('data:image/png;base64,'), 'extensionless raster PNG temp file must load');
assert(await mb._getArtUrl('file://' + fakePngPath) === null, 'non-image file renamed .png must be rejected');
assert(await mb._getArtUrl('file://' + svgPath) === null, 'SVG file:// art must be rejected');
assert(await mb._getArtUrl('file://' + symPngPath) === null, 'symlink file:// art must be rejected');
assert(await mb._getArtUrl('file://' + pngPath + '/..') === null, 'non-canonical file:// art must be rejected');
const okDataPng = await mb._getArtUrl(okPng);
assert(okDataPng === okPng, 'valid raster data:image/png;base64 URI must be accepted');
assert(await mb._getArtUrl('data:image/svg+xml,<svg/>') === null, 'raw SVG data: URI must be rejected');
assert(await mb._getArtUrl('data:image/svg+xml;base64,' + GLib.base64_encode(new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"></svg>'))) === null, 'base64 SVG data: URI must be rejected');
assert(await mb._getArtUrl('data:image/png;base64,' + GLib.base64_encode(new TextEncoder().encode('<html>not-png</html>'))) === null, 'spoofed MIME HTML in data:image/png must be rejected');

// CanControl = false respected & individual property errors isolated & _rawArtUrl stripped
mb._listPlayerCandidates = () => [{name: 'org.mpris.MediaPlayer2.test', status: 'Playing', owner: ':1.1'}];
mb._getPlayerProperty = (_player, _iface, prop) => {
    if (prop === 'Position') throw new Error('no Position');
    if (prop === 'Identity') return 'TestPlayer';
    if (prop === 'Metadata') return {'xesam:title': 'Song', 'xesam:artist': ['Artist'], 'mpris:artUrl': 'file://' + pngPath};
    if (prop === 'CanControl') return false;
    if (prop === 'Volume') return 0.75;
    throw new Error('unexpected prop ' + prop);
};
mb._send = () => {};
const getSnapshotHandler = mb._methods.get('getSnapshot');
const snap = await getSnapshotHandler();
assert(snap.title === 'Song' && snap.artist === 'Artist', 'metadata must survive Position error');
assert(snap.volume === 0.75, 'volume should still be reported');
assert(snap.canControlVolume === false, 'CanControl=false must keep canControlVolume=false');
assert(!('_rawArtUrl' in snap), 'getSnapshot must strip _rawArtUrl');
const volRes = await mb._setPlayerVolume(0.5);
assert(volRes.ok === false && volRes.reason === 'cannot-control', 'setVolume must respect CanControl=false');

// BackendApp non-blocking dispatch: slow request must not block fast request
const responses = [];
mb._send = obj => { if (obj.type === 'response') responses.push(obj); };
let resolveSlow;
mb.registerMethod('slow', () => new Promise(r => { resolveSlow = () => r({which: 'slow'}); }));
mb.registerMethod('fast', () => ({which: 'fast'}));
// Dispatch without awaiting slow
const pSlow = mb._handleMessage({type: 'request', id: 1, method: 'slow', params: {}});
const pFast = mb._handleMessage({type: 'request', id: 2, method: 'fast', params: {}});
await pFast;
assert(responses.length === 1 && responses[0].id === 2, 'fast request must complete while slow request is pending');
resolveSlow();
await pSlow;
assert(responses.length === 2 && responses[1].id === 1, 'slow request completes afterwards');

// BackendApp hello + shutdown ordering: onShutdown must never run before onHello settles,
// and onHello must never run after shutdown starts.
const lifecycleEvents = [];
const shutdownApp = new BackendApp({});
shutdownApp._send = () => {};
shutdownApp.quit = () => lifecycleEvents.push('quit');
let resolveOnHello;
shutdownApp.onHello = async () => {
    lifecycleEvents.push('hello-start');
    await new Promise(r => { resolveOnHello = r; });
    lifecycleEvents.push('hello-end');
};
shutdownApp.onShutdown = async () => {
    lifecycleEvents.push('shutdown');
};
// Case A: shutdown arrives after hello started -> waits for hello before onShutdown
const pHelloA = shutdownApp._handleMessage({type: 'hello', instanceId: 'i1', widgetId: 'w1'});
await Promise.resolve();
await shutdownApp._handleMessage({type: 'shutdown'});
assert(!lifecycleEvents.includes('shutdown'), 'onShutdown must wait for in-flight onHello');
resolveOnHello();
await pHelloA;
await new Promise(r => GLib.idle_add(GLib.PRIORITY_DEFAULT, () => { r(); return GLib.SOURCE_REMOVE; }));
assert(
    lifecycleEvents.indexOf('hello-end') < lifecycleEvents.indexOf('shutdown'),
    'onHello must finish before onShutdown: ' + JSON.stringify(lifecycleEvents)
);

// Case B: back-to-back hello then synchronous shutdown before microtask -> onHello skipped
const skippedEvents = [];
const fastShutdownApp = new BackendApp({});
fastShutdownApp._send = () => {};
fastShutdownApp.quit = () => skippedEvents.push('quit');
fastShutdownApp.onHello = async () => { skippedEvents.push('hello'); };
fastShutdownApp.onHostEvent = async () => { skippedEvents.push('event'); };
fastShutdownApp.onShutdown = async () => { skippedEvents.push('shutdown'); };
const pHelloB = fastShutdownApp._handleMessage({type: 'hello', instanceId: 'i2', widgetId: 'w2'});
const pShutB = fastShutdownApp._handleMessage({type: 'shutdown'});
const pEventB = fastShutdownApp._handleMessage({type: 'event', name: 'x', payload: {}});
await Promise.all([pHelloB, pShutB, pEventB]);
await new Promise(r => GLib.idle_add(GLib.PRIORITY_DEFAULT, () => { r(); return GLib.SOURCE_REMOVE; }));
assert(!skippedEvents.includes('hello'), 'onHello must not start after immediate shutdown: ' + JSON.stringify(skippedEvents));
assert(!skippedEvents.includes('event'), 'onHostEvent must not run during shutdown');
assert(skippedEvents.includes('shutdown'), 'onShutdown must run');

print('media-and-backend-app ok');
`, 'utf8');
        const mediaRes = spawnSync('gjs', ['-m', mediaTestPath, pngPath, noExtPngPath, fakePngPath, svgPath, symPngPath], {
            cwd: ROOT,
            encoding: 'utf8',
            timeout: 30000,
        });
        assert.equal(mediaRes.status, 0, `${mediaRes.stdout}\n${mediaRes.stderr}`);
        assert.match(mediaRes.stdout, /media-and-backend-app ok/);
    } finally {
        server.close();
        fs.rmSync(tmpDir, {recursive: true, force: true});
    }
});

// ---------------------------------------------------------------------------
// 9. DingRoundedClip radius preservation & vfunc_dispose (GJS)
// ---------------------------------------------------------------------------

test('DingRoundedClip preserves constructor radius and unparents child on dispose', async t => {
    if (!hasGjs()) {
        t.skip('GJS is not installed');
        return;
    }
    const res = await runGjsModuleAsync(`
import Gtk from 'gi://Gtk?version=4.0';
import {DingRoundedClip} from 'file://${path.join(ROOT, 'app/htmlWidgetHost.js')}';

const assert = (c, m) => { if (!c) throw new Error(m); };
try {
    Gtk.init();
} catch (_e) {
    print('SKIP_NO_DISPLAY');
    imports.system.exit(0);
}

const c8 = new DingRoundedClip({radius: 8});
assert(c8.radius === 8, 'radius: 8 must not be clobbered, got ' + c8.radius);
const c0 = new DingRoundedClip({radius: 0});
assert(c0.radius === 0, 'radius: 0 must not be clobbered, got ' + c0.radius);
const cDef = new DingRoundedClip();
assert(cDef.radius === 12, 'default radius must be 12, got ' + cDef.radius);

const child = new Gtk.Box();
c8.set_child(child);
assert(child.get_parent() === c8, 'child must be parented');
c8.run_dispose();
assert(child.get_parent() === null, 'vfunc_dispose must unparent child');
print('ding-rounded-clip ok');
`);
    if (res.stdout.includes('SKIP_NO_DISPLAY')) {
        t.skip('No display available for Gtk.init()');
        return;
    }
    assert.equal(res.status, 0, `${res.stdout}\n${res.stderr}`);
    assert.match(res.stdout, /ding-rounded-clip ok/);
});

// ---------------------------------------------------------------------------
// 10. Bundled widget JS unit tests:
//     Today, MediaPlayer, Sticky_Note, Weather, Metrics, and all 5 prefs pages
// ---------------------------------------------------------------------------

test('Today calendar.js sanitizes calendarColor and stops continuous writes', () => {
    const src = readRepoFile('widgets/Today/calendar.js')
        .replace(/^import .*;\n/gm, '')
        .replace(/^export\s+class\s+/gm, 'class ')
        .replace(/new CalendarWidget\([\s\S]*?\);/, '');
    const CalendarWidget = vm.runInNewContext(`${src}\nCalendarWidget`, {
        DingClient: class {},
        window: {addEventListener() {}, removeEventListener() {}},
        document: {
            getElementById: () => null,
            documentElement: {style: {setProperty() {}}},
        },
        setInterval: () => 1,
        clearInterval() {},
        setTimeout,
        clearTimeout,
    });
    // Avoid side effect of top-level instantiation; inspect prototype methods directly
    const w = Object.create(CalendarWidget.prototype);
    assert.equal(w._normalizeHex('#abc'), '#aabbcc');
    assert.equal(w._normalizeHex('#123456'), '#123456');
    assert.equal(w._normalizeHex('red" onclick="alert(1)'), null);
    assert.equal(w._normalizeHex('red; background:url(javascript:1)'), null);

    const allDayHtml = w._renderAllDay([{
        summary: '<b>Test</b>',
        calendarColor: 'red" onmouseover="evil()',
    }]);
    assert.equal(allDayHtml.includes('onmouseover'), false);
    assert.match(allDayHtml, /background:#888888/);
    assert.match(allDayHtml, /&lt;b&gt;Test&lt;\/b&gt;/);

    const timedHtml = w._renderTimed([{
        summary: 'Meeting',
        allDay: false,
        startUnix: 1000,
        endUnix: 2000,
        calendarColor: '#fff; --x: url(evil)',
    }], 500, {startUnix: 1000});
    assert.equal(timedHtml.includes('url(evil)'), false);
    assert.match(timedHtml, /--cal-color:#888888/);

    // Persist key excludes nowUnix so minute ticks do not trigger writes
    const k1 = w._buildCachePersistKey({
        snapshot: {nowUnix: 100, dayStartUnix: 0, dayEndUnix: 86400, allday: [], timed: []},
    });
    const k2 = w._buildCachePersistKey({
        snapshot: {nowUnix: 9999, dayStartUnix: 0, dayEndUnix: 86400, allday: [], timed: []},
    });
    assert.equal(k1, k2, 'nowUnix must not change calendar persist key');

    // _applySnapshot with fromCache must NOT schedule persist
    let persisted = false;
    w._render = () => {};
    w._schedulePersist = () => {
        persisted = true;
    };
    w._applySnapshot({dayStartUnix: 0, dayEndUnix: 86400, allday: [], timed: []}, {persist: false, fromCache: true});
    assert.equal(persisted, false);
});

test('Today calendarBackend.js diffs all events and fields including summary/location/color/dayStartUnix', () => {
    const CalendarBackend = loadEsmClass('widgets/Today/calendarBackend.js', 'CalendarBackend', {
        GLib: {},
        GObject: {registerClass: cls => cls},
        EDataServer: {SOURCE_EXTENSION_CALENDAR: 'Calendar'},
        ECal: {},
        ICal: {},
        BackendApp: class {},
        runBackend: () => {},
    });
    const b = Object.create(CalendarBackend.prototype);
    const makeEvents = count => Array.from({length: count}, (_, i) => ({
        id: `e${i}`,
        startUnix: 100 + i,
        endUnix: 200 + i,
        summary: `Event ${i}`,
        location: `Room ${i}`,
        calendarColor: '#112233',
        allDay: false,
    }));
    const base = {nowUnix: 1000, dayStartUnix: 0, dayEndUnix: 86400, allday: [], timed: makeEvents(8)};
    const same = {nowUnix: 2000, dayStartUnix: 0, dayEndUnix: 86400, allday: [], timed: makeEvents(8)};
    assert.equal(b._snapshotsEqual(base, same), true);

    // Change 8th event (index 7, beyond old cap of 6)
    const diffSummary = {...same, timed: makeEvents(8)};
    diffSummary.timed[7].summary = 'Renamed';
    assert.equal(b._snapshotsEqual(base, diffSummary), false);

    const diffLoc = {...same, timed: makeEvents(8)};
    diffLoc.timed[7].location = 'New Room';
    assert.equal(b._snapshotsEqual(base, diffLoc), false);

    const diffColor = {...same, timed: makeEvents(8)};
    diffColor.timed[7].calendarColor = '#ff0000';
    assert.equal(b._snapshotsEqual(base, diffColor), false);

    const diffDay = {...same, dayStartUnix: 86400, dayEndUnix: 172800};
    assert.equal(b._snapshotsEqual(base, diffDay), false);
});

test('MediaPlayer mediaPlayer.js excludes ts from equality and stops persisting artUrl', async () => {
    for (const relPath of [
        'widgets/MediaPlayer_Horizontal/mediaPlayer.js',
        'widgets/MediaPlayer_Vertical/mediaPlayer.js',
    ]) {
        const src = readRepoFile(relPath).replace(/new MediaPlayerWidget\([\s\S]*?\);/, '');
        const MediaPlayerWidget = vm.runInNewContext(
            `${src.replace(/^import .*;\n/gm, '')}\nMediaPlayerWidget`,
            {
                DingClient: class {},
                window: {addEventListener() {}},
                document: {getElementById: () => null},
                requestAnimationFrame: () => {},
            }
        );
        const w = Object.create(MediaPlayerWidget.prototype);
        w._lastSnapshot = {
            player: 'org.mpris.MediaPlayer2.p',
            identity: 'Player',
            title: 'Track',
            artist: 'Artist',
            length: 100_000_000,
            position: 10_000_000,
            volume: 0.5,
            canControlVolume: true,
            artId: 'art-1',
            playbackStatus: 'Paused',
            ts: 1000,
        };
        w._currentArtUrl = 'data:image/png;base64,HUGEBASE64';

        const cache1 = w._buildMediaCache();
        assert.equal('artUrl' in cache1, false, `${relPath} must not persist artUrl`);
        const cache2 = {
            ...cache1,
            snapshot: {...cache1.snapshot, ts: 999999},
        };
        assert.equal(w._mediaCacheEquals(cache1, cache2), true, `${relPath} must ignore ts in equality`);

        // Non-string getArt response (e.g. {}) must resolve to null, not "[object Object]".
        const coverImg = {hidden: false, src: '', getAttribute: () => ''};
        const coverFallback = {hidden: true};
        w._ui = {cover: {}, coverImg, coverFallback};
        w._currentArtId = null;
        w._currentArtUrl = null;
        w._client = {backendRequest: () => Promise.resolve({})};
        // eslint-disable-next-line no-await-in-loop
        await w._loadCover('art-obj');
        assert.equal(w._currentArtUrl, null, `${relPath} must normalize non-string artUrl to null`);
        assert.equal(coverImg.src, '', `${relPath} must not set img.src to "[object Object]"`);
        assert.equal(coverImg.hidden, true);
        assert.equal(coverFallback.hidden, false);
    }
});

test('Sticky Note sanitizes dangerous HTML and restricts links to http/https', () => {
    const src = readRepoFile('widgets/Sticky_Note/stickyNote.js')
        .replace(/^import .*;\n/gm, '')
        .replace(/window\.addEventListener\('DOMContentLoaded'[\s\S]*$/, '');
    const StickyNoteWidget = vm.runInNewContext(`${src}\nStickyNoteWidget`, {
        DingClient: class {},
        URL,
    });
    const sn = Object.create(StickyNoteWidget.prototype);

    assert.equal(sn._sanitizeLinkUrl('https://example.com/a'), 'https://example.com/a');
    assert.equal(sn._sanitizeLinkUrl('http://example.com'), 'http://example.com/');
    assert.equal(sn._sanitizeLinkUrl('javascript:alert(1)'), null);
    assert.equal(sn._sanitizeLinkUrl('file:///etc/passwd'), null);
    assert.equal(sn._sanitizeLinkUrl('data:text/html,<script>1</script>'), null);

    assert.equal(sn._sanitizeStyleAttr('text-align: center; background: url(https://evil)', 'p'), '');
    assert.equal(sn._sanitizeStyleAttr('text-align: center; color: red; font-weight: bold', 'p'), 'text-align: center; font-weight: bold');
    assert.equal(sn._sanitizeStyleAttr('text-decoration: underline line-through', 'span'), 'text-decoration: underline line-through');
    assert.equal(sn._sanitizeStyleAttr('width: expression(alert(1))', 'div'), '');

    // Verify _sanitizeNodeInto strips scripts, iframes, on* attrs, bad links, and preserves safe tags/classes
    const makeEl = (tagName, attrs = {}, children = [], classes = []) => ({
        nodeType: 1,
        tagName: tagName.toUpperCase(),
        childNodes: children,
        classList: {
            _set: new Set(classes),
            contains(c) {
                return this._set.has(c);
            },
            add(c) {
                this._set.add(c);
            },
        },
        _attrs: {...attrs},
        getAttribute(k) {
            return Object.hasOwn(this._attrs, k) ? this._attrs[k] : null;
        },
        setAttribute(k, v) {
            this._attrs[k] = v;
        },
        appendChild(c) {
            this.childNodes.push(c);
        },
    });
    const makeText = val => ({nodeType: 3, nodeValue: val});
    const ownerDoc = {
        createElement: tag => makeEl(tag),
        createTextNode: val => makeText(val),
    };
    const out = makeEl('div');
    const badTree = makeEl('div', {onclick: 'alert(1)', style: 'text-align: right; color: blue'}, [
        makeEl('script', {}, [makeText('evil()')]),
        makeEl('a', {href: 'javascript:alert(1)'}, [makeText('bad-link')]),
        makeEl('a', {href: 'https://good.example', onclick: 'x()'}, [makeText('good-link')]),
        makeEl('ul', {}, [
            makeEl('li', {}, [makeText('done')], ['checked', 'evil-class']),
        ], ['checklist', 'other-class']),
    ]);
    sn._sanitizeNodeInto(badTree, out, ownerDoc);
    const rootDiv = out.childNodes[0];
    assert.equal(rootDiv.getAttribute('onclick'), null);
    assert.equal(rootDiv.getAttribute('style'), 'text-align: right');
    assert.equal(rootDiv.childNodes.length, 3, 'script must be stripped, bad link unwrapped, good link & ul kept');
    assert.equal(rootDiv.childNodes[0].nodeValue, 'bad-link');
    assert.equal(rootDiv.childNodes[1].tagName, 'A');
    assert.equal(rootDiv.childNodes[1].getAttribute('href'), 'https://good.example/');
    assert.equal(rootDiv.childNodes[1].getAttribute('onclick'), null);
    const ul = rootDiv.childNodes[2];
    assert.deepEqual([...ul.classList._set], ['checklist']);
    assert.deepEqual([...ul.childNodes[0].classList._set], ['checked']);
});

test('Weather weather.js accepts 0 degree latitude and longitude', () => {
    const src = readRepoFile('widgets/Weather_Large/js/weather.js')
        .replace(/^import .*;\n/gm, '')
        .replace(/\(async \(\) => \{[\s\S]*$/, '');
    const _hasValidCoords = vm.runInNewContext(`${src}\n_hasValidCoords`, {});
    assert.equal(_hasValidCoords({lat: 0, lon: 0}), true);
    assert.equal(_hasValidCoords({lat: 0, lon: -0.1}), true);
    assert.equal(_hasValidCoords({lat: 51.5, lon: 0}), true);
    assert.equal(_hasValidCoords({lat: null, lon: 0}), false);
    assert.equal(_hasValidCoords({lat: 0, lon: null}), false);
    assert.equal(_hasValidCoords({lat: '', lon: 0}), false);
    assert.equal(_hasValidCoords(null), false);
});

test('Metrics metricsBackend.js caches failed UPowerGlib init and metrics.js catches setPeriodMs', () => {
    let clientAttempts = 0;
    const MetricsBackendApp = loadEsmClass('widgets/Metrics_Medium/metricsBackend.js', 'MetricsBackendApp', {
        Gio: {File: {new_for_path: () => ({})}},
        GLib: {},
        GTop: {
            glibtop_cpu: class {},
            glibtop_mem: class {},
            glibtop_netload: class {},
        },
        UPowerGlib: {
            Client: class {
                constructor() {
                    clientAttempts++;
                    throw new Error('no upower');
                }
            },
            DeviceState: {},
        },
        GObject: {registerClass: cls => cls},
        BackendApp: class {
            registerMethod() {}
            warn() {}
        },
        runBackend: () => {},
    });
    const app = new MetricsBackendApp();
    app._ensureUpower();
    app._ensureUpower();
    app._sampleBattery();
    assert.equal(clientAttempts, 1, 'UPowerGlib.Client init failure must be cached');

    const metricsSrc = readRepoFile('widgets/Metrics_Medium/metrics.js');
    assert.match(metricsSrc, /backendRequest\('setPeriodMs',\s*\{periodMs\}\)\.catch\(/);
});

test('All 5 prefs pages debounce input saveConfig calls and commit on change', () => {
    const prefsFiles = [
        'widgets/Today/prefs.js',
        'widgets/Metrics_Medium/prefs.js',
        'widgets/MediaPlayer_Horizontal/prefs.js',
        'widgets/Weather_Large/js/prefs.js',
        'widgets/World_Clock_Large_480x240/prefs.js',
    ];
    for (const file of prefsFiles) {
        const src = readRepoFile(file);
        assert.match(src, /setTimeout\(/, `${file} must debounce input saves`);
        assert.match(src, /addEventListener\('change'/, `${file} must commit on change`);
        assert.match(src, /addEventListener\('input'/, `${file} must keep input handler`);
    }
});
