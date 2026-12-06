/* DING: Desktop Icons New Generation for GNOME Shell
 *
 * Gtk4 Port Copyright (C) 2023 Sundeep Mediratta (smedius@gmail.com)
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
import {Gtk, Gio, GLib, Adw} from '../dependencies/gi.js';
import {_} from '../dependencies/gettext.js';

export {AppChooserDialog};

const AppChooserDialog = class {
    constructor(
        fileItems,
        activeFileItem = null,
        dbusUtils,
        desktopIconsUtil,
        parentWindow = null
    ) {
        if (!activeFileItem)
            activeFileItem = fileItems[0];

        if (fileItems.length === 1) {
            this.fileName = activeFileItem.displayName;
            this.singleContentType = true;
        } else {
            this.fileName = null;
            this.singleContentType = this._detectSingleContentType(fileItems);
        }

        this._dbusUtils = dbusUtils;
        this._desktopIconsUtil = desktopIconsUtil;
        this.mimeType = activeFileItem.attributeContentType;
        this.mimeTypeIsDirectory = this.mimeType === 'inode/directory';

        let appwindow = parentWindow;
        if (!appwindow) {
            const mainApp = this._desktopIconsUtil.getMainApp();
            if (mainApp && mainApp.getDialogParentWindow)
                appwindow = mainApp.getDialogParentWindow();
        }
        this._parentWindow = appwindow ?? null;
        this._parentUnrealizeId = 0;
        this._dialogUnrealizeId = 0;
        this._settled = false;
        this._settledResult = null;
        this.applicationSelectionComplete = null;

        this.builderObject =
            Gtk.Builder
            .new_from_resource('/io/github/lorddaviddev/dding/ui/ding-app-chooser.ui');

        this.builderObject.set_translation_domain('dding');

        this.appChooserDialog =
            this.builderObject.get_object('DingAppChooser');

        this.appChooserDialog.set_transient_for(appwindow);
        this.appChooserDialog.set_title('DingAppChooser');
        this.appChooserDialog.set_name('DingAppChooser');

        const modal = true;

        this._desktopIconsUtil
        .windowHidePagerTaskbarModal(this.appChooserDialog, modal);

        this.appChooserBox =
            this.builderObject.get_object('app_chooser_widget_box');
        this.appChooserBox.set_hexpand(true);
        this.appChooserBox.set_halign(Gtk.Align.FILL);


        this.appChooserWidget = Gtk.AppChooserWidget.new(this.mimeType);
        this.appChooserWidget.set_show_default(true);
        this.appChooserWidget.set_show_fallback(true);
        this.appChooserWidget.set_show_other(true);
        this.appChooserBox.append(this.appChooserWidget);
        this.appChooserWidget.set_vexpand(true);
        this.appChooserWidget.set_halign(Gtk.Align.FILL);
        this.appChooserWidget.set_hexpand(true);

        if (this.fileName !== null) {
            const description =
             _('Choose an application to open <b>{foo}</b>')
             .replace('{foo}', () => GLib.markup_escape_text(this.fileName, -1));

            this.appChooserLabel =
                this.builderObject.get_object('label_description');

            this.appChooserLabel.set_markup(description);
        }

        let headerTitle;

        if (!this.singleContentType)
            headerTitle = _('Open Items');
        else if (this.mimeTypeIsDirectory)
            headerTitle = _('Open Folder');
        else
            headerTitle = _('Open File');

        this.appChooserDialogHeaderBar =
            this.builderObject.get_object('header_bar');

        this.appChooserDialogHeaderBar
        .set_title_widget(Adw.WindowTitle.new(headerTitle, ''));

        this.appChooserRowBox =
            this.builderObject.get_object('set_default_box');

        this.appChooserRow =
            this.builderObject.get_object('set_default_row');

        this.appChooserRowSwitch =
            this.builderObject.get_object('set_as_default_switch');

        this.appChooserOkButton =
            this.builderObject.get_object('ok_button');

        this.appChooserCancelButton =
            this.builderObject.get_object('cancel_button');

        this.selectedAppInfo = this.appChooserWidget.get_app_info();

        if (this.selectedAppInfo !== null) {
            this._onApplicationSelected(
                this.appChooserWidget,
                this.selectedAppInfo
            );
        }

        this.appChooserWidget.connect(
            'application-activated',
            this._onApplicationActivated.bind(this)
        );

        this.appChooserWidget.connect(
            'application-selected',
            this._onApplicationSelected.bind(this)
        );

        if (this.singleContentType && !this.mimeTypeIsDirectory) {
            let description = Gio.content_type_get_description(this.mimeType);
            this.appChooserRow.set_subtitle(description);
        } else {
            this.appChooserRowBox.set_visible(false);
        }

        // Open (also the default widget, so Enter) accepts. Cancel, Escape
        // (bound to window.close in the .ui) and closing the window cancel.
        this.appChooserOkButton.connect('clicked', () => {
            this._respond(true);
        });

        this.appChooserCancelButton.connect('clicked', () => {
            this._respond(false);
        });

        this.appChooserDialog.connect('close-request', () => {
            this._respond(false);
            return false;
        });

        // In GTK4, gtk_window_destroy() unrealizes the window synchronously
        // without emitting 'destroy' while JS references stay alive, and
        // destroy-with-parent waits for parent disposal. Settle as cancelled
        // when the dialog or its parent window is unrealized (destroyed), so
        // the caller never hangs with shortcuts disabled.
        this._dialogUnrealizeId = this.appChooserDialog.connect('unrealize', () => {
            this._settle(null);
        });

        if (this._parentWindow) {
            this._parentUnrealizeId = this._parentWindow.connect('unrealize', () => {
                this._settle(null);
            });
        }
    }

    _settle(result) {
        if (this._settled)
            return;

        this._settled = true;
        this._settledResult = result;
        const resolve = this.applicationSelectionComplete;
        this.applicationSelectionComplete = null;
        resolve?.(result);
    }

    _respond(accepted) {
        if (this._settled)
            return;

        if (accepted) {
            this._checkUpdateDefaultAppForMimeType();
            this._settle(this.selectedAppInfo);
        } else {
            this._settle(null);
        }
    }

    _checkUpdateDefaultAppForMimeType() {
        if (!this.singleContentType || !this.selectedAppInfo)
            return;

        let newAppSelected = false;

        if (this.appChooserRowSwitch.get_sensitive())
            newAppSelected = this.appChooserRowSwitch.get_active();

        if (newAppSelected) {
            let success = false;
            try {
                success =
                    this.selectedAppInfo.set_as_default_for_type(this.mimeType);
            } catch (e) {
                console.error(e, 'Error changing default application');
                success = false;
            }

            if (!success) {
                let header =
                    _('Error changing default application');

                let message =
        _('Error while setting {foo} as default application for {mimetype}');

                message =
                    message.replace(
                        '{foo}',
                        this.selectedAppInfo.get_display_name()
                    );

                message =
                    message
                    .replace(
                        '{mimetype}',
                        Gio.content_type_get_description(this.mimeType)
                    );

                this._dbusUtils.doNotify(header, message);
            }
        }
    }

    _onApplicationActivated(actor, appInfo) {
        this.selectedAppInfo = appInfo;
        this._respond(true);
    }

    _onApplicationSelected(actor, appInfo) {
        if (!this.appChooserDialog)
            return;

        this.selectedAppInfo = appInfo;

        this.appChooserOkButton
        .set_sensitive(this.selectedAppInfo !== null);

        let defaultAppInfo =
            Gio.AppInfo.get_default_for_type(this.mimeType, false);

        let defaultSelected = false;

        if (defaultAppInfo && this.selectedAppInfo)
            defaultSelected = defaultAppInfo.equal(this.selectedAppInfo);

        this.appChooserRowSwitch.set_active(defaultSelected);
        this.appChooserRowSwitch.set_sensitive(!defaultSelected);
    }

    _detectSingleContentType(fileItems) {
        let mimetype = fileItems[0].attributeContentType;

        for (let fileItem of fileItems) {
            if (fileItem.attributeContentType !== mimetype)
                return false;
        }

        return true;
    }

    show() {
        this.appChooserDialog.set_visible(true);
        this.appChooserDialog.present();
    }

    hide() {
        this.appChooserDialog.set_visible(false);
    }

    finalize() {
        if (this._parentWindow && this._parentUnrealizeId) {
            this._parentWindow.disconnect(this._parentUnrealizeId);
            this._parentUnrealizeId = 0;
        }
        this._parentWindow = null;
        if (this.appChooserDialog && this._dialogUnrealizeId) {
            this.appChooserDialog.disconnect(this._dialogUnrealizeId);
            this._dialogUnrealizeId = 0;
        }
        this._settle(null);
        this.appChooserDialog?.destroy();
        this.appChooserDialog = null;
        this.builderObject = null;
    }

    getApplicationSelected() {
        if (this._settled)
            return Promise.resolve(this._settledResult);

        return new Promise(resolve => {
            this.applicationSelectionComplete = resolve;
        });
    }
};
