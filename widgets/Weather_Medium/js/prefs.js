/* DING: Desktop Icons New Generation for GNOME Shell
 *
 * Gtk4 Port Copyright (C) 2022 - 2026 Sundeep Mediratta (smedius@gmail.com)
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

/* eslint-disable no-restricted-globals */
/* eslint-disable no-undef */
'use strict';
import {DingClient} from '../widgetHelper.js';
import {debounce} from './util.js';
import {geocodeSearch} from './openMeteoClient.js';

/*
 * Weather widget prefs
 * Uses ONLY the injected DING Widget API (window.ding):
 *   - ding.getConfig() / ding.getConfigSync()
 *   - ding.saveConfig(fullConfig)
 *   - ding.onConfigChanged(cb)
 *   - ding.onHostStateChanged(cb)
 */

function _defaults() {
    return {
        location: {label: '', lat: null, lon: null},
        units: 'system',
        refreshMinutes: 30,
        animationsEnabled: false,
        textColor: '#f5f6f8',
        bgColor: '#ffffff',
        bgAlpha: 0,
    };
}

function _isObject(v) {
    return v && typeof v === 'object' && !Array.isArray(v);
}

function _normalize(cfg) {
    const d = _defaults();
    const out = _isObject(cfg) ? {...d, ...cfg} : {...d};

    // Keep stable nested shape
    const loc = _isObject(out.location) ? {...d.location, ...out.location} : {...d.location};
    out.location = loc;

    // Types / bounds
    if (out.units == null)
        out.units = d.units;

    const rm = Number(out.refreshMinutes);
    out.refreshMinutes = Number.isFinite(rm) ? Math.max(1, Math.floor(rm)) : d.refreshMinutes;

    out.animationsEnabled = !!out.animationsEnabled;
    out.textColor = _normalizeHex(out.textColor) || d.textColor;
    out.bgColor = _normalizeHex(out.bgColor) || d.bgColor;
    const ba = Number(out.bgAlpha);
    out.bgAlpha = Number.isFinite(ba) ? Math.max(0, Math.min(0.35, ba)) : d.bgAlpha;

    // Allow lat/lon to be 0; only null/undefined means "not set"
    if (loc.lat === undefined)
        loc.lat = null;
    if (loc.lon === undefined)
        loc.lon = null;
    if (loc.label === undefined)
        loc.label = '';

    return out;
}

function _label(r) {
    const parts = [];
    if (r?.name)
        parts.push(r.name);
    if (r?.admin1)
        parts.push(r.admin1);
    if (r?.country)
        parts.push(r.country);
    return parts.filter(Boolean).join(', ');
}

function _normalizeHex(v) {
    if (typeof v !== 'string')
        return null;
    const s = v.trim();
    return /^#([0-9a-f]{6})$/i.test(s) ? s.toLowerCase() : null;
}

class PrefsApp {
    constructor() {
        this._client = new DingClient({mode: 'prefs'});

        this._cfg = _defaults();
        this._host = {reducedMotion: false};
        this._saveTimer = 0;

        this._initializing = true;   // blocks handlers during programmatic UI writes

        this._els = {
            locInput: document.getElementById('locInput'),
            locResults: document.getElementById('locResults'),
            refresh: document.getElementById('refreshSelect'),
            anim: document.getElementById('animToggle'),
            animHint: document.getElementById('animHint'),
            radios: Array.from(document.querySelectorAll('input[name="units"]')),
            tabs: Array.from(document.querySelectorAll('.prefs-tab')),
            panels: Array.from(document.querySelectorAll('.prefs-panel')),
            textColor: document.getElementById('textColorPicker'),
            bgColor: document.getElementById('bgColorPicker'),
            bgAlpha: document.getElementById('bgAlpha'),
            bgAlphaValue: document.getElementById('bgAlphaValue'),
            restoreDefaults: document.getElementById('restoreDefaults'),
        };
    }

    async init() {
        // Host state (reduced motion, etc.)
        this._client.onHostState(st => {
            this._host = {...this._host, ...st || {}};
            this._applyHostStateToUi();
        });

        // Downward config updates (including initial snapshot)
        this._client.onConfigChanged((cfg /* , meta */) => {
            this._cfg = _normalize(cfg);
            this._applyCfgToUi();
        });

        // Paint defaults quickly; DO NOT push
        this._cfg = _normalize(null);
        this._applyCfgToUi();
        this._applyHostStateToUi();

        // Fetch authoritative config. Some hosts reply via the postMessage path
        // and will also trigger onConfigChanged; we still apply the returned cfg.
        const cfg = await this._client.getConfig();
        if (cfg && typeof cfg === 'object') {
            this._cfg = _normalize(cfg);
            this._applyCfgToUi();
        }

        // Now wire user handlers (so default/apply cannot push)
        this._wire();
        this._setTab('general');

        this._initializing = false;
    }

