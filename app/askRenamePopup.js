/* eslint-disable object-curly-spacing */
/* DING: Desktop Icons New Generation for GNOME Shell
 *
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
import {Gtk, Gio} from '../dependencies/gi.js';
import {_} from '../dependencies/gettext.js';

export {AskRenamePopup};

const AskRenamePopup = class {
    constructor(
        fileItem,
        allowReturnOnSameName,
        closeCB,
        setPendingFilePositionCB,
        Data
    ) {
        this.FileUtils = Data.FileUtils;
        this.DesktopIconsUtil = Data.DesktopIconsUtil;
        this.DBusUtils = Data.DBusUtils;
        this.setPendingFilePosition = setPendingFilePositionCB;
        this._validateCancellable = new Gio.Cancellable();
        this._submitting = false;
        this._closeCB = closeCB;
        this._allowReturnOnSameName = allowReturnOnSameName;

        // The rename happens in the file's own folder, which is the desktop
        // folder DING is displaying (not necessarily XDG Desktop).
        this._desktopFile = fileItem.file.get_parent() ??
            fileItem._desktopDir;

        this._fileItem = fileItem;
        this._window = fileItem._grid._window;

        this._popover = new Gtk.Popover();
        this._popover.set_autohide(false);

        let contentBox = new Gtk.Grid({
            row_spacing: 6,
            column_spacing: 6,
        });
        contentBox.set_margin_top(10);
        contentBox.set_margin_bottom(10);
        contentBox.set_margin_start(10);
        contentBox.set_margin_end(10);

        this._popover.set_child(contentBox);

        let label = new Gtk.Label({
            label: fileItem.isDirectory ? _('Folder name') : _('File name'),
            justify: Gtk.Justification.LEFT,
            halign: Gtk.Align.START,
        });

        contentBox.attach(label, 0, 0, 2, 1);

        this._textArea = new Gtk.Entry();
        // The edit name is the file name, with any bytes that are not
        // valid UTF-8 replaced; renaming works from the URI.
        this._textArea.text = fileItem.editName;

        contentBox.attach(this._textArea, 0, 1, 1, 1);

        this._button =
            new Gtk.Button(
                {label: allowReturnOnSameName ? _('OK') : _('Rename')}
            );

        contentBox.attach(this._button, 1, 1, 1, 1);

        this._buttonId =
            this._button.connect(
                'clicked',
                () => {
                    this._do_rename().catch(e => console.error(e));
                }
            );

        this._textAreaChangedId =
            this._textArea.connect(
                'changed',
                () => {
                    this._validate()
                    .catch(e => console.error(e));
                }
            );

        this._textAreaActivateId =
            this._textArea.connect('activate', () => {
                this._do_rename().catch(e => console.error(e));
            });

        this._textArea.set_activates_default(true);
        this._popover.set_default_widget(this._textArea);

        this._button.add_css_class('suggested-action');

        contentBox.set_visible(true);

        this._popover.set_parent(this._window);
        this._popover.set_pointing_to(fileItem.iconLocalWindowRectangle);

        const menuGtkPosition =
            fileItem
            ._grid
            .getIntelligentPosition(
                fileItem
                ._grid
                .getGlobaltoLocalRectangle(fileItem.iconRectangle)
            );

        if (menuGtkPosition !== null)
            this._popover.set_position(menuGtkPosition);
        this._focusTracker = Gtk.EventControllerFocus.new();
        this._popover.add_controller(this._focusTracker);

        this._focusTrackerID =
            this._focusTracker.connect('leave', this.close.bind(this));

        this._popoverId =
            this._popover.connect('closed', this.close.bind(this));

        this._popover.popup();

        this._validate().catch(e => console.error(e));
        this._textArea.grab_focus_without_selecting();

        this._textArea.select_region(
            0,
            this.DesktopIconsUtil
            .getFileExtensionOffset(
                fileItem.editName,
                {'isDirectory': fileItem.isDirectory}
            )
            .offset
        );
    }

    _isValidName(text) {
        return Boolean(
            text.length &&
            text !== '.' &&
            text !== '..' &&
            !text.includes('/') &&
            !text.includes('\0')
        );
    }

    async _validate() {
        this._validateCancellable.cancel();
        const cancellable = new Gio.Cancellable();
        this._validateCancellable = cancellable;

        const text = this._textArea.text;

        if (!this._isValidName(text)) {
            this._button.sensitive = false;
            return false;
        }

        if (text === this._fileItem.editName) {
            const valid = !!this._allowReturnOnSameName;
            this._button.sensitive = valid;
            return valid;
        }

        this._button.sensitive = false;
        let sensitive = true;

        try {
            const finalFile = this._desktopFile.get_child(text);

            if (await this.FileUtils.queryExists(finalFile, cancellable))
                sensitive = false;
        } catch (e) {
            if (e?.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                return false;
            sensitive = false;
        }

        if (cancellable.is_cancelled() || !this._popover ||
            this._textArea.text !== text)
            return false;

        this._button.sensitive = sensitive;
        return sensitive;
    }

    async _do_rename() {
        if (this._submitting || !this._popover)
            return;

        const text = this._textArea.text;
        if (!this._isValidName(text)) {
            this._button.sensitive = false;
            return;
        }

        this._submitting = true;
        try {
            const isValid = await this._validate();
            if (!isValid || !this._popover || this._textArea.text !== text)
                return;

            const currentName = this._fileItem.fileName ?? this._fileItem.editName;
            if (text !== currentName) {
                const newFile = this._desktopFile.get_child(text);

                this.setPendingFilePosition(
                    newFile,
                    this._fileItem.savedCoordinates
                );

                this.DBusUtils.RemoteFileOperations.RenameURIRemote(
                    this._fileItem.file.get_uri(),
                    text
                );
            }

            // popdown will trigger the 'closed' signal, which,
            // in turn, will call _closeCB()
            this._popover?.popdown();
        } catch (e) {
            console.error(e, 'Error renaming item');
        } finally {
            this._submitting = false;
        }
    }

    close() {
        if (!this._popover)
            return;
        this._validateCancellable.cancel();
        this._button.disconnect(this._buttonId);
        this._textArea.disconnect(this._textAreaActivateId);
        this._textArea.disconnect(this._textAreaChangedId);
        this._popover.disconnect(this._popoverId);
        this._focusTracker.disconnect(this._focusTrackerID);
        this._popover.unparent();
        this._popover = null;
        this._closeCB();
    }
};
