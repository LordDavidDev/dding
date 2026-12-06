/* eslint-disable no-restricted-globals */
/* eslint-disable no-undef */
// Media Player prefs: align styling/behavior with Media Player prefs

(() => {
    'use strict';

    const DEFAULT_CONFIG = {
        textColor: '#ffffff',
        progressColor: '#ffffff',
        bgColor: '#000000',
        bgAlpha: 0.3,
    };

    const textColorPicker = document.getElementById('textColorPicker');
    const progressColorPicker = document.getElementById('progressColorPicker');
    const bgColorPicker = document.getElementById('bgColorPicker');
    const bgOpacity = document.getElementById('bgOpacity');
    const bgOpacityValue = document.getElementById('bgOpacityValue');
    const restoreDefaults = document.getElementById('restoreDefaults');
    const headerTitle = document.getElementById('headerTitle');

    let config = {...DEFAULT_CONFIG};
    let saveTimer = 0;

    function syncUiFromConfig() {
        headerTitle.textContent = 'Media Player';

        const textColor = typeof config.textColor === 'string' ? config.textColor.trim() : DEFAULT_CONFIG.textColor;
        textColorPicker.value = normalizeHexColor(textColor) || DEFAULT_CONFIG.textColor;

        const progressColor = typeof config.progressColor === 'string' ? config.progressColor.trim() : DEFAULT_CONFIG.progressColor;
        progressColorPicker.value = normalizeHexColor(progressColor) || DEFAULT_CONFIG.progressColor;

        const bg = typeof config.bgColor === 'string' ? config.bgColor.trim() : DEFAULT_CONFIG.bgColor;
        bgColorPicker.value = normalizeHexColor(bg) || DEFAULT_CONFIG.bgColor;

        const rawAlpha = Number(config.bgAlpha);
        const alpha = Number.isFinite(rawAlpha) ? clamp(rawAlpha, 0, 1) : DEFAULT_CONFIG.bgAlpha;
        bgOpacity.value = String(alpha);
        bgOpacityValue.textContent = formatOpacity(alpha);
    }

    function pushConfig() {
        if (saveTimer) {
            clearTimeout(saveTimer);
            saveTimer = 0;
        }
        try {
            if (window.ding && typeof window.ding.saveConfig === 'function')
                window.ding.saveConfig(config);
        } catch (e) {
            // ignore
        }
    }

    function schedulePushConfig() {
        if (saveTimer)
            clearTimeout(saveTimer);
        saveTimer = setTimeout(() => {
            saveTimer = 0;
            pushConfig();
        }, 150);
    }

    function flushPendingSave() {
        if (saveTimer)
            pushConfig();
    }

    function updateConfig(patch, {immediate = true} = {}) {
        config = {...config, ...patch};
        if (immediate)
            pushConfig();
        else
            schedulePushConfig();
    }

    function wire() {
        const bindColor = (picker, key) => {
            const apply = immediate => {
                const hex = normalizeHexColor(picker.value);
                if (!hex)
                    return;
                updateConfig({[key]: hex}, {immediate});
            };
            picker.addEventListener('input', () => apply(false));
            picker.addEventListener('change', () => apply(true));
        };

        bindColor(textColorPicker, 'textColor');
        bindColor(progressColorPicker, 'progressColor');
        bindColor(bgColorPicker, 'bgColor');

        const applyOpacity = immediate => {
            const raw = Number(bgOpacity.value);
            const alpha = Number.isFinite(raw) ? clamp(raw, 0, 1) : DEFAULT_CONFIG.bgAlpha;
            bgOpacityValue.textContent = formatOpacity(alpha);
            updateConfig({bgAlpha: alpha}, {immediate});
        };
        bgOpacity.addEventListener('input', () => applyOpacity(false));
        bgOpacity.addEventListener('change', () => applyOpacity(true));

        restoreDefaults.addEventListener('click', () => {
            updateConfig({
                textColor: DEFAULT_CONFIG.textColor,
                progressColor: DEFAULT_CONFIG.progressColor,
                bgColor: DEFAULT_CONFIG.bgColor,
                bgAlpha: DEFAULT_CONFIG.bgAlpha,
            }, {immediate: true});
            syncUiFromConfig();
        });

        window.addEventListener('pagehide', flushPendingSave);
        window.addEventListener('beforeunload', flushPendingSave);
    }

    function normalizeHexColor(value) {
        if (typeof value !== 'string')
            return null;
        const s = value.trim();
        return /^#([0-9a-f]{6})$/i.test(s) ? s.toLowerCase() : null;
    }

    function clamp(n, lo, hi) {
        return Math.max(lo, Math.min(hi, n));
    }

    function formatOpacity(alpha) {
        const pct = Math.round(alpha * 100);
        return `${pct}%`;
    }

    async function init() {
    // Load persisted config if available
        try {
            if (window.ding && typeof window.ding.getConfig === 'function') {
                const cfg = await window.ding.getConfig();
                if (cfg && typeof cfg === 'object')
                    config = {...DEFAULT_CONFIG, ...cfg};
            }
        } catch (e) {}

        syncUiFromConfig();
        wire();

        // Live updates from host
        try {
            if (window.ding && typeof window.ding.onConfigChanged === 'function') {
                window.ding.onConfigChanged(cfg => {
                    if (cfg && typeof cfg === 'object')
                        config = {...DEFAULT_CONFIG, ...cfg};
                    else
                        config = {...DEFAULT_CONFIG};
                    syncUiFromConfig();
                });
            }
        } catch (e) {}
    }

    init();
})();