    _wire() {
        this._els.tabs.forEach(btn => {
            btn.addEventListener('click', () => {
                const tab = btn.getAttribute('data-tab') || 'general';
                this._setTab(tab);
            });
        });

        // Units
        for (const r of this._els.radios) {
            r.addEventListener('change', () => {
                if (this._initializing || !r.checked)
                    return;

                this._cfg.units = r.value;
                this._saveFullConfig();
            });
        }

        // Refresh minutes
        this._els.refresh.addEventListener('change', () => {
            if (this._initializing)
                return;

            const v = Number(this._els.refresh.value);
            this._cfg.refreshMinutes = Number.isFinite(v) ? v : 30;
            this._saveFullConfig();
        });

        // Animations toggle (disabled by reduced motion via host state)
        this._els.anim.addEventListener('change', () => {
            if (this._initializing)
                return;

            this._cfg.animationsEnabled = !!this._els.anim.checked;
            this._saveFullConfig();
        });

        const bindColor = (picker, key) => {
            const apply = immediate => {
                if (this._initializing)
                    return;
                const hex = _normalizeHex(picker.value);
                if (!hex)
                    return;
                this._cfg[key] = hex;
                if (immediate)
                    this._saveFullConfig();
                else
                    this._scheduleSaveFullConfig();
            };
            picker.addEventListener('input', () => apply(false));
            picker.addEventListener('change', () => apply(true));
        };

        bindColor(this._els.textColor, 'textColor');
        bindColor(this._els.bgColor, 'bgColor');

        const applyBgAlpha = immediate => {
            if (this._initializing)
                return;
            const raw = Number(this._els.bgAlpha.value);
            const alpha = Number.isFinite(raw) ? Math.max(0, Math.min(0.35, raw)) : 0;
            this._cfg.bgAlpha = alpha;
            this._els.bgAlphaValue.textContent = `${Math.round(alpha * 100)}%`;
            if (immediate)
                this._saveFullConfig();
            else
                this._scheduleSaveFullConfig();
        };
        this._els.bgAlpha.addEventListener('input', () => applyBgAlpha(false));
        this._els.bgAlpha.addEventListener('change', () => applyBgAlpha(true));

        this._els.restoreDefaults.addEventListener('click', () => {
            if (this._initializing)
                return;
            const d = _defaults();
            this._cfg.textColor = d.textColor;
            this._cfg.bgColor = d.bgColor;
            this._cfg.bgAlpha = d.bgAlpha;
            this._saveFullConfig();
            this._applyCfgToUi();
        });

        const flush = () => this._flushPendingSave();
        window.addEventListener('pagehide', flush);
        window.addEventListener('beforeunload', flush);

        // Location search
        const doSearch = debounce(async () => {
            const q = (this._els.locInput.value || '').trim();
            if (q.length < 2) {
                this._setResults([]);
                return;
            }

            try {
                const raw = await geocodeSearch({query: q, count: 10, language: 'en'});
                const results = (raw?.results || []).map(r => ({
                    label: _label(r),
                    lat: r.latitude,
                    lon: r.longitude,
                }));
                this._setResults(results);
            } catch (e) {
                console.error('[weather-prefs] geocode failed', e);
                this._setResults([]);
            }
        }, 250);

        this._els.locInput.addEventListener('input', doSearch);
        this._els.locInput.addEventListener('focus', doSearch);
    }

    _setTab(tab) {
        for (const btn of this._els.tabs)
            btn.classList.toggle('is-active', btn.getAttribute('data-tab') === tab);

        for (const panel of this._els.panels)
            panel.hidden = panel.getAttribute('data-panel') !== tab;
    }

    _scheduleSaveFullConfig() {
        if (this._saveTimer)
            clearTimeout(this._saveTimer);
        this._saveTimer = setTimeout(() => {
            this._saveTimer = 0;
            this._saveFullConfig();
        }, 150);
    }

    _flushPendingSave() {
        if (this._saveTimer)
            this._saveFullConfig();
    }

    _saveFullConfig() {
        if (this._saveTimer) {
            clearTimeout(this._saveTimer);
            this._saveTimer = 0;
        }

        // Always send a FULL normalized config (host requirement).
        const full = _normalize(this._cfg);
        this._cfg = full;

        // If host enforces reduced motion globally, we do NOT rewrite the user's
        // stored preference here; we only disable the control in UI.
        this._client.setConfig(full).catch(() => {});
    }

    _applyCfgToUi() {
        const prev = this._initializing;
        this._initializing = true;

        const cfg = _normalize(this._cfg);

        this._els.locInput.value = cfg.location?.label || '';

        const units = cfg.units || 'system';
        for (const r of this._els.radios)
            r.checked = r.value === units;

        this._els.refresh.value = String(cfg.refreshMinutes || 30);
        this._els.anim.checked = !!cfg.animationsEnabled;
        this._els.textColor.value = cfg.textColor;
        this._els.bgColor.value = cfg.bgColor;
        this._els.bgAlpha.value = String(cfg.bgAlpha);
        this._els.bgAlphaValue.textContent = `${Math.round(cfg.bgAlpha * 100)}%`;

        this._initializing = prev;
    }

    _applyHostStateToUi() {
        const reduced = !!this._host.reducedMotion;

        this._els.anim.disabled = reduced;
        if (reduced) {
            // UI-only hint; don't mutate cfg or push.
            const prev = this._initializing;
            this._initializing = true;
            this._els.anim.checked = false;
            this._initializing = prev;

            this._els.animHint.textContent = 'Disabled by system reduced motion setting.';
        } else {
            this._els.animHint.textContent = '';
        }
    }

    _setResults(results) {
        const box = this._els.locResults;
        box.innerHTML = '';

        if (!results.length) {
            box.hidden = true;
            return;
        }

        for (const r of results) {
            const row = document.createElement('div');
            row.className = 'prefs-result';
            row.textContent = r.label;

            row.addEventListener('click', () => {
                box.hidden = true;
                box.innerHTML = '';

                // UI update without triggering handlers
                const prev = this._initializing;
                this._initializing = true;
                this._els.locInput.value = r.label;
                this._initializing = prev;

                this._cfg.location = {label: r.label, lat: r.lat, lon: r.lon};
                this._saveFullConfig();
            });

            box.appendChild(row);
        }

        box.hidden = false;
    }
}

(async () => {
    try {
        const app = new PrefsApp();
        await app.init();
        window.__weatherPrefs = app;
    } catch (e) {
        console.error('[weather-prefs] init failed', e);
    }
})();
