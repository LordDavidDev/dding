/* eslint-disable no-template-curly-in-string */
/* DING: Desktop Icons New Generation for GNOME Shell
 *
 * Copyright (C) 2022 Sergio Costas (sergio.costas@canonical.com)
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
import {Gtk, GLib, Gio, GnomeAutoar} from '../dependencies/gi.js';
import {_} from '../dependencies/gettext.js';


const fileProto = imports.system.version >= 17200
    ? Gio.File.prototype : Gio._LocalFilePrototype;
Gio._promisify(fileProto, 'make_directory_async');

const Signals = imports.signals;

export {AutoAr};

var AutoAr = class {
    constructor(desktopManager) {
        this._desktopManager = desktopManager;
        this.FileUtils = desktopManager.FileUtils;
        this._progressWindow = new Gtk.Window({
            title: 'Archives Operations',
            resizable: false,
            deletable: false,
            modal: false,
            default_height: 100,
        });
        this._progressWindow.connect('close-request', () => {
            return true;
        });
        this._progressContainer = new Gtk.Box({
            spacing: 12,
            margin_top: 15,
            margin_bottom: 15,
            margin_start: 30,
            margin_end: 30,
            halign: Gtk.Align.CENTER,
            orientation: Gtk.Orientation.VERTICAL,
        });
        this._inhibitCookie = null;
        this._activeDialogs = new Set();

        this._progressElements = [];
        const scroll = new Gtk.ScrolledWindow({
            propagate_natural_width: true,
            min_content_height: 300,
        });
        scroll.hscrollbar_policy = Gtk.PolicyType.NEVER;
        scroll.vscrollbar_policy = Gtk.PolicyType.AUTOMATIC;
        this._progressWindow.set_child(scroll);
        const viewport = new Gtk.Viewport();
        scroll.set_child(viewport);
        viewport.set_child(this._progressContainer);
        this._refreshExtensions();
    }

    checkAutoAr() {
        if (!GnomeAutoar) {
            this._desktopManager.dbusManager.doNotify(_('AutoAr is not installed'),
                _('To be able to work with compressed files, install file-roller and/or gir-1.2-gnomeAutoAr'));
        }
        return Boolean(GnomeAutoar);
    }

    _formatPriority(format) {
        if (format === GnomeAutoar.Format.PAX)
            return 3;
        if (format === GnomeAutoar.Format.GNUTAR)
            return 2;
        if (format === GnomeAutoar.Format.TAR)
            return 1;
        if (format === GnomeAutoar.Format.USTAR)
            return -1;
        return 0;
    }

    _shouldUseFormat(existing, candidateFormat) {
        if (!existing || existing.format === null)
            return true;
        return this._formatPriority(candidateFormat) >
            this._formatPriority(existing.format);
    }

    _refreshExtensions() {
        this._formats = [];
        this._filters = [];
        this._extensions = {};
        this._combinedExtensions = {};
        if (!GnomeAutoar)
            return;

        const lastFormat = GnomeAutoar.format_last();
        const lastFilter = GnomeAutoar.filter_last();
        for (let format = 0; format <= lastFormat; format++) {
            try {
                if (!GnomeAutoar.format_is_valid(format))
                    continue;
            } catch (e) {
                continue;
            }
            this._formats.push(format);
            const extension = GnomeAutoar.format_get_extension(format);
            if (!extension)
                continue;

            if (this._shouldUseFormat(this._extensions[extension], format)) {
                this._extensions[extension] = {
                    extension,
                    format,
                    filter: null,
                };
            }
        }
        for (let filter = 0; filter <= lastFilter; filter++) {
            try {
                if (!GnomeAutoar.filter_is_valid(filter))
                    continue;
            } catch (e) {
                continue;
            }
            this._filters.push(filter);
            const extension = GnomeAutoar.filter_get_extension(filter);
            if (!extension)
                continue;

            this._extensions[extension] = {
                extension,
                format: null,
                filter,
            };
        }
        for (let format of this._formats) {
            for (let filter of this._filters) {
                const extension = GnomeAutoar.format_filter_get_extension(format, filter);
                if (!extension)
                    continue;

                if (this._shouldUseFormat(this._combinedExtensions[extension], format)) {
                    this._combinedExtensions[extension] = {
                        extension,
                        format,
                        filter,
                    };
                }
            }
        }
    }

    extensionIsAvailable(extension) {
        return (extension in this._extensions) || (extension in this._combinedExtensions);
    }

    getFormatAndFilterForExtension(extension) {
        if (extension in this._extensions)
            return this._extensions[extension];

        if (extension in this._combinedExtensions)
            return this._combinedExtensions[extension];

        return null;
    }

    // Format/filter extensions come without a dot ('zip'), combined ones
    // with a leading dot ('.tar.gz').
    _dottedExtension(extension) {
        return extension.startsWith('.') ? extension : `.${extension}`;
    }

    _getFormatAndFilterForFilename(fileName) {
        for (let extension in this._combinedExtensions) {
            if (fileName.endsWith(this._dottedExtension(extension)))
                return this._combinedExtensions[extension];
        }
        for (let extension in this._extensions) {
            if (fileName.endsWith(this._dottedExtension(extension)))
                return this._extensions[extension];
        }
        return null;
    }

    fileIsCompressed(fileName) {
        return this._getFormatAndFilterForFilename(fileName) !== null;
    }

    runToolAsync(autoArTool, cancellable) {
        return new Promise((resolve, reject) => {
            const connections = [];

            connections.push(autoArTool.connect('cancelled', () => {
                connections.forEach(c => autoArTool.disconnect(c));
                reject(new GLib.Error(Gio.IOErrorEnum,
                    Gio.IOErrorEnum.CANCELLED,
                    'Operation was cancelled'));
            }));

            connections.push(autoArTool.connect('error', (holder, error) => {
                connections.forEach(c => autoArTool.disconnect(c));
                reject(error);
            }));

            connections.push(autoArTool.connect('completed', () => {
                connections.forEach(c => autoArTool.disconnect(c));
                resolve();
            }));

            autoArTool.start_async(cancellable);
        });
    }

    extractFile(fileName) {
        if (!this.checkAutoAr())
            return;

        // Use the folder DING is displaying, which may not be XDG Desktop.
        const fullPath = GLib.build_filenamev([
            this._desktopManager.desktopDir.get_path(),
            fileName,
        ]);

        const formatFilter = this._getFormatAndFilterForFilename(fileName);
        const extSize =
            this._dottedExtension(formatFilter.extension).length;
        const total = fullPath.length;
        const folderName = fullPath.substring(0, total - extSize);
        const folder = Gio.File.new_for_path(folderName);
        const doExtract = new progressDialog(this, _('Extracting files'));
        this._password = null;
        doExtract.doExtractFile(fullPath, folder, folderName).catch(
            e => console.error(e));
    }

    async extractArchiveToFolder(fullPath, folder, cancellable = null) {
        if (!GnomeAutoar)
            throw new Error('AutoAr is not installed');

        const archiveFile = Gio.File.new_for_path(fullPath);
        const extractor = GnomeAutoar.Extractor.new(archiveFile, folder);
        extractor.set_output_is_dest(true);
        await this.runToolAsync(extractor, cancellable);
    }

    compressFileItems(fileList, destinationFolder) {
        if (!this.checkAutoAr())
            return;

        new CompressDialog(this._desktopManager, fileList, destinationFolder);
    }

    compressFiles(fileList, outputFile, format, filter, password = null) {
        if (!this.checkAutoAr())
            return;

        const doCompress = new progressDialog(this, _('Compressing files'));
        doCompress.doCompressFiles(fileList, outputFile, format, filter, password).catch(
            e => console.error(e));
    }

    notify(title, text) {
        this._desktopManager.dbusManager.doNotify(title, text);
    }

    getProgressElements() {
        return this._progressElements; // this._progressContainer.get_children();
    }

    removeProgressDialog(progressElement, dialog = null) {
        if (dialog)
            this._activeDialogs.delete(dialog);
        this._progressElements = this._progressElements.filter(e => e !== progressElement);
        if (!this._progressElements.length) {
            this._progressWindow?.set_visible(false);
            if (this._inhibitCookie !== null) {
                this._desktopManager.mainApp.uninhibit(this._inhibitCookie);
                this._inhibitCookie = null;
            }
        }
        if (progressElement?.get_parent?.())
            progressElement.unparent();
        this.emit('progress-elements-changed', this._progressElements);
    }

    addProgress(progressElement, message, dialog = null) {
        if (!this._progressWindow || !this._progressContainer)
            return;
        if (dialog)
            this._activeDialogs.add(dialog);
        this._progressContainer.append(progressElement);
        if (!this._progressElements.length) {
            this._inhibitCookie = this._desktopManager.mainApp.inhibit(null,
                Gtk.ApplicationInhibitFlags.LOGOUT | Gtk.ApplicationInhibitFlags.SUSPEND,
                message);
        }
        this._progressElements.push(progressElement);
        this._progressWindow.set_visible(true);
        this._progressWindow.present();
        this.emit('progress-elements-changed', this._progressElements);
    }

    destroy() {
        for (const dialog of [...this._activeDialogs])
            dialog._destroy();
        this._activeDialogs.clear();

        if (this._inhibitCookie !== null) {
            this._desktopManager?.mainApp?.uninhibit(this._inhibitCookie);
            this._inhibitCookie = null;
        }

        if (this._progressWindow) {
            this._progressWindow.destroy();
            this._progressWindow = null;
        }
        this._progressContainer = null;
        this._progressElements = [];
    }
};

Signals.addSignalMethods(AutoAr.prototype);

const progressDialog = class {
    constructor(autoArClass, message) {
        this._autoAr = autoArClass;
        this.FileUtils = autoArClass.FileUtils;
        this._waitingForPassword = false;
        this._currentPassword = null;
        this._buttonPromiseAccept = null;
        this._container = new Gtk.Box({
            spacing: 0,
            halign: Gtk.Align.START,
            orientation: Gtk.Orientation.VERTICAL,
        });
        this._processLabel = new Gtk.Label();
        this._processBar = new Gtk.ProgressBar();
        const container2 = new Gtk.Box({
            spacing: 60,
            margin_top: 15,
            margin_bottom: 15,
            margin_start: 15,
            margin_end: 15,
            halign: Gtk.Align.START,
            orientation: Gtk.Orientation.HORIZONTAL,
        });
        const container3 = new Gtk.Box({
            spacing: 10,
            halign: Gtk.Align.START,
            orientation: Gtk.Orientation.VERTICAL,
        });
        this._cancelButton = new Gtk.Button({label: _('Cancel')});
        this._cancelButton.connect('clicked', () => {
            if (this._buttonPromiseAccept) {
                this._buttonPromiseAccept(false);
                return;
            }
            this._cancellable.cancel();
        });
        this._passOkButton = new Gtk.Button({label: _('OK')});
        this._passOkButton.add_css_class('suggested-action');
        const passOKfunc = function () {
            this._processBar.set_visible(true);
            this._passEntry.set_visible(false);
            this._passOkButton.set_visible(false);
            this._currentPassword = this._passEntry.get_text();
            if (this._buttonPromiseAccept)
                this._buttonPromiseAccept(true);
        }.bind(this);
        this._passOkButton.connect('clicked', passOKfunc);
        this._passEntry = new Gtk.Entry({
            placeholder_text: _('Enter a password here'),
            input_purpose: Gtk.InputPurpose.PASSWORD,
            visibility: false,
            secondary_icon_name: 'view-conceal',
            secondary_icon_activatable: true,
            secondary_icon_sensitive: true,
        });
        container3.append(this._processLabel);
        container3.append(this._processBar);
        container3.append(this._passEntry);
        container2.append(container3);
        container2.append(this._passOkButton);
        this._passOkButton.set_halign(Gtk.Align.END);
        container2.append(this._cancelButton);
        this._cancelButton.set_halign(Gtk.Align.END);
        this._container.append(container2);
        this._passEntry.connect('icon-release', () => {
            this._passEntry.visibility = !this._passEntry.visibility;
        });
        this._passEntry.connect('activate', passOKfunc);

        const separator = new Gtk.Separator({orientation: Gtk.Orientation.HORIZONTAL});
        this._container.append(separator);
        const updateSeparatorVisibility = () => {
            const progressElements = this._autoAr.getProgressElements();
            separator.visible = progressElements.length &&
                this._container !== progressElements[progressElements.length - 1];
        };
        updateSeparatorVisibility();
        this._elementsChangedId = this._autoAr.connect('progress-elements-changed',
            updateSeparatorVisibility);

        this._destroyed = false;
        this._cancellable = new Gio.Cancellable();
        this._autoAr.addProgress(this._container, message, this);
        this._passEntry.set_visible(false);
        this._passOkButton.set_visible(false);
    }

    async _cleanupFile(file, cancellable) {
        if (!file.query_exists(null))
            return;

        this._processBar.set_fraction(0);
        this._processLabel.set_label(_("Removing partial file '${outputFile}'").replace(
            '${outputFile}', file.get_basename()));

        this._removeTimer();
        this._timer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 250, () => {
            this._processBar.pulse();
            return true;
        });

        try {
            await this.FileUtils.deleteFile(file, null, cancellable);
        } catch (e) {
            console.error(e, `Failed to remove ${file.get_path()}: ${e.message}`);
        } finally {
            this._removeTimer();
        }
    }

    async doExtractFile(fullPath, folder, folderName, counter = 1) {
        let delegated = false;
        let extractor = null;
        let progressID = 0;

        try {
            this._processLabel.set_label(_('Creating destination folder'));
            this._processBar.pulse();

            try {
                await folder.make_directory_async(GLib.PRIORITY_DEFAULT, this._cancellable);

                const info = new Gio.FileInfo();
                info.set_attribute_uint32(Gio.FILE_ATTRIBUTE_UNIX_MODE, 0o700);

                try {
                    await folder.set_attributes_async(info,
                        Gio.FileQueryInfoFlags.NONE,
                        GLib.PRIORITY_DEFAULT,
                        this._cancellable);
                } catch (e) {
                    console.error(e, `Failed to set attributes to ${folder.get_path()}`);
                }
            } catch (e) {
                if (e?.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                    return;

                if (e?.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.EXISTS)) {
                    const newFolder = Gio.File.new_for_path(`${folderName} (${counter})`);
                    delegated = true;
                    await this.doExtractFile(fullPath, newFolder, folderName, counter + 1);
                    return;
                }

                this._autoAr.notify(_('Error during extraction'), e.message);
                throw e;
            }

            this._processLabel.set_label(_("Extracting files into '${outputPath}'").replace(
                '${outputPath}', folder.get_basename()));

            const fullPathFile = Gio.File.new_for_path(fullPath);
            extractor = GnomeAutoar.Extractor.new(fullPathFile, folder);
            extractor.set_output_is_dest(true);
            if (extractor.set_passphrase && (this._currentPassword !== null))
                extractor.set_passphrase(this._currentPassword);

            this._removeTimer();
            this._timer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 250, () => {
                this._processBar.pulse();
                return true;
            });

            let progressTotal = -1;
            progressID = extractor.connect('progress', (holder, completedSize) => {
                this._removeTimer();

                if (progressTotal <= 0)
                    progressTotal = extractor.get_total_size();

                if (progressTotal > 0)
                    this._processBar.set_fraction(completedSize / progressTotal);
            });

            try {
                await this._autoAr.runToolAsync(extractor, this._cancellable);

                this._autoAr.notify(_('Extraction completed'),
                    _("Extracting '${fullPathFile}' has been completed.").replace(
                        '${fullPathFile}', fullPathFile.get_basename()));
            } catch (e) {
                if (e?.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED)) {
                    this._cancellable = new Gio.Cancellable();
                    await this._cleanupFile(folder, this._cancellable);
                    this._autoAr.notify(_('Extraction cancelled'),
                        _("Extracting '${fullPathFile}' has been cancelled by the user.").replace(
                            '${fullPathFile}', fullPathFile.get_basename()));
                } else if ((e.code === GnomeAutoar.PASSPHRASE_REQUIRED_ERRNO) &&
                    (e.domain === GnomeAutoar.Extractor.quark())) {
                    this._waitingForPassword = true;
                    await this._cleanupFile(folder, this._cancellable);
                    this._processBar.set_visible(false);
                    this._passEntry.set_visible(true);
                    this._passOkButton.set_visible(true);
                    this._passOkButton.set_receives_default(true);
                    const tmpfile = Gio.File.new_for_path(fullPath);
                    this._processLabel.set_label(
                        _('Passphrase required for ${filename}')
                            .replace('${filename}', tmpfile.get_basename())
                    );
                } else {
                    this._waitingForPassword = false;
                    this._autoAr.notify(_('Error during extraction'), e.message);
                    await this._cleanupFile(folder, this._cancellable);
                }
            }
        } finally {
            this._removeTimer();
            if (extractor && progressID)
                extractor.disconnect(progressID);
            if (!delegated && !this._waitingForPassword)
                this._destroy();
        }
        if (this._waitingForPassword) {
            const retval = await this._waitButtons();
            this._buttonPromiseAccept = null;
            this._waitingForPassword = false;
            if (retval === true)
                await this.doExtractFile(fullPath, folder, folderName);
            else
                this._destroy();
        }
    }

    _waitButtons() {
        return new Promise(accept => {
            this._buttonPromiseAccept = accept;
        });
    }

    async doCompressFiles(fileList, outputFile, format, filter, password = null) {
        const output = Gio.File.new_for_path(outputFile);
        this._processLabel.set_label(_("Compressing files into '${outputFile}'").replace(
            '${outputFile}', output.get_basename()));
        const compressor = GnomeAutoar.Compressor.new(fileList, output, format, filter, false);
        compressor.set_output_is_dest(true);
        if (password)
            compressor.set_passphrase(password);


        const progressID = compressor.connect('progress', () => this._processBar.pulse());

        try {
            await this._autoAr.runToolAsync(compressor, this._cancellable);

            this._autoAr.notify(_('Compression completed'),
                _("Compressing files into '${outputFile}' has been completed.").replace(
                    '${outputFile}', output.get_basename()));
        } catch (e) {
            if (e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.EXISTS)) {
                this._autoAr.notify(_('Cancelled compression'),
                    _("The output file '${outputFile}' already exists.").replace(
                        '${outputFile}', output.get_basename()));
            } else {
                this._cancellable = new Gio.Cancellable();
                await this._cleanupFile(output, this._cancellable);
                if (e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED)) {
                    this._autoAr.notify(_('Cancelled compression'),
                        _("Compressing files into '${outputFile}' has been cancelled by the user.").replace(
                            '${outputFile}', output.get_basename()));
                } else {
                    this._autoAr.notify(_('Error during compression'), e.message);
                }
            }
        } finally {
            compressor.disconnect(progressID);
            this._destroy();
        }
    }

    _removeTimer() {
        if (this._timer) {
            GLib.source_remove(this._timer);
            this._timer = 0;
        }
    }

    _destroy() {
        if (this._destroyed)
            return;
        this._destroyed = true;
        this._removeTimer();
        if (this._buttonPromiseAccept) {
            this._buttonPromiseAccept(false);
            this._buttonPromiseAccept = null;
        }
        if (this._elementsChangedId) {
            this._autoAr.disconnect(this._elementsChangedId);
            this._elementsChangedId = 0;
        }
        this._cancellable.cancel();
        this._autoAr.removeProgressDialog(this._container, this);
    }
};


const CompressDialog = class {
    constructor(desktopManager, fileList, destinationFolder) {
        this.Enums = desktopManager.Enums;
        this.Prefs = desktopManager.Prefs;
        this._fileList = [];
        for (let file of fileList)
            this._fileList.push(file.file);

        this._desktopManager = desktopManager;
        this._destinationFolder = destinationFolder;
        this._dialog = new Gtk.Window({
            title: _('Create archive'),
            resizable: false,
            modal: true,
            default_width: 500,
            default_height: 210,
        });
        const container = new Gtk.Box();
        this._dialog.set_child(container);
        container.orientation = Gtk.Orientation.VERTICAL;
        container.margin_top = 30;
        container.margin_bottom = 30;
        container.margin_start = 30;
        container.margin_end = 30;
        container.width_request = 390;
        container.halign = Gtk.Align.CENTER;
        container.spacing = 6;

        if (this.Prefs.nautilusCompression)
            this._selectedType = this.Prefs.nautilusCompression.get_enum('default-compression-format');
        else
            this._selectedType = this.Enums.CompressionType.ZIP;


        const archiveLabel = new Gtk.Label({
            label: `<b>${_('Archive name')}</b>`,
            xalign: 0,
            use_markup: true,
        });
        container.append(archiveLabel);
        const box1 = new Gtk.Box({
            spacing: 12,
            orientation: Gtk.Orientation.HORIZONTAL,
        });
        this._nameEntry = new Gtk.Entry({
            hexpand: true,
            width_chars: 30,
        });

        this._extensionDropdown = new Gtk.Button();
        const extensionContainer = new Gtk.Box({
            spacing: 2,
            orientation: Gtk.Orientation.HORIZONTAL,
        });
        this._extensionLabel = new Gtk.Label();
        this._extensionLock = new Gtk.Image({icon_name: 'dialog-password'});
        extensionContainer.append(this._extensionLabel);
        extensionContainer.append(this._extensionLock);
        this._extensionDropdown.set_child(extensionContainer);
        this._extensionPopover = new Gtk.Popover();
        this._extensionPopover.set_parent(this._extensionDropdown);
        this._extensionPopoverContainer = new Gtk.Box({
            spacing: 4,
            orientation: Gtk.Orientation.VERTICAL,
        });
        this._extensionPopover.set_child(this._extensionPopoverContainer);

        this._passLabel = new Gtk.Label({
            label: _('Password'),
            margin_top: 6,
            xalign: 0,
        });
        this._passEntry = new Gtk.PasswordEntry({placeholder_text: _('Enter a password here')});
        this._passEntry.set_show_peek_icon(true);

        container.append(box1);
        box1.append(this._nameEntry);
        box1.append(this._extensionDropdown);
        container.append(this._passLabel);
        container.append(this._passEntry);

        // Header bar laid out like the one Gtk.Dialog built: Cancel at the
        // start, Create at the end, no title buttons, both the same width.
        const headerBar = new Gtk.HeaderBar({show_title_buttons: false});
        this._okButton = new Gtk.Button({
            label: _('Create'),
            use_underline: true,
            valign: Gtk.Align.CENTER,
        });
        this._okButton.add_css_class('suggested-action');
        this._okButton.set_receives_default(true);
        this._cancelButton = new Gtk.Button({
            label: _('Cancel'),
            use_underline: true,
            valign: Gtk.Align.CENTER,
        });
        this._cancelButton.set_receives_default(true);
        headerBar.pack_start(this._cancelButton);
        headerBar.pack_end(this._okButton);
        const buttonSizeGroup =
            new Gtk.SizeGroup({mode: Gtk.SizeGroupMode.HORIZONTAL});
        buttonSizeGroup.add_widget(this._cancelButton);
        buttonSizeGroup.add_widget(this._okButton);
        this._dialog.set_titlebar(headerBar);

        // Escape, Cancel and closing the window all close without creating
        // the archive; the popover is unparented before the window goes.
        const shortcutController = new Gtk.ShortcutController();
        shortcutController.add_shortcut(new Gtk.Shortcut({
            trigger: Gtk.ShortcutTrigger.parse_string('Escape'),
            action: Gtk.NamedAction.new('window.close'),
        }));
        this._dialog.add_controller(shortcutController);
        this._dialog.connect('close-request', () => {
            this._extensionPopover.unparent();
            return false;
        });
        this._cancelButton.connect('clicked', () => this._dialog.close());
        this._okButton.connect('clicked', () => this._createArchive());

        this._fillComboBox();
        const availableTypes = Object.keys(this._compressOptions);
        if (!availableTypes.length) {
            this._dialog.close();
            return;
        }
        if (!(this._selectedType in this._compressOptions))
            this._selectedType = Number(availableTypes[0]);

        this._dialog.set_visible(true);
        this._updateStatus();
        this._extensionDropdown.connect('clicked', () => {
            this._extensionPopoverContainer.set_visible(true);
            this._extensionPopover.popup();
            for (let index in this._compressOptions) {
                const data = this._compressOptions[index];
                data.selected_icon.visible = Number(index) === this._selectedType;
            }
        });
        this._nameEntry.connect('changed', () => this._updateStatus());
        this._passEntry.connect('changed', () => this._updateStatus());
        this._nameEntry.connect('activate', () => this._entryActivated());
        this._passEntry.connect('activate', () => this._entryActivated());
    }

    _isValidArchiveName(name) {
        return Boolean(
            name.length &&
            name !== '.' &&
            name !== '..' &&
            !name.includes('/') &&
            !name.includes('\0')
        );
    }

    _createArchive() {
        const selectedOption = this._compressOptions[this._selectedType];
        const archiveName = this._nameEntry.get_text();
        if (!selectedOption || !this._isValidArchiveName(archiveName))
            return;

        const data =
            this._desktopManager
            .autoAr.getFormatAndFilterForExtension(selectedOption.extension);
        if (!data)
            return;

        const outputFile = GLib.build_filenamev([
            this._destinationFolder,
            archiveName + data.extension,
        ]);

        const password = selectedOption.password
            ? this._passEntry.get_text()
            : null;

        this._desktopManager
        .autoAr
        .compressFiles(
            this._fileList,
            outputFile,
            data.format,
            data.filter,
            password
        );

        this._dialog.close();
    }

    _entryActivated() {
        this._updateStatus();
        if (this._okButton.sensitive)
            this._createArchive();
    }

    _updateStatus() {
        const selectedOption = this._compressOptions[this._selectedType];
        if (!selectedOption) {
            this._okButton.sensitive = false;
            return;
        }

        if (this.Prefs.nautilusCompression)
            this.Prefs.nautilusCompression.set_enum('default-compression-format', this._selectedType);

        const label = selectedOption.extension;
        this._extensionLabel.label = label;
        this._extensionLock.visible = selectedOption.password;
        const password = selectedOption.password;
        const name = this._nameEntry.get_text();
        const outputfile = name + label;
        this._passLabel.visible = password;
        this._passEntry.visible = password;
        this._okButton.sensitive = true;

        const isDuplicate =
            this._desktopManager._displayList.map(f => f.fileName).includes(outputfile);
        const isValidName = this._isValidArchiveName(name);

        if (isDuplicate || (name.length > 0 && !isValidName)) {
            this._okButton.sensitive = false;
            if (!this._nameEntry.has_css_class('not-found'))
                this._nameEntry.add_css_class('not-found');
        } else if (this._nameEntry.has_css_class('not-found')) {
            this._nameEntry.remove_css_class('not-found');
        }
        if (password && (this._passEntry.get_text().length === 0))
            this._okButton.sensitive = false;

        if (!isValidName)
            this._okButton.sensitive = false;
    }

    _fillComboBox() {
        this._compressOptions = {};
        this._addComboEntry(this.Enums.CompressionType.ZIP, {
            extension: '.zip',
            id: 'zip',
            description: _('Compatible with all operating systems.'),
            password: false,
        });
        this._addComboEntry(this.Enums.CompressionType.ENCRYPTED_ZIP, {
            extension: '.zip',
            id: 'encryptedzip',
            description: _('Password protected .zip, must be installed on Windows and Mac.'),
            password: true,
        });
        this._addComboEntry(this.Enums.CompressionType.TAR_XZ, {
            extension: '.tar.xz',
            id: 'tar.xz',
            description: _('Smaller archives but Linux and Mac only.'),
            password: false,
        });
        this._addComboEntry(this.Enums.CompressionType.SEVEN_ZIP, {
            extension: '.7z',
            id: '7z',
            description: _('Smaller archives but must be installed on Windows and Mac.'),
            password: false,
        });
    }

    _addComboEntry(type, data) {
        if (!this._desktopManager.autoAr.extensionIsAvailable(data.extension))
            return;

        this._compressOptions[type] = data;

        const container = new Gtk.Box({orientation: Gtk.Orientation.VERTICAL});
        const container2 = new Gtk.Box({orientation: Gtk.Orientation.HORIZONTAL});
        const container3 = new Gtk.Box({orientation: Gtk.Orientation.HORIZONTAL});
        container3.append(new Gtk.Label({
            label: data.extension,
            justify: Gtk.Justification.LEFT,
            xalign: 0,
        }));
        if (data.password)
            container3.append(new Gtk.Image({icon_name: 'dialog-password'}));

        container.append(container3);
        container.append(new Gtk.Label({
            label: data.description,
            justify: Gtk.Justification.LEFT,
            xalign: 0,
        }));
        const button = new Gtk.Button();
        container2.append(container);
        data.selected_icon = new Gtk.Image({icon_name: 'emblem-default'});
        container2.append(data.selected_icon);
        button.set_child(container2);
        this._extensionPopoverContainer.append(button);
        button.connect('clicked', () => {
            this._selectedType = type;
            this._extensionPopover.popdown();
            this._updateStatus();
        });
    }
};
