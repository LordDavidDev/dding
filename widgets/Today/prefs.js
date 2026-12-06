/* eslint-disable no-restricted-globals */
/* eslint-disable no-undef */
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

class CalendarPrefs {
    constructor() {
        this._defaults = {
            headerColor: '#f5f6f8',
            eventColor: '#f5f6f8',
            panelColor: '#ffffff',
            panelAlpha: 0.06,
            nextColor: '#ffffff',
        };

        this._config = {...this._defaults};
        this._saveTimer = 0;

        this._els = {
            headerColor: document.getElementById('headerColor'),
            eventColor: document.getElementById('eventColor'),
            nextColor: document.getElementById('nextColor'),
            panelColor: document.getElementById('panelColor'),
            panelAlpha: document.getElementById('panelAlpha'),
            panelAlphaValue: document.getElementById('panelAlphaValue'),
            restoreDefaults: document.getElementById('restoreDefaults'),
        };
    }

    async init() {
        try {
            if (window.ding && typeof window.ding.getConfig === 'function') {
                const cfg = await window.ding.getConfig();
                if (cfg && typeof cfg === 'object')
                    this._config = {...this._defaults, ...cfg};
            }
        } catch (e) {}

        this._syncUiFromConfig();
        this._wire();

        try {
            if (window.ding && typeof window.ding.onConfigChanged === 'function') {
                window.ding.onConfigChanged(cfg => {
                    if (cfg && typeof cfg === 'object')
                        this._config = {...this._defaults, ...cfg};
                    else
                        this._config = {...this._defaults};
                    this._syncUiFromConfig();
                });
            }
        } catch (e) {}
    }

    _normalizeHexColor(value) {
        if (typeof value !== 'string')
            return null;
        const s = value.trim();
        return /^#([0-9a-f]{6})$/i.test(s) ? s.toLowerCase() : null;
    }

    _clamp(n, lo, hi) {
        return Math.max(lo, Math.min(hi, n));
    }

    _formatOpacity(alpha) {
        const pct = Math.round(alpha * 100);
        return `${pct}%`;
    }

    _syncUiFromConfig() {
        const cfg = this._config;
        this._els.headerColor.value = this._normalizeHexColor(cfg.headerColor) || this._defaults.headerColor;
        this._els.eventColor.value = this._normalizeHexColor(cfg.eventColor) || this._defaults.eventColor;
        this._els.nextColor.value = this._normalizeHexColor(cfg.nextColor) || this._defaults.nextColor;
        this._els.panelColor.value = this._normalizeHexColor(cfg.panelColor) || this._defaults.panelColor;

        const rawAlpha = Number(cfg.panelAlpha);
        const alpha = Number.isFinite(rawAlpha)
            ? this._clamp(rawAlpha, 0, 0.35)
            : this._defaults.panelAlpha;
        this._els.panelAlpha.value = String(alpha);
        this._els.panelAlphaValue.textContent = this._formatOpacity(alpha);
    }

    _pushConfig() {
        if (this._saveTimer) {
            clearTimeout(this._saveTimer);
            this._saveTimer = 0;
        }
        try {
            if (window.ding && typeof window.ding.saveConfig === 'function')
                window.ding.saveConfig(this._config);
        } catch (e) {}
    }

    _schedulePushConfig() {
        if (this._saveTimer)
            clearTimeout(this._saveTimer);
        this._saveTimer = setTimeout(() => {
            this._saveTimer = 0;
            this._pushConfig();
        }, 150);
    }

    _flushPendingSave() {
        if (this._saveTimer)
            this._pushConfig();
    }

    _updateConfig(patch, {immediate = false} = {}) {
        this._config = {...this._config, ...patch};
        if (immediate)
            this._pushConfig();
        else
            this._schedulePushConfig();
    }

    _wire() {
        const bindColor = (el, key) => {
            const apply = immediate => {
                const hex = this._normalizeHexColor(el.value);
                if (!hex)
                    return;
                this._updateConfig({[key]: hex}, {immediate});
            };
            el.addEventListener('input', () => apply(false));
            el.addEventListener('change', () => apply(true));
        };

        bindColor(this._els.headerColor, 'headerColor');
        bindColor(this._els.eventColor, 'eventColor');
        bindColor(this._els.nextColor, 'nextColor');
        bindColor(this._els.panelColor, 'panelColor');

        const applyPanelAlpha = immediate => {
            const raw = Number(this._els.panelAlpha.value);
            const alpha = Number.isFinite(raw)
                ? this._clamp(raw, 0, 0.35)
                : this._defaults.panelAlpha;
            this._els.panelAlphaValue.textContent = this._formatOpacity(alpha);
            this._updateConfig({panelAlpha: alpha}, {immediate});
        };
        this._els.panelAlpha.addEventListener('input', () => applyPanelAlpha(false));
        this._els.panelAlpha.addEventListener('change', () => applyPanelAlpha(true));

        this._els.restoreDefaults.addEventListener('click', () => {
            this._config = {...this._defaults};
            this._pushConfig();
            this._syncUiFromConfig();
        });

        const flush = () => this._flushPendingSave();
        window.addEventListener('pagehide', flush);
        window.addEventListener('beforeunload', flush);
    }
}

const app = new CalendarPrefs();
if (document.readyState === 'loading')
    document.addEventListener('DOMContentLoaded', () => app.init(), {once: true});
else
    app.init();
