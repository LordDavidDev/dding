/*
 * Adw-DING Copyright (C) 2022, 2025 Sundeep Mediratta (smedius@gmail.com)
 * Based on code original (C) Carlos Soriano and (c) Sergio Costas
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

import {Adw, Gtk, Gio, GLib} from '../dependencies/gi.js';
import {FileItemIcon} from '../dependencies/localFiles.js';

import {_} from '../dependencies/gettext.js';

export {AppImageFileIcon};

const AppImageFileIcon = class extends FileItemIcon {
    _updateMetadataFromFileInfo(fileInfo) {
        super._updateMetadataFromFileInfo(fileInfo);

        this._isAppImageFile =
            this._attributeContentType === 'application/vnd.appimage';

        this._trusted =
            fileInfo.get_attribute_as_string('metadata::trusted') === 'true';

        if (this._useSandboxing === undefined)
            this._useSandboxing = true;
    }

    async onAllowDisallowLaunchingClicked() {
        if (this._destroying)
            return;

        if (this._isAppImageFile)
            await this.setMetadataTrusted(!this.trustedAppImageFile);

        await super.onAllowDisallowLaunchingClicked();
    }

    async _doOpenContext(context, fileList) {
        if (this._isAppImageFile) {
            try {
                await this._launchAppImageFile(context, fileList);
            } catch (e) {
                console.error(e, `Error launching ${this.uri}: ${e.message}`);
            }

            return;
        }

        await super._doOpenContext(context, fileList);
    }

    async _launchAppImageFile(context, _fileList, forceNoSandbox = false) {
        if (this._desktopManager.writableByOthers) {
            const title = _('The Displayed Desktop is writable by others');
            const error =
                _(
                    'AppImage files cannot be launched from this Desktop' +
                    ' as the Desktop Folder is writable by other users.\n\n' +
                    'Please check the permissions of this Desktop Folder,' +
                    ' and make sure it is not writable by others.'
                );

            this._showerrorpopup(title, error);
            return;
        }

        if (this._writableByOthers ||
            this._writableByOtherGroup ||
            !this._attributeCanExecute) {
            const title = _('Invalid Permissions on AppImage File');
            const a =  _('This AppImage File has incorrect Permissions.');
            const aa = _('Right Click to edit Properties, then:');
            let error = `${a} ${aa}\n`;
            const b = _('Set Permissions, in');
            const c = _('Others Access');
            const d = _('Read Only');
            const e = _('or');
            const f = _('None');
            const g = _('Enable option');
            const h = _('Allow Executing File as a Program');
            const i = _('Group Access');
            if (this._writableByOthers)
                error += `\n${b} "${c}", "${d}" ${e} "${f}"`;

            if (this._writableByOtherGroup)
                error += `\n${b} "${i}", "${d}" ${e} "${f}"`;

            if (!this._attributeCanExecute)
                error += `\n${g}, "${h}"`;

            this._showerrorpopup(title, error);
            return;
        }

        if (!this._ownedByUserOrRoot) {
            const title = _('Invalid Owner of AppImage File');
            const error =
                _('This AppImage File is owned by another user. It can not be launched.');

            this._showerrorpopup(title, error);
            return;
        }

        if (!this.trustedAppImageFile) {
            const title = _('Untrusted AppImage File');
            const a =
                _('This AppImage file is not trusted, it can not be launched.');
            const b = _('To enable launching, right-click, then:');
            const c = _('enable');
            const d = _('Allow Launching');

            const error = `${a} ${b}\n\n${c} "${d}"`;
            this._showerrorpopup(title, error);
            return;
        }

        if (forceNoSandbox)
            this._useSandboxing = false;

        if (this._launchWithHelper(context))
            return;

        // Running it needs its path, which GJS cannot make from a name that
        // is not valid UTF-8.
        if (this.path === null) {
            this._showerrorpopup(
                _('AppImage Launch Failed'),
                _(
                    'The name of this AppImage is not valid UTF-8, so it can' +
                    ' only be launched with an AppImage launcher.\n\n' +
                    'Rename the file to launch it.'
                )
            );
            return;
        }

        if (await this._launchAppImageDirect(context))
            return;

        if (forceNoSandbox) {
            this._notifyLaunchFailed();
            return;
        }

        const launchWithLesserProtections =
            await this._warnLaunchWithLesserProtections();

        if (!launchWithLesserProtections)
            return;

        this._useSandboxing = false;
        if (await this._launchAppImageDirect(context, true))
            return;

        this._notifyLaunchFailed();
    }

    _launchWithHelper(context) {
        const helper = this._findLaunchHelper();
        if (!helper)
            return false;

        try {
            const launched = helper.launch_uris([this.uri], context);
            if (launched !== false)
                return true;
        } catch (e) {
            console.error(
                e,
                `Error launching AppImage helper for ${this.uri}: ${e.message}`
            );
        }

        return false;
    }

    _findLaunchHelper() {
        const appImageHandler =
            Gio.AppInfo.get_all_for_type(this.attributeContentType);

        for (const app of appImageHandler) {
            const appName = app.get_name()?.toLowerCase() ?? '';
            if (appName.includes('helper') ||
                appName.includes('launcher') ||
                appName.includes('kit'))
                return app;
        }

        if (appImageHandler.length)
            return appImageHandler[0];

        return null;
    }

    _launchAppImageDirect(context = null, useFallback = false) {
        const argv = [this._execLine ?? this.path];
        if (useFallback || !this._useSandboxing)
            argv.push('--no-sandbox');

        const rawEnviron = context?.get_environment?.();
        const environ = rawEnviron
            ? rawEnviron.filter(env => !env.startsWith('WAYLAND_SOCKET='))
            : null;

        console.log(`Launching ${argv.join(' ')}`);
        return new Promise(resolve => {
            let settled = false;
            const finish = result => {
                if (settled)
                    return;

                settled = true;
                resolve(result);
            };

            // A quick clean exit (e.g. handing off to a running instance) is
            // a successful launch; only a failure status or a signal is not.
            const onChildExit = (_pid, status) => {
                let exitedCleanly = false;
                try {
                    exitedCleanly = GLib.spawn_check_wait_status(status);
                } catch (e) {
                    exitedCleanly = false;
                }

                finish(exitedCleanly);
            };

            let pid = null;
            try {
                pid = this.DesktopIconsUtil.trySpawn(
                    null,
                    argv,
                    environ,
                    true,
                    onChildExit
                );
            } catch (e) {
                console.error(e, `${argv.join(' ')} failed with ${e}`);
            }

            if (!pid) {
                finish(false);
                return;
            }

            GLib.timeout_add(GLib.PRIORITY_DEFAULT, 1500, () => {
                finish(true);
                return GLib.SOURCE_REMOVE;
            });
        });
    }

    _warnLaunchWithLesserProtections() {
        const dialog = new Adw.AlertDialog();
        const window = this._desktopManager.getDialogParentWindow();

        dialog.set_body_use_markup(true);
        dialog.set_heading_use_markup(true);
        dialog.set_heading(_('AppImage Launch Failed'));
        dialog.set_body(
            _('This AppImage may need to be launched without sandboxing on this system.\n\nLaunch with <b>--no-sandbox</b>?')
        );

        dialog.add_response('cancel', _('Cancel'));
        dialog.add_response('launch', _('Launch with lesser protections'));
        dialog.set_close_response('cancel');
        dialog.set_default_response('launch');
        dialog.set_response_appearance(
            'launch',
            Adw.ResponseAppearance.SUGGESTED
        );
        dialog.set_response_appearance(
            'cancel',
            Adw.ResponseAppearance.DEFAULT
        );
        dialog.set_prefer_wide_layout(true);

        return new Promise(resolve => {
            dialog.choose(window, null, (actor, asyncResult) => {
                let response = null;
                try {
                    response = actor.choose_finish(asyncResult);
                } catch (e) {
                    if (!e?.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED) &&
                        !e?.matches?.(Gtk.DialogError, Gtk.DialogError.CANCELLED) &&
                        !e?.matches?.(Gtk.DialogError, Gtk.DialogError.DISMISSED))
                        console.error(e, 'Error in AppImage sandbox warning dialog');
                } finally {
                    dialog.close();
                    resolve(response === 'launch');
                }
            });
        });
    }

    _notifyLaunchFailed() {
        this._desktopManager.dbusManager.doNotify(
            _('AppImage Launch Failed'),
            _('This AppImage could not be launched.')
        );
    }

    _addEmblemsToIconIfNeeded(iconPaintable, position = 0) {
        let emblem = null;
        let newIconPaintable = iconPaintable;

        if (this._isAppImageFile && !this.trustedAppImageFile) {
            emblem = Gio.ThemedIcon.new('ding-icon-emblem-unreadable');

            newIconPaintable =
                this._addEmblem(newIconPaintable, emblem, position);

            position += 1;
        }

        return super._addEmblemsToIconIfNeeded(newIconPaintable, position);
    }

    get isAppImageFile() {
        return this._isAppImageFile;
    }

    get trustedAppImageFile() {
        return this._isAppImageFile &&
        this._attributeCanExecute &&
        this.metadataTrusted &&
        this._ownedByUserOrRoot &&
        !this._desktopManager.writableByOthers &&
        !this._writableByOthers &&
        !this._writableByOtherGroup;
    }
};
