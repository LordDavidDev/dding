/* DING: Desktop Icons New Generation for GNOME Shell
 *
 * Copyright (C) 2022, 2025 Sundeep Mediratta (smedius@gmail.com) gtk4 port
 * Copyright (C) 2019 Sergio Costas (rastersoft@gmail.com)
 * Based on code original (C) Carlos Soriano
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
import {Adw, Gdk, Gio, GLib} from '../dependencies/gi.js';
import {_} from '../dependencies/gettext.js';

export {ShowErrorPopup};

const ShowErrorPopup = class {
    constructor(text, secondaryText, waitDelayMs, helpURL = null,
        parentWindow = null) {
        this._waitDelayMs = waitDelayMs; // async function
        this._applicationId = Gio.Application.get_default();
        if (parentWindow)
            this._window = parentWindow;
        else if (this._applicationId &&
            this._applicationId.getDialogParentWindow)
            this._window = this._applicationId.getDialogParentWindow();
        else
            this._window = null;

        this._dialog = new Adw.AlertDialog();
        this._dialog.set_body_use_markup(true);
        this._dialog.set_heading_use_markup(true);

        // Texts include file paths and names, show them literally.
        if (text)
            this._dialog.set_heading(GLib.markup_escape_text(`${text}`, -1));

        if (secondaryText) {
            this._dialog.set_body(
                GLib.markup_escape_text(`${secondaryText}`, -1)
            );
        }

        if (helpURL) {
            this._helpURL = helpURL;
            this._dialog.add_response('0', _('Cancel'));
            this._dialog.add_response('1', _('More Information'));
            this._dialog.set_close_response('0');
            this._dialog.set_default_response('1');

            this._dialog.set_response_appearance(
                '1',
                Adw.ResponseAppearance.SUGGESTED
            );

            this._dialog.set_response_appearance(
                '0',
                Adw.ResponseAppearance.DEFAULT
            );

            this._dialog.set_prefer_wide_layout(true);
        } else {
            this._dialog.add_response('0', _('Cancel'));
            this._dialog.set_close_response('0');
            this._dialog.set_default_response('0');

            this._dialog.set_response_appearance(
                '0',
                Adw.ResponseAppearance.DEFAULT
            );
        }
        this._dialog.connect('response', this._callback.bind(this));
    }

    show() {
        this._dialog.present(this._window);
    }

    _callback(actor, response) {
        if (response === '1' && this._helpURL)
            this._launchUri(this._helpURL);
    }

    run() {
        return new Promise(resolve => {
            this._dialog.choose(this._window, null, (actor, asyncResult) => {
                let response = '0';
                try {
                    response = actor.choose_finish(asyncResult);
                } catch (e) {
                    if (!e?.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                        console.error(e, 'Error in error popup dialog');
                }
                resolve(response);
            });
        });
    }

    async runAutoClose(time) {
        this.show();
        await this._timeoutClose(time);
    }

    close() {
        this._dialog.close();
    }

    async _timeoutClose(time) {
        await this._waitDelayMs(time);
        this._dialog.set_default_response('0');
        const defaultWidget = this._dialog.get_default_widget?.();
        if (defaultWidget)
            defaultWidget.activate();
        else
            this._dialog.close();
    }

    _launchUri(uri) {
        try {
            const context = Gdk.Display.get_default().get_app_launch_context();
            context.set_timestamp(Gdk.CURRENT_TIME);
            Gio.AppInfo.launch_default_for_uri(uri, context);
        } catch (e) {
            console.error(e, `Error launching URI ${uri}: ${e.message}`);
        }
    }
};
