/* DING: Desktop Icons New Generation for GNOME Shell
 *
 * Gtk4 Port Copyright (C) 2022 - 2026 Sundeep Mediratta (smedius@gmail.com)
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
import {GObject, Gtk, Gdk, GLib, Gio, Graphene, Gsk, Adw} from '../dependencies/gi.js';
import {_} from '../dependencies/gettext.js';

export {DesktopGrid};

const DesktopActorLayer = GObject.registerClass(
class DesktopActorLayer extends Gtk.Fixed {
    setDrawingSuppressed(suppressed) {
        this._drawingSuppressed = suppressed;
        this.queue_draw();
    }

    vfunc_snapshot(snapshot) {
        // Let GTK snapshot the live children without drawing them on screen.
        const target = this._drawingSuppressed ? new Gtk.Snapshot() : snapshot;

        super.vfunc_snapshot(target);
    }
});

const DisplayGrid = class {
    constructor(params) {
        const {
            desktopManager,
            desktopName,
            desktopDescription,
            asDesktop,
            hidden = false,
            desktopIndex = 0,
        } = params;
        this._destroying = false;
        this._desktopManager = desktopManager;
        this._mainapp = desktopManager.mainApp;
        this._dragManager = desktopManager.dragManager;
        this._dropOperations = desktopManager.dropOperations;
        this.Prefs = this._desktopManager.Prefs;
        this.DesktopIconsUtil = this._desktopManager.DesktopIconsUtil;
        this.DBusUtils = this._desktopManager.DBusUtils;
        this.Enums = this._desktopManager.Enums;
        this.elementSpacing = this.Enums.GRID_ELEMENT_SPACING;
        this.gridPadding = this.Enums.GRID_PADDING;
        this._desktopName = desktopName;
        this._desktopIndex = desktopIndex;
        this._asDesktop = asDesktop;
        this._desktopDescription = desktopDescription;
        this._hidden = hidden;
        this.directoryOpenTimer = null;
        this.windowGlobalRectangle = new Gdk.Rectangle();
        this._updateWindowGeometry();
        this._updateUnscaledHeightWidthMargins();
        this._createGrids();

        this._window =
            new Gtk.ApplicationWindow(
                {
                    application: desktopManager.mainApp,
                    'title': desktopName,
                }
            );

        this._window.update_property(
            [Gtk.AccessibleProperty.LABEL],
            [_('Desktop Icons')]
        );

        if (this._asDesktop) {
            this._window.set_decorated(false);
            this._window.set_deletable(false);
            this._window.set_resizable(false);

            // Transparent Background only if this is working as a desktop
            this._window.set_name('desktopwindow');

            this._window
                .set_default_size(this._windowWidth, this._windowHeight);

            this._window
                .set_size_request(this._windowWidth, this._windowHeight);

            this._mappedPromise =
                new Promise(resolve => (this._resolveMapped = resolve));

            // Wayland compositor may hang on some high-resolution displays
            // unless windows are maximized before first map.
            this._window.maximize();

            this._window.connect('map', () => {
                if (!this._resolveMapped)
                    return;
                this._resolveMapped(true);
                this._resolveMapped = null;
                // Maximize however creates an error where the window can
                // be moved by the user by dragging down on top panel.
                // So we unmaximize all windows after they are mapped
                // as maximization is not needed anymore.
                this._window.unmaximize();
            });
        } else {
            // Opaque black test window
            this._window.set_name('testwindow');
        }

        // Remove any other css classes
        this._window.set_css_classes(['background']);

        this._window.connect(
            'close-request',
            () => {
                if (this._destroying)
                    return false;

                if (this._asDesktop) {
                    // Do not destroy window when closing if the instance
                    // is working as desktop
                    return true;
                } else {
                    // Exit if this instance is working as an
                    // stand-alone window
                    this._desktopManager.terminateProgram();
                    return false;
                }
            }
        );

        // New: one fixed root that contains both layers
        this._rootFixed = new DesktopActorLayer();
        this._rootFixed.set_size_request(this._windowWidth, this._windowHeight);

        this._container = new Gtk.Fixed();
        this._container.set_size_request(this._windowWidth, this._windowHeight);
        this._container.add_css_class('unhighlightdroptarget');

        // icon grid goes in rootFixed
        this._rootFixed.put(this._container, 0, 0);

        this._overlay = new Gtk.Overlay();
        this._overlay.set_hexpand(true);
        this._overlay.set_vexpand(true);
        this._overlay.set_size_request(this._windowWidth, this._windowHeight);
        this._overlay.set_child(this._rootFixed);

        this._window.set_child(this._overlay);

        this.gridGlobalRectangle = new Gdk.Rectangle();
        this._selectedList = null;
        this._setGridStatus();

        this._updateGridRectangle();
    }

    ensureMapped() {
        // show/present only here after the window is fully set up to
        // and to avoit commiting content too early so that the shell
        // errors on commiting first frame before acknowleding ack from wayland
        // compositor.
        // present() would also show a hidden window; keep the user's hidden
        // state. The window maps, and settles, when it is shown later.
        if (this._hidden) {
            this._window.set_visible(false);
            return Promise.resolve(false);
        }

        this._window.set_visible(true);
        this._window.present();
        return this._mappedPromise;
    }

    ensureAllocationComplete() {
        // A hidden or destroyed window is not allocated until shown; do not wait.
        if (this._hidden || this._destroying)
            return Promise.resolve();

        if (this._allocPromise)
            return this._allocPromise;

        const container = this._container;
        const overlay = this._overlay;

        const isAllocated = widget => {
            const aw = widget.get_width();
            const ah = widget.get_height();
            return aw > 0 && ah > 0;
        };

        const isLayoutReady = () => {
            return isAllocated(container) && isAllocated(overlay);
        };

        if (isLayoutReady()) {
            this._overlay.queue_draw();
            return Promise.resolve();
        }

        let tickId = 0;
        let stableFrames = 0;

        const promise = new Promise(resolve => {
            const finish = () => {
                if (tickId) {
                    container.remove_tick_callback(tickId);
                    tickId = 0;
                }
                if (this._allocPromise === promise) {
                    this._allocPromise = null;
                    this._cancelAllocationWait = null;
                }
                resolve();
            };

            this._cancelAllocationWait = finish;

            tickId = container.add_tick_callback(() => {
                if (this._destroying) {
                    tickId = 0;
                    if (this._allocPromise === promise) {
                        this._allocPromise = null;
                        this._cancelAllocationWait = null;
                    }
                    resolve();
                    return GLib.SOURCE_REMOVE;
                }

                if (isLayoutReady())
                    stableFrames++;
                else
                    stableFrames = 0;

                if (stableFrames >= 2) {
                    tickId = 0;
                    if (this._allocPromise === promise) {
                        this._allocPromise = null;
                        this._cancelAllocationWait = null;
                    }
                    this._overlay.queue_draw();
                    resolve();
                    return GLib.SOURCE_REMOVE;
                }

                return GLib.SOURCE_CONTINUE;
            });
        });

        this._allocPromise = promise;
        return promise;
    }

    setErrorState() {
        this._window.set_name('errorstate');
    }

    unsetErrorState() {
        if (this._asDesktop)
            this._window.set_name('desktopwindow');
        else
            this._window.set_name('testwindow');
    }

    hide() {
        this._window.set_visible(false);
        this._hidden = true;
    }

    show() {
        this._window.present();
        this._hidden = false;
    }

    getWindow() {
        return this._window;
    }

    queue_draw() {
        this._container.queue_draw();
        this._overlay.queue_draw();
        this._window.queue_draw();
    }

    // Establish and update window geometry, establish and update
    // grid for the desktop icons

    updateGridDescription(desktopDescription) {
        this._desktopDescription = desktopDescription;
    }

    _updateWindowGeometry() {
        this._zoom = this._desktopDescription.zoom;
        this._x = this._desktopDescription.x;
        this._y = this._desktopDescription.y;
        this._monitor = this._desktopDescription.monitorIndex;

        // Mutter layout mode 1 reports dimensions already divided by zoom.
        const coordinatesAreLogical =
            this._desktopDescription.mutterLayoutMode === 1;

        this._sizer = coordinatesAreLogical ? 1 : this._desktopDescription.zoom;

        this._windowWidth =
            Math.floor(this._desktopDescription.width / this._sizer);
        this._windowHeight =
            Math.floor(this._desktopDescription.height / this._sizer);
        this.windowGlobalRectangle.x = this._x;
        this.windowGlobalRectangle.y = this._y;
        this.windowGlobalRectangle.width = this._windowWidth;
        this.windowGlobalRectangle.height = this._windowHeight;
    }

    resizeWindow() {
        this._updateWindowGeometry();
        if (this._asDesktop) {
            this._desktopName = `@!${this._x},${this._y};BDHF`;
            this._window.set_title(this._desktopName);
        }
        this._window.set_default_size(this._windowWidth, this._windowHeight);
        this._window.set_size_request(this._windowWidth, this._windowHeight);
        // The overlay's minimum would otherwise keep the old window size.
        this._overlay.set_size_request(this._windowWidth, this._windowHeight);
        this.scale = this._window.get_scale_factor();
    }

    _updateUnscaledHeightWidthMargins() {
        this._marginLeftHiddenObject = false;
        this._marginRightHiddenObject = false;
        this._marginTopHiddenObject = false;
        this._marginBottomHiddenObject = false;

        this._marginTop = this._desktopDescription.marginTop + this.gridPadding;

        if (this._marginTop > 1000) {
            this._marginTopHiddenObject = true;
            this._marginTop -= 1000;
        }

        this._marginBottom =
            this._desktopDescription.marginBottom + this.gridPadding;

        if (this._marginBottom > 1000) {
            this._marginBottomHiddenObject = true;
            this._marginBottom -= 1000;
        }

        this._marginLeft =
            this._desktopDescription.marginLeft + this.gridPadding;

        if (this._marginLeft > 1000) {
            this._marginLeftHiddenObject = true;
            this._marginLeft -= 1000;
        }

        this._marginRight =
            this._desktopDescription.marginRight + this.gridPadding;

        if (this._marginRight > 1000) {
            this._marginRightHiddenObject = true;
            this._marginRight -= 1000;
        }

        this._width =
            this._desktopDescription.width -
            this._marginLeft -
            this._marginRight;

        this._height =
            this._desktopDescription.height -
            this._marginTop -
            this._marginBottom;
    }

    _createGrids() {
        this._desktopManager.layoutManager.updateGridGeometry(
            this._desktopIndex, {
                width: this._width,
                height: this._height,
                scaleDivisor: this._sizer,
                marginTop: this._marginTop,
                marginBottom: this._marginBottom,
                marginLeft: this._marginLeft,
                marginRight: this._marginRight,
                desiredCellWidth: this.Prefs.DesiredWidth,
                desiredCellHeight: this.Prefs.DesiredHeight,
                spacing: this.elementSpacing,
            }
        );

        const gridDimensions = this._gridGeometry;

        this._width = gridDimensions.width;
        this._height = gridDimensions.height;
        this._marginTop = gridDimensions.marginTop;
        this._marginBottom = gridDimensions.marginBottom;
        this._marginLeft = gridDimensions.marginLeft;
        this._marginRight = gridDimensions.marginRight;
    }

    _updateGridRectangle() {
        this.gridGlobalRectangle.x = this._x + this._marginLeft;
        this.gridGlobalRectangle.y = this._y + this._marginTop;
        this.gridGlobalRectangle.width = this._width;
        this.gridGlobalRectangle.height = this._height;
    }

    _sizeContainer(widget) {
        widget.margin_top = this._marginTop;
        widget.margin_bottom = this._marginBottom;
        const leftToRight = widget.get_direction() === Gtk.TextDirection.LTR;
        if (leftToRight) {
            widget.margin_start = this._marginLeft;
            widget.margin_end = this._marginRight;
        } else {
            widget.margin_start = this._marginRight;
            widget.margin_end = this._marginLeft;
        }
    }

    _setGridStatus() {
        this._fileItems = new Map();
        this._fileItemsByContainer = new Map();
        this._desktopManager.layoutManager.resetGridOccupancy(
            this._desktopIndex
        );
    }

    resizeGrid() {
        this._updateUnscaledHeightWidthMargins();
        this._createGrids();
        // Ensure event targets cover the full window even when no icons/widgets
        this._container.set_size_request(this._windowWidth, this._windowHeight);
        this._rootFixed.set_size_request(this._windowWidth, this._windowHeight);
        this._sizeContainer(this._container);

        this._updateGridRectangle();
        this._setGridStatus();
    }

    destroy() {
        this._destroying = true;
        this._cancelAllocationWait?.();
        if (this._resolveMapped) {
            const resolveMapped = this._resolveMapped;
            this._resolveMapped = null;
            resolveMapped(false);
        }
        this._window.destroy();
        this._desktopManager.layoutManager
            .removeGridGeometry(this._desktopIndex);
    }

    // Compute correct position for pop up menus relative to
    // margins to prevent going under/over margins

    getIntelligentPosition(gdkRectangle) {
        if (!this._marginLeftHiddenObject &&
            !this._marginRightHiddenObject &&
            !this._marginTopHiddenObject &&
            !this._marginBottomHiddenObject)
            return null;

        var clickLocation = 'center';

        if (this._marginLeft > 0 &&
            (gdkRectangle.x < (this._marginLeft * 2))
        )
            clickLocation = 'left';

        if (this._marginRight > 0 &&
            (
                gdkRectangle.x + gdkRectangle.width >
                (this._windowWidth - this._marginRight * 2.5)
            )
        )
            clickLocation = 'right';

        if (this._marginBottom > 0 &&
            (
                gdkRectangle.y + gdkRectangle.height >
                (this._windowHeight - this._marginBottom * 2)
            )
        ) {
            switch (clickLocation) {
            case 'left':
                clickLocation = 'bottomLeft';
                break;
            case 'right':
                clickLocation = 'bottomRight';
                break;
            default:
                clickLocation = 'bottom';
            }
        }

        if (this._marginTop > 0 &&
            (
                gdkRectangle.y < (this._marginTop * 2)
            )
        ) {
            switch (clickLocation) {
            case 'left':
                clickLocation = 'topLeft';
                break;
            case 'right':
                clickLocation = 'topRight';
                break;
            default:
                clickLocation = 'top';
            }
        }

        var returnvalue;

        switch (clickLocation) {
        case 'left':
            if (this._marginLeftHiddenObject)
                returnvalue = Gtk.PositionType.RIGHT;
            else
                returnvalue = null;

            break;

        case 'right':
            if (this._marginRightHiddenObject)
                returnvalue = Gtk.PositionType.LEFT;
            else
                returnvalue = null;

            break;

        case 'top':
            if (this._marginTopHiddenObject)
                returnvalue = Gtk.PositionType.BOTTOM;
            else
                returnvalue = null;

            break;

        case 'bottom':
            if (this._marginBottomHiddenObject)
                returnvalue = Gtk.PositionType.TOP;
            else
                returnvalue = null;

            break;

        case 'center':
            returnvalue = null;
            break;

        case 'bottomRight':
            if (this._marginBottomHiddenObject &&
                this._marginRightHiddenObject) {
                returnvalue = Gtk.PositionType.LEFT;
                break;
            }

            if (this._marginBottomHiddenObject) {
                returnvalue = Gtk.PositionType.TOP;
                break;
            }

            if (this._marginRightHiddenObject) {
                returnvalue = Gtk.PositionType.LEFT;
                break;
            }

            break;

        case 'bottomLeft':
            if (this._marginBottomHiddenObject &&
                this._marginLeftHiddenObject) {
                returnvalue = Gtk.PositionType.RIGHT;
                break;
            }

            if (this._marginBottomHiddenObject) {
                returnvalue = Gtk.PositionType.TOP;
                break;
            }

            if (this._marginLeftHiddenObject) {
                returnvalue = Gtk.PositionType.RIGHT;
                break;
            }

            break;

        case 'topRight':
            if (this._marginTopHiddenObject && this._marginRightHiddenObject) {
                returnvalue = Gtk.PositionType.LEFT;
                break;
            }

            if (this._marginTopHiddenObject) {
                returnvalue = Gtk.PositionType.BOTTOM;
                break;
            }

            if (this._marginRightHiddenObject) {
                returnvalue = Gtk.PositionType.LEFT;
                break;
            }

            break;

        case 'topLeft':
            if (this._marginTopHiddenObject && this._marginLeftHiddenObject) {
                returnvalue = Gtk.PositionType.RIGHT;
                break;
            }
            if (this._marginTopHiddenObject) {
                returnvalue = Gtk.PositionType.BOTTOM;
                break;
            }
            if (this._marginLeftHiddenObject) {
                returnvalue = Gtk.PositionType.RIGHT;
                break;
            }
            break;

        default:
            returnvalue = null;
        }

        return returnvalue;
    }

    // Functions for computing postion/Geometry

    _getColumnRowFromLocal(x, y) {
        return this._desktopManager.layoutManager.getCellAtPosition(
            this._desktopIndex, x, y
        );
    }

    _getGridLocalCoordinates(x, y) {
        // Returns the local grid coordinates of top left rectangle
        // vertex of the grid that has local x,y
        const [column, row] = this._getColumnRowFromLocal(x, y);

        return this._getLocalCoordinatesForGrid(column, row);
    }

    _getLocalCoordinatesForGrid(column, row) {
        return this._desktopManager.layoutManager.getCellLocalPosition(
            this._desktopIndex, column, row
        );
    }

    coordinatesGlobalToLocal(X, Y, widget = null) {
        const [windowX, windowY] = this._coordinatesGlobalToWindow(X, Y);
        const sourcePoint = new Graphene.Point({x: windowX, y: windowY});

        if (!widget)
            widget = this._container;

        const [found, targetPoint] =
            this._window.compute_point(widget, sourcePoint);

        if (!found)
            return [0, 0];

        return [targetPoint.x, targetPoint.y];
    }

    _coordinatesGlobalToWindow(X, Y) {
        X -= this._x;
        Y -= this._y;
        return [X, Y];
    }

    _coordinatesWidgetToWidget(x, y, widget1, widget2) {
        const sourcePoint = new Graphene.Point({x, y});
        const [found, targetPoint] =
            widget1.compute_point(widget2, sourcePoint);

        if (!found)
            return [0, 0];

        return [targetPoint.x, targetPoint.y];
    }

    coordinatesLocalToWindow(x, y, widget = null) {
        if (!widget)
            widget = this._container;

        const sourcePoint = new Graphene.Point({x, y});
        const [found, targetPoint] =
            widget.compute_point(this._window, sourcePoint);

        if (!found)
            return [0, 0];

        return [targetPoint.x, targetPoint.y];
    }

    coordinatesLocalToGlobal(x, y, widget = null) {
        const [X, Y] = this.coordinatesLocalToWindow(x, y, widget);

        return [X + this._x, Y + this._y];
    }

    _pointInRect(rect, x, y) {
        return Boolean(
            rect &&
            x >= rect.x &&
            x < rect.x + rect.width &&
            y >= rect.y &&
            y < rect.y + rect.height
        );
    }

    coordinatesBelongToThisGrid(X, Y) {
        return this._pointInRect(this.gridGlobalRectangle, X, Y);
    }

    coordinatesBelongToThisGridWindow(X, Y) {
        return this._pointInRect(this.windowGlobalRectangle, X, Y);
    }

    getGlobaltoLocalRectangle(gdkRectangle) {
        const [X, Y] =
            this.coordinatesGlobalToLocal(gdkRectangle.x, gdkRectangle.y);

        return new Gdk.Rectangle(
            {
                x: X,
                y: Y,
                width: gdkRectangle.width,
                height: gdkRectangle.height,
            }
        );
    }

    getCoordinatesOfGridContaining(X, Y, globalCoordinates = false) {
        // returns the local or global coordinates if requested,
        // of the local grid rectangle top left vertex that contains x, y

        if (this.coordinatesBelongToThisGrid(X, Y)) {
            const [x, y] = this.coordinatesGlobalToLocal(X, Y);
            const [localX, localY] = this._getGridLocalCoordinates(x, y);

            return globalCoordinates
                ? this.coordinatesLocalToGlobal(localX, localY)
                : [localX, localY];
        } else {
            return null;
        }
    }

    // Functions to query and set grid use by Icons and files

    _fileAtColumnRow(column, row) {
        if (this.Prefs.freePositionIcons)
            return null;

        return this._desktopManager.layoutManager.getItemAtCell(
            this._desktopIndex, column, row
        );
    }

    _fileAt(x, y) {
        if (!this.Prefs.freePositionIcons) {
            const [column, row] = this._getColumnRowFromLocal(x, y);

            return this._fileAtColumnRow(column, row);
        }

        const widgetAtPointer =
            this._container.pick(x, y, Gtk.PickFlags.DEFAULT);

        if (!widgetAtPointer || widgetAtPointer === this._container)
            return null;

        let widget = widgetAtPointer;
        while (widget && widget !== this._container) {
            const parent = widget.get_parent();
            if (parent === this._container) {
                if (this._fileItemsByContainer?.has(widget))
                    return this._fileItemsByContainer.get(widget);

                for (const fileItem of this._fileItems.keys()) {
                    if (fileItem.container === widget)
                        return fileItem;
                }
                return null;
            }
            widget = parent;
        }

        return null;
    }

    _isEmptyAt(column, row) {
        return this._desktopManager.layoutManager.isCellEmpty(
            this._desktopIndex, column, row
        );
    }

    _gridInUse(x, y) {
        // returns if the local grid containing local coordinates
        // x, y has a file assigned.
        const [placeX, placeY] = this._getColumnRowFromLocal(x, y);

        return !this._isEmptyAt(placeX, placeY);
    }

    // Apply calculated frames and track rendered actors. LayoutManager owns
    // placement decisions and cell reservations.
    // placement contains local/global coordinates, dimensions, spacing and
    // an optional cell annotation; no actors or placement preferences.
    // Return whether the frame was applied, so only accepted frames reserve
    // cells. Destruction remains this grid's responsibility.
    applyIconPlacement(fileItem, placement) {
        if (this._destroying)
            return false;

        const {
            localX, localY, globalX, globalY, width, height, spacing,
            cell,
        } = placement;

        fileItem.setCoordinates(
            globalX, globalY, width, height, spacing, this
        );
        this._container.put(fileItem.container, localX, localY);
        this._fileItems.set(fileItem, [localX, localY]);
        this._fileItemsByContainer?.set(fileItem.container, fileItem);

        fileItem.column = cell?.column ?? null;
        fileItem.row = cell?.row ?? null;
        const [normalizedX, normalizedY] =
            this.getNormalizedCoordinates(localX, localY);

        fileItem.savedCoordinates = [
            globalX, globalY, normalizedX, normalizedY, this._monitor,
        ];

        return true;
    }

    // Whether the item is placed on this grid and its window is mapped, so
    // that the item will receive a first paint.
    isItemDisplayed(fileItem) {
        return this._fileItems.has(fileItem) && this._window.get_mapped();
    }

    removeItem(fileItem) {
        if (this._fileItems.has(fileItem))
            this._fileItems.delete(fileItem);
        this._fileItemsByContainer?.delete(fileItem.container);

        this._desktopManager.layoutManager.removeItemFromGrid(
            this._desktopIndex, fileItem
        );

        this._container.remove(fileItem.container);
    }

    exportIconPlacements(originalPositions = null) {
        const placements = {};

        if (originalPositions) {
            for (const position of originalPositions) {
                const coordinates = position.savedCoordinates;

                if (!coordinates)
                    continue;

                const belongs = position.monitorIndex != null
                    ? position.monitorIndex === this.monitorIndex
                    : this.coordinatesBelongToThisGridWindow(...coordinates);

                if (!belongs)
                    continue;

                const [x, y] = this.coordinatesGlobalToLocal(...coordinates);
                placements[position.uri] = {x, y};
            }

            return placements;
        }

        for (const [fileItem, [x, y]] of this._fileItems) {
            if (fileItem.isStackMarker)
                continue;

            placements[fileItem.uri] = {x, y};
        }

        return placements;
    }

    makeTopLayerOnGrid(fileItem) {
        if (!this.Prefs.freePositionIcons)
            return;

        const [x, y] = this._fileItems.get(fileItem);

        this._container.remove(fileItem.container);
        this._container.put(fileItem.container, x, y);
    }

    getNormalizedCoordinates(x, y) {
        return [x / this.normalizedWidth, y / this.normalizedHeight];
    }

    setNormalizedCoordinates(x, y) {
        const newGlobalX = x * this.normalizedWidth;
        const newGlobalY = y * this.normalizedHeight;

        return [newGlobalX, newGlobalY];
    }

    // Temporary compatibility getters while occupancy/placement migrates.
    get _gridGeometry() {
        return this._desktopManager.layoutManager
            .getGridGeometry(this._desktopIndex);
    }

    get _elementWidth() {
        return this._gridGeometry.cellWidth;
    }

    get _elementHeight() {
        return this._gridGeometry.cellHeight;
    }

    // Scale used to convert window dimensions to desktop geometry units.
    get geometryScale() {
        return this._sizer;
    }

    get normalizedWidth() {
        return this._width;
    }

    get normalizedHeight() {
        return this._height;
    }

    get monitorIndex() {
        return this._monitor;
    }

    get index() {
        return this._desktopIndex;
    }

    get name() {
        return this._desktopName;
    }
};

const GridOverlay = GObject.registerClass(
class GridOverlay extends Gtk.Widget {
    constructor(grid) {
        super({can_target: false});
        this._grid = grid;

        this.connect('unmap', () => {
            this._snapshotReadyPromiseResolve?.(false);
        });
    }

    waitForNextSnapshot() {
        if (!this.get_mapped())
            return Promise.resolve(false);

        if (this._snapshotReadyPromiseResolve)
            return this._snapshotReadyPromise;

        // A covered window may miss the frame. Let the relayout continue.
        const timeout = GLib.timeout_source_new(250);

        this._snapshotReadyPromise = new Promise(resolve => {
            this._snapshotReadyPromiseResolve = resolve;
        }).finally(() => {
            this._snapshotReadyPromiseResolve = null;
            timeout.destroy();
        });

        timeout.set_callback(() => {
            this._snapshotReadyPromiseResolve?.(false);
            return GLib.SOURCE_REMOVE;
        });

        timeout.attach(null);

        this.queue_draw();
        return this._snapshotReadyPromise;
    }

    vfunc_snapshot(snapshot) {
        const width = this.get_width();
        const height = this.get_height();

        if (width <= 0 || height <= 0)
            return;

        this._grid._doDrawOnGrid(snapshot);

        // Ensure this widget contributes a node so the frame overwrites stale content.
        const rect = new Graphene.Rect();
        rect.init(0, 0, 1, 1);
        snapshot.append_color(
            new Gdk.RGBA({red: 0, green: 0, blue: 0, alpha: 0.001}),
            rect
        );

        this._snapshotReadyPromiseResolve?.(true);
    }
});

const DrawGrid =  class extends DisplayGrid {
    constructor(params) {
        super(params);

        this._drawArea = new GridOverlay(this);
        this._drawArea.set_size_request(this._windowWidth, this._windowHeight);
        this._sizeContainer(this._drawArea);
        this._overlay.add_overlay(this._drawArea);
        this._drawArea.set_can_target(false);
        this._drawArea.set_visible(true);
    }

    resizeWindow() {
        super.resizeWindow();
        this._drawArea.set_size_request(this._windowWidth, this._windowHeight);
    }

    resizeGrid() {
        super.resizeGrid();
        this._drawArea.set_size_request(this._windowWidth, this._windowHeight);
        this._sizeContainer(this._drawArea);
    }

    // Functions for drawing on the grid

    highLightGridAt(x, y) {
        const globalCoordinates = false;
        const selected = this.getCoordinatesOfGridContaining(x, y, globalCoordinates);
        // Outside the grid (margins) there is no cell to highlight.
        this._selectedList = selected ? [selected] : null;
        this.updateOverlay();
    }

    unHighLightGrids() {
        this._selectedList = null;
        this.updateOverlay();
    }

    updateOverlay() {
        this._drawArea.queue_draw();
    }

    _doDrawOnGrid(snapshot) {
        this._doDrawRubberBand(snapshot);
        this._doDrawDropRectangles(snapshot);
    }

    _doDrawRubberBand(snapshot) {
        if (!this._dragManager.rubberBand ||
            !this._dragManager.selectionRectangle ||
            !this.gridGlobalRectangle
            .intersect(this._dragManager.selectionRectangle)[0]
        )
            return;

        const [xInit, yInit] =
            this.coordinatesGlobalToLocal(
                this._dragManager.x1,
                this._dragManager.y1
            );

        const [xFin, yFin] =
            this.coordinatesGlobalToLocal(
                this._dragManager.x2,
                this._dragManager.y2
            );

        const width = xFin - xInit;
        const height = yFin - yInit;

        const fillColor = new Gdk.RGBA({
            red: this.Prefs.selectColor.red,
            green: this.Prefs.selectColor.green,
            blue: this.Prefs.selectColor.blue,
            alpha: 0.15,
        });

        const outlineColor = new Gdk.RGBA({
            red: this.Prefs.selectColor.red,
            green: this.Prefs.selectColor.green,
            blue: this.Prefs.selectColor.blue,
            alpha: 1.0,
        });

        this._roundedRectangleDraw(
            xInit,
            yInit,
            width,
            height,
            snapshot,
            fillColor,
            outlineColor
        );
    }

    _doDrawDropRectangles(snapshot) {
        if (!this.Prefs.showDropPlace || this._selectedList === null)
            return;

        const fillColor = new Gdk.RGBA({
            red: 1.0 - this.Prefs.selectColor.red,
            green: 1.0 - this.Prefs.selectColor.green,
            blue: 1.0 - this.Prefs.selectColor.blue,
            alpha: 0.4,
        });

        const outlineColor = new Gdk.RGBA({
            red: 1.0 - this.Prefs.selectColor.red,
            green: 1.0 - this.Prefs.selectColor.green,
            blue: 1.0 - this.Prefs.selectColor.blue,
            alpha: 1.0,
        });

        for (const [x, y] of this._selectedList) {
            this._rectangleDraw(
                x, y,
                this._elementWidth,
                this._elementHeight,
                snapshot,
                fillColor,
                outlineColor
            );
        }
    }

    _rectangleDraw(x, y, width, height, snapshot, fillColor, outlineColor) {
        const rect = new Graphene.Rect();
        rect.init(x + 0.5, y + 0.5, width, height);

        snapshot.append_color(fillColor, rect);

        const rr = new Gsk.RoundedRect();
        const zero = new Graphene.Size();
        zero.init(0, 0);
        rr.init(rect, zero, zero, zero, zero);

        snapshot.append_border(
            rr,
            [0.5, 0.5, 0.5, 0.5],
            [outlineColor, outlineColor, outlineColor, outlineColor]
        );
    }

    _roundedRectangleDraw(x, y, width, height, snapshot, fillColor, outlineColor) {
        const cornerRadius = 5;

        const isSquare = width === height;
        const tooLarge = cornerRadius * 2 > Math.min(width, height);

        const useSquareCorners = cornerRadius <= 0 || isSquare || tooLarge;

        const radius =
            useSquareCorners
                ? 0
                : Math.min(cornerRadius, width / 2, height / 2);

        const rect = new Graphene.Rect();
        rect.init(x, y, width, height);

        const size = new Graphene.Size();
        size.init(radius, radius);

        const rr = new Gsk.RoundedRect();
        rr.init(rect, size, size, size, size);

        if (radius > 0) {
            snapshot.push_rounded_clip(rr);
            snapshot.append_color(fillColor, rect);
            snapshot.pop();
        } else {
            snapshot.append_color(fillColor, rect);
        }

        snapshot.append_border(
            rr,
            [1.0, 1.0, 1.0, 1.0],
            [outlineColor, outlineColor, outlineColor, outlineColor]
        );
    }
};


const ControlGrid = class extends DrawGrid {
    constructor(params) {
        super(params);
        this.dragIsOverGrid = false;
        this._addDragControllers();
    }

    destroy() {
        this.stopDragHandling();
        super.destroy();
    }

    stopDragHandling() {
        this._stopSpringLoadedTimer();
        this.dragIsOverGrid = false;

        if (this._dragPrepareId) {
            this.gridDragController.disconnect(this._dragPrepareId);
            this.gridDragController.disconnect(this._dragBeginId);
            this.gridDragController.disconnect(this._dragCancelId);
            this.gridDragController.disconnect(this._dragEndId);
            this._dragPrepareId = 0;
            this._dragBeginId = 0;
            this._dragCancelId = 0;
            this._dragEndId = 0;
        }
        if (this._dropAcceptId) {
            this.gridDropController.disconnect(this._dropAcceptId);
            this.gridDropController.disconnect(this._dropEnterId);
            this.gridDropController.disconnect(this._dropMotionId);
            this.gridDropController.disconnect(this._dropLeaveId);
            this.gridDropController.disconnect(this._dropId);
            this._dropAcceptId = 0;
            this._dropEnterId = 0;
            this._dropMotionId = 0;
            this._dropLeaveId = 0;
            this._dropId = 0;
        }
        if (this._dropControllerMotionId) {
            this.gridDropControllerMotion.disconnect(this._dropControllerMotionId);
            this._dropControllerMotionId = 0;
        }

        this._dropSession?.destroy();
        this._dropSession = null;
    }

    receiveLeave() {
        this._stopSpringLoadedTimer();
        this._window.queue_draw();
        this._dragManager.onDragLeave();
    }

    receiveMotion(x, y, global) {
        // Global coordinates are snapped in grid-local space like local ones.
        if (global)
            [x, y] = this.coordinatesGlobalToLocal(x, y);

        [x, y] = this._desktopManager.layoutManager.snapDragPosition(
            this._desktopIndex, x, y
        );

        const [X, Y] = this.coordinatesLocalToGlobal(x, y);

        this._dragManager.onDragMotion(X, Y);
    }

    refreshDrag(selectedList, ox, oy) {
        if (!this.Prefs.showDropPlace)
            return;

        if (selectedList === null) {
            this._selectedList = null;
            this.updateOverlay();

            return;
        }

        let newSelectedList = [];

        for (let [x, y] of selectedList) {
            x += this._elementWidth / 2;
            y += this._elementHeight / 2;
            x += ox;
            y += oy;

            const r = this.getCoordinatesOfGridContaining(x, y);

            if (r &&
                !isNaN(r[0]) &&
                !isNaN(r[1]) &&
                (!this._gridInUse(r[0], r[1]) ||
                this._fileAt(r[0], r[1])?.isSelected)
            )
                newSelectedList.push(r);
        }

        if (newSelectedList.length === 0) {
            if (this._selectedList !== null) {
                this._selectedList = null;
                this.updateOverlay();
            }

            return;
        }

        if (this._selectedList !== null) {
            if ((newSelectedList[0][0] === this._selectedList[0][0]) &&
                (newSelectedList[0][1] === this._selectedList[0][1])
            )
                return;
        }

        this._selectedList = newSelectedList;
        this.updateOverlay();
    }

    // Private methods

    _addDragControllers() {
        // Bubble-phase controller: delivers key events to DesktopManager for actions
        this._eventKey = Gtk.EventControllerKey.new();
        this._eventKey.set_propagation_phase(Gtk.PropagationPhase.BUBBLE);
        this._window.add_controller(this._eventKey);

        // Capture-phase controller: only caches modifier state, does not invoke actions
        this._eventKeyState = Gtk.EventControllerKey.new();
        this._eventKeyState.set_propagation_phase(Gtk.PropagationPhase.CAPTURE);
        this._window.add_controller(this._eventKeyState);

        this._eventKey.connect(
            'key-pressed',
            this._onKeyPress.bind(this)
        );

        this._eventKeyState.connect(
            'key-pressed',
            this._onModifierUpdate.bind(this)
        );

        this._eventKeyState.connect(
            'key-released',
            this._onModifierClear.bind(this)
        );

        this._eventMotion = Gtk.EventControllerMotion.new();
        this._eventMotion.set_propagation_phase(Gtk.PropagationPhase.BUBBLE);
        this._container.add_controller(this._eventMotion);

        this._eventMotion.connect(
            'motion',
            (actor, x, y) => {
                if (!this._dragManager.rubberBand)
                    return false;

                const [X, Y] = this.coordinatesLocalToGlobal(x, y);
                this._dragManager.onMotion(X, Y);
                return false;
            }
        );

        this._buttonClick = new Gtk.GestureClick({button: 0});
        this._buttonClick.set_propagation_phase(Gtk.PropagationPhase.BUBBLE);
        this._container.add_controller(this._buttonClick);
        this._buttonLongClick = new Gtk.GestureLongPress({button: 0});
        this._buttonLongClick.set_propagation_phase(Gtk.PropagationPhase.BUBBLE);
        this._container.add_controller(this._buttonLongClick);

        this._buttonClick.set_exclusive(true);
        this._buttonLongClick.set_exclusive(true);
        this._buttonClick.group(this._buttonLongClick);
        this._longHandled = false;

        this._buttonLongClick.connect('pressed', (actor, x, y) => {
            this._longHandled = true;
            this._doGestureLongPress(actor, x, y);
        });

        this._buttonLongClick.connect('cancelled', _actor => {
            this._longHandled = false;
        });

        this._buttonClick.connect('pressed', (actor, nPress, x, y) => {
            this._doGesturePress(actor, nPress, x, y);
        });

        this._buttonClick.connect('released', (actor, nPress, x, y) => {
            if (this._longHandled) {
                this._longHandled = false;
                return;
            }

            this._doGestureRelease(actor, nPress, x, y);
        });

        this._setDropDestination(this._container);
        this._setDragSource(this._container);
    }

    _onKeyPress(actor, keyval, keycode, state)  {
        return this._desktopManager.onKeyPress(
            keyval,
            keycode,
            state,
            this
        );
    }

    _onModifierUpdate(_actor, _keyval, _keycode, state) {
        this._desktopManager.updateModifierState(state);
    }

    _onModifierClear() {
        this._desktopManager.clearModifierState();
    }

    _doGestureLongPress(actor, x, y) {
        const button = actor.get_current_button();
        const state = this._buttonClick.get_current_event_state();
        const isCtrl = (state & Gdk.ModifierType.CONTROL_MASK) !== 0;
        const isShift = (state & Gdk.ModifierType.SHIFT_MASK) !== 0;
        const [X, Y] = this.coordinatesLocalToGlobal(x, y);

        const clickItem = this._fileAt(x, y);
        const clickItemClickable = this._clickItemClickable(clickItem, X, Y);

        if (clickItemClickable) {
            clickItem
            ._onLongPressButton(actor, X, Y, x, y, isShift, isCtrl);
            return;
        }

        this._desktopManager
            .onLongPressButton(X, Y, x, y, button, isShift, isCtrl, this);
    }

    _clickItemClickable(clickedItem, X, Y) {
        if (!clickedItem)
            return false;

        const contains = rect => Boolean(
            rect &&
            X >= rect.x &&
            X < rect.x + rect.width &&
            Y >= rect.y &&
            Y < rect.y + rect.height
        );

        return contains(clickedItem.iconRectangle) ||
            contains(clickedItem.labelRectangle);
    }

    _doGesturePress(actor, nPress, x, y) {
        if (this._desktopManager.closePopUps())
            return;

        const button = actor.get_current_button();
        const timestamp = actor.get_current_event_time();
        const state = this._buttonClick.get_current_event_state();
        const isCtrl = (state & Gdk.ModifierType.CONTROL_MASK) !== 0;
        const isShift = (state & Gdk.ModifierType.SHIFT_MASK) !== 0;
        const [X, Y] = this.coordinatesLocalToGlobal(x, y);

        const clickItem = this._fileAt(x, y);

        if (clickItem && this._clickItemClickable(clickItem, X, Y)) {
            clickItem
                ._onPressButton(
                    actor,
                    nPress,
                    X, Y,
                    x, y,
                    isShift,
                    isCtrl,
                    timestamp
                );
            return;
        }

        this._desktopManager
            .onPressButton(X, Y, x, y, button, isShift, isCtrl, this, timestamp);
    }

    async _doGestureRelease(actor, nPress, x, y) {
        const button = actor.get_current_button();
        const state = this._buttonClick.get_current_event_state();
        const isCtrl = (state & Gdk.ModifierType.CONTROL_MASK) !== 0;
        const isShift = (state & Gdk.ModifierType.SHIFT_MASK) !== 0;
        const [X, Y] = this.coordinatesLocalToGlobal(x, y);

        const clickItem = this._fileAt(x, y);
        const clickItemClickable = this._clickItemClickable(clickItem, X, Y);

        if (clickItemClickable && !this._dragManager.rubberBand) {
            clickItem._onReleaseButton(
                actor, nPress, X, Y, x, y, isShift, isCtrl);
            return;
        }

        this._dragManager.onReleaseButton();

        await this._desktopManager
            .onReleaseButton(X, Y, x, y, button, isShift, isCtrl, this)
            .catch(logError);
    }

    _setDropDestination(widget) {
        this.gridDropController = new Gtk.DropTargetAsync();
        this._dropSession = new this._desktopManager.DropSession(
            this.gridDropController,
            this._desktopManager
        );
        this.gridDropController.set_actions(
            this._dropSession.supportedDropActions
        );

        // Parameterized MIME names cannot be enumerated ahead of time.
        // The accept handler filters all offers, including exact
        // source-supplied filename tokens.
        this.gridDropController.set_formats(null);

        this._dropAcceptId = this.gridDropController.connect(
            'accept',
            (_actor, drop) => this._dropSession.accept(drop)
        );

        this._dropEnterId = this.gridDropController.connect(
            'drag-enter',
            (_actor, drop) => this._beginDropHover(drop)
        );

        this._dropMotionId = this.gridDropController.connect(
            'drag-motion',
            (_actor, drop, x, y) => this._updateDropHover(drop, x, y)
        );

        this._dropLeaveId = this.gridDropController.connect(
            'drag-leave',
            (_actor, drop) => this._endDropHover(drop)
        );

        this._dropId = this.gridDropController.connect(
            'drop',
            (_actor, drop, x, y) => this._routeDroppedData(drop, x, y)
        );

        widget.add_controller(this.gridDropController);

        this.gridDropControllerMotion = new Gtk.DropControllerMotion();

        this._dropControllerMotionId = this.gridDropControllerMotion.connect(
            'motion',
            (actor, x, y) => {
                if (!this.gridDropControllerMotion.is_pointer) {
                    const fileItem = this._fileAt(x, y);

                    if (fileItem && fileItem.dropCapable) {
                        this._dragManager.clearDropTargetHighlight();
                        fileItem.highLightDropTarget();
                    } else {
                        this._dragManager.clearDropTargetHighlight();
                    }

                    if (fileItem && (fileItem.isDirectory || fileItem.isDrive))
                        this._startSpringLoadedTimer(fileItem);
                    else
                        this._stopSpringLoadedTimer();
                } else {
                    this._dragManager.clearDropTargetHighlight();
                    this._stopSpringLoadedTimer();
                }
            }
        );

        widget.add_controller(this.gridDropControllerMotion);
    }

    _beginDropHover(drop) {
        this.dragIsOverGrid = true;
        return this._dropSession.enter(drop);
    }

    _updateDropHover(drop, x, y) {
        const destination = this._findDropDestination(x, y);

        this.receiveMotion(x, y, false);
        return this._dropSession.motion(drop, destination);
    }

    _findDropDestination(x, y) {
        const fileItem = this._fileAt(x, y);
        const globalCoordinates = this.coordinatesLocalToGlobal(x, y);

        return {
            fileItem,
            localPosition: [x, y],
            globalPosition: globalCoordinates,
        };
    }

    _endDropHover(drop) {
        this._dropSession.leave(drop);
        this.dragIsOverGrid = false;
        this.receiveLeave();
    }

    _routeDroppedData(drop, x, y) {
        const session = this._dropSession;
        const pointerDestination = this._findDropDestination(x, y);
        const effectiveDestination = session.resolveEffectiveDestination(
            drop,
            pointerDestination
        );

        if (!session.canDropOn(effectiveDestination)) {
            this._dropSession.release(drop);
            return false;
        }

        const selectedAction = session.selectedAction;
        if (session.route ===
            this.Enums.DndOfferRoute.INTERNAL_DESKTOP_ITEMS &&
            !effectiveDestination.fileItem &&
            selectedAction === Gdk.DragAction.MOVE) {
            return this._moveDroppedDesktopIcons(
                drop,
                effectiveDestination,
                selectedAction
            );
        }

        const dropContext = session.dropContext;

        // Start the asynchronous read → selected action → native finish chain.
        // `void` explicitly discards the returned Promise; the GTK handler
        // returns without awaiting its completion.
        void this._completeAcceptedDrop(dropContext);

        // True means that we accepted responsibility for finishing the drop;
        // it does not mean that the asynchronous operation has finished yet.
        return true;
    }

    _moveDroppedDesktopIcons(drop, destination, selectedAction) {
        const [xOrigin, yOrigin] =
            this._dragManager.dragItem.getCoordinates().slice(0, 3);
        const [X, Y] = this._dropOperations.desktopPositionForDrop(
            destination.globalPosition
        );

        this._dragManager.doMoveWithDragAndDrop(xOrigin, yOrigin, X, Y);
        this._dropSession.completeDrop(drop, selectedAction);
        this.receiveLeave();
        return true;
    }

    async _completeAcceptedDrop(dropContext) {
        const session = this._dropSession;
        const noAction = Gdk.DragAction.NONE ?? 0;
        let performedAction = noAction;
        try {
            const dropContents = await session.readDropContents(dropContext);
            performedAction = await this._performSelectedDropAction(
                dropContext,
                dropContents
            ) ?? noAction;
        } catch (e) {
            session.reportDropError(dropContext, e);
        } finally {
            const ownsDropFeedback = !session.drop ||
                session.drop === dropContext.drop;
            try {
                session.completeDrop(dropContext.drop, performedAction);
            } finally {
                if (ownsDropFeedback && this._dropSession === session)
                    this._clearDropFeedback();
            }
        }
    }

    _performSelectedDropAction(dropContext, dropContents) {
        if (dropContext.cancellable.is_cancelled())
            return Gdk.DragAction.NONE ?? 0;

        const {drop, effectiveDestination, selectedAction} = dropContext;

        if (dropContents.type ===
            this.Enums.DropContentsType.FILE_REFERENCES) {
            return this._routeFileReferences(
                drop,
                dropContents,
                effectiveDestination,
                selectedAction
            );
        }

        return this._dropOperations.createDroppedContent(
            dropContents,
            effectiveDestination
        );
    }

    _routeFileReferences(drop, fileReferences, destination, selectedAction) {
        const {fileItem, localPosition, globalPosition} = destination;
        const [x, y] = localPosition;
        const [X, Y] = globalPosition;
        const event = {
            parentWindow: this._window,
            timestamp: Gdk.CURRENT_TIME,
        };
        const isInAppDrag = drop.get_drag() !== null;
        const sharedArguments = [
            fileReferences.references,
            fileReferences.format,
            selectedAction,
            isInAppDrag,
            event,
            this._dragManager.dragItem,
        ];

        if (fileItem) {
            return fileItem.receiveDrop(
                X,
                Y,
                x,
                y,
                ...sharedArguments
            ).catch(e => console.error(e));
        }

        return this._receiveDrop(
            x,
            y,
            ...sharedArguments
        ).catch(e => console.error(e));
    }

    async _receiveDrop(
        x, y,
        fileReferences,
        referenceFormat,
        gdkDropAction,
        isInAppDrag,
        event,
        dragItem
    ) {
        const [X, Y] = this.coordinatesLocalToGlobal(x, y);
        this._dragManager.onDragLeave();

        if (referenceFormat === this.Enums.DndTargetInfo.DING_ICON_LIST &&
            gdkDropAction === Gdk.DragAction.MOVE) {
            const [originX, originY] = dragItem.getCoordinates().slice(0, 3);
            const [dropX, dropY] =
                this._dropOperations.desktopPositionForDrop([X, Y]);
            this._dragManager.doMoveWithDragAndDrop(
                originX,
                originY,
                dropX,
                dropY
            );
            return Gdk.DragAction.MOVE;
        }

        const returnAction =
            await this._dropOperations
                .handleFileDrop(
                    [X, Y],
                    fileReferences,
                    referenceFormat,
                    gdkDropAction,
                    isInAppDrag,
                    event
                )
                .catch(e => console.error(e));
        return returnAction;
    }

    _clearDropFeedback() {
        this.receiveLeave();
    }

    _startSpringLoadedTimer(fileItem) {
        if (!this.Prefs.openFolderOnDndHover)
            return;

        if (this._dragManager.dragItem?.uri === fileItem.uri) {
            this._stopSpringLoadedTimer();
            return;
        }

        if (this.directoryOpenTimer) {
            if (this._springLoadedUri === fileItem.uri)
                return;

            this._stopSpringLoadedTimer();
        }

        this._springLoadedUri = fileItem.uri;
        this.directoryOpenTimer =
            GLib.timeout_add(
                GLib.PRIORITY_DEFAULT,
                this.Enums.DND_HOVER_TIMEOUT,
                () => {
                    const context =
                        Gdk.Display.get_default()
                        .get_app_launch_context();

                    context.set_timestamp(Gdk.CURRENT_TIME);

                    try {
                        Gio.AppInfo.launch_default_for_uri(
                            fileItem.uri,
                            context
                        );
                    } catch (e) {
                        console.error(e, `Error opening ${fileItem.uri}` +
                            ` in GNOME Files: ${e.message}`);
                    }

                    this.directoryOpenTimer = 0;
                    this._springLoadedUri = null;
                    return GLib.SOURCE_REMOVE;
                }
            );
    }

    _stopSpringLoadedTimer() {
        if (this.directoryOpenTimer)
            GLib.Source.remove(this.directoryOpenTimer);

        this.directoryOpenTimer = 0;
        this._springLoadedUri = null;
    }

    _setDragSource(widget) {
        const widgetDragController = Gtk.DragSource.new();
        this.gridDragController = widgetDragController;
        let clickItem;

        this._dragPrepareId = widgetDragController.connect(
            'prepare',
            (_actor, x, y) => {
                clickItem = this._fileAt(x, y);
                if (!clickItem)
                    return null;

                const hotspot = this._coordinatesWidgetToWidget(
                    x, y,
                    this._container,
                    clickItem._icon
                ).map(f => Math.floor(Math.max(0, f)));

                return this._dragManager.prepareDrag(
                    widgetDragController, clickItem, hotspot
                );
            }
        );

        this._dragBeginId = widgetDragController.connect(
            'drag-begin',
            () => this._dragManager.onDragBegin(clickItem)
        );

        this._dragCancelId = widgetDragController.connect(
            'drag-cancel',
            (_actor, _drag, reason) => this._dragManager.onDragCancel(reason)
        );

        this._dragEndId = widgetDragController.connect(
            'drag-end',
            () => this._dragManager.onDragEnd(clickItem)
        );

        widget.add_controller(widgetDragController);
    }
};

/* A Picture that can translate itself at paint time (render-only) */
const OffsetPicture = GObject.registerClass({
    Properties: {
        'tx': GObject.ParamSpec.double('tx', 'tx', 'translate x',
            GObject.ParamFlags.READWRITE | GObject.ParamFlags.EXPLICIT_NOTIFY,
            -1e6, 1e6, 0.0),
        'ty': GObject.ParamSpec.double('ty', 'ty', 'translate y',
            GObject.ParamFlags.READWRITE | GObject.ParamFlags.EXPLICIT_NOTIFY,
            -1e6, 1e6, 0.0),
        'scale':  GObject.ParamSpec.double('scale', '', '',
            GObject.ParamFlags.READWRITE, 0.5, 2.0, 1.0),
        'pivot-x': GObject.ParamSpec.double('pivot-x', '', '',
            GObject.ParamFlags.READWRITE, -1e6, 1e6, 0),
        'pivot-y': GObject.ParamSpec.double('pivot-y', '', '',
            GObject.ParamFlags.READWRITE, -1e6, 1e6, 0),
    },
}, class OffsetPicture extends Gtk.Picture {
    constructor(props = {}) {
        super(
            Object.assign({
                hexpand: false,
                vexpand: false,
                halign: Gtk.Align.START,
                valign: Gtk.Align.START,
                can_target: false,
            },
            props)
        );
        this._tx = 0.0;
        this._ty = 0.0;
        this._scale = 1.0;
        this._pivot_x = 0.0;
        this._pivot_y = 0.0;
    }

    get tx() {
        return this._tx;
    }

    set tx(v) {
        v = Number(v);
        if (v !== this._tx) {
            this._tx = v;
            this.notify('tx');
            this.queue_draw();
        }
    }

    get ty() {
        return this._ty;
    }

    set ty(v) {
        v = Number(v);
        if (v !== this._ty) {
            this._ty = v;
            this.notify('ty');
            this.queue_draw();
        }
    }

    get scale() {
        return this._scale;
    }

    set scale(v) {
        v = Number(v);
        if (v !== this._scale) {
            this._scale = v;
            this.notify('scale');
            this.queue_draw();
        }
    }

    get pivot_x() {
        return this._pivot_x;
    }

    set pivot_x(v) {
        v = Number(v);
        if (v !== this._pivot_x) {
            this._pivot_x = v;
            this.notify('pivot-x');
            this.queue_draw();
        }
    }

    get pivot_y() {
        return this._pivot_y;
    }

    set pivot_y(v) {
        v = Number(v);
        if (v !== this._pivot_y) {
            this._pivot_y = v;
            this.notify('pivot-y');
            this.queue_draw();
        }
    }

    vfunc_snapshot(snapshot) {
        const width = this.get_width();
        const height = this.get_height();
        if (width <= 0 || height <= 0)
            return;

        snapshot.save();
        try {
            const rect = new Graphene.Rect();
            rect.init(0, 0, width, height);
            snapshot.push_clip(rect);
            try {
                snapshot.translate(
                    new Graphene.Point({x: this._tx, y: this._ty}));
                snapshot.translate(
                    new Graphene.Point({x: this.pivot_x, y: this.pivot_y}));
                snapshot.scale(this.scale, this.scale);
                snapshot.translate(
                    new Graphene.Point({x: -this.pivot_x, y: -this.pivot_y}));

                super.vfunc_snapshot(snapshot);
            } finally {
                snapshot.pop();
            }
        } finally {
            snapshot.restore();
        }
    }
});

// Adds an auxiliary fixed layer that can sit above/below the icon grid.
const WidgetGrid = class extends ControlGrid {
    constructor(params) {
        super(params);
        this._selectedWidget = null;   // instanceId
        this._draggedWidget = null;    // instanceId
        // Pending only until the pointer moves far enough to count as a drag.
        this._pendingChromeDrag = null;
        // Small pointer jitter should not steal clicks from draggable chrome.
        this._chromeDragThreshold = 5;
        this.widgetGridEnabled = false;
        this._gridSize = this.Enums.WIDGET_GRID_SIZE;

        this._widgetContainer = new Gtk.Fixed();
        this._rootFixed.put(this._widgetContainer, 0, 0);
        this.resizeGrid();
        this._widgetContainer.set_name('widget-container');
        this._widgetContainer.set_focusable(true);
        this._widgetContainerOnTop = true;
        this.lowerWidgetContainer();

        const drag = new Gtk.GestureDrag({button: 1});
        drag.set_propagation_phase(Gtk.PropagationPhase.CAPTURE);
        this._widgetContainer.add_controller(drag);

        // Click gesture: used only to track selection + click radius
        const click = new Gtk.GestureClick({button: 0});
        click.set_propagation_phase(Gtk.PropagationPhase.CAPTURE);
        this._widgetContainer.add_controller(click);

        const contextClick = new Gtk.GestureClick({button: 3});
        contextClick.set_propagation_phase(Gtk.PropagationPhase.CAPTURE);
        this._widgetContainer.add_controller(contextClick);

        click.set_exclusive(true);
        drag.set_exclusive(true);
        click.group(drag);

        drag.connect('drag-begin', this._onWidgetMoveDragBegin.bind(this));
        drag.connect('drag-update', this._onWidgetMoveDragUpdate.bind(this));
        drag.connect('drag-end', this._onWidgetMoveDragEnd.bind(this));
        click.connect('pressed', this._onClick.bind(this));
        click.connect('released', this._onClickRelease.bind(this));
        contextClick.connect('pressed', this._onWidgetContextMenu.bind(this));
    }

    destroy() {
        if (this._widgetContainerOnTop) {
            this._widgetContainerOnTop = false;
            this._mainapp.set_accels_for_action('app.lowerWidgetLayer', []);
        }
        super.destroy();
    }

    get widgetContainer() {
        return this._widgetContainer;
    }

    isWidgetContainerOnTop() {
        return this._widgetContainerOnTop;
    }

    raiseWidgetContainer() {
        this._setWidgetContainerLayer(true);
    }

    lowerWidgetContainer() {
        this._setWidgetContainerLayer(false);
    }

    setWidgetContainerOnTop(onTop = true) {
        this._setWidgetContainerLayer(onTop);
    }

    toggleWidgetLayer() {
        this.setWidgetContainerOnTop(!this._widgetContainerOnTop);
    }

    restoreWidgetLayerFocus() {
        if (!this._widgetContainerOnTop)
            return;

        this._window.present();

        if (this._widgetContainer.grab_focus())
            return;

        this._window.grab_focus();
    }

    resizeWindow() {
        super.resizeWindow();
        this._widgetContainer.set_size_request(
            this._width,
            this._height
        );
        this._sizeContainer(this._widgetContainer);
    }

    resizeGrid() {
        super.resizeGrid();
        this._widgetContainer.set_size_request(
            this._width,
            this._height
        );
        this._sizeContainer(this._widgetContainer);
    }

    _setWidgetContainerLayer(onTop) {
        if (onTop === this._widgetContainerOnTop)
            return;

        this._widgetContainerOnTop = onTop;

        if (onTop) {
        // Widgets above icons (edit mode)
        // Draw order: icons (bottom), widgets (top)

            // Reorder without unparenting:
            // place widgetContainer after container in _rootFixed
            this._widgetContainer.insert_after(this._rootFixed, this._container);

            this._widgetContainer.add_css_class('widgets-on-top');
            this._window.add_css_class('widgets-on-top');

            // Input: widget layer active, icons inert
            this._container.opacity = 0.05;
            this._container.set_can_target(false);
            this._widgetContainer.set_can_target(true);
            this._desktopManager.unselectAll();
            this._desktopManager.closeFocusStealingWindows();
            this._mainapp.set_accels_for_action(
                'app.lowerWidgetLayer',
                ['Escape']
            );

            this.restoreWidgetLayerFocus();
        } else {
        // Icons above widgets (normal mode)
        // Draw order: widgets (bottom), icons (top)

            // Reorder the other way: container after widgetContainer
            this._container.insert_after(this._rootFixed, this._widgetContainer);

            this._widgetContainer.remove_css_class('widgets-on-top');
            this._window.remove_css_class('widgets-on-top');

            // Input: icons active, widget layer background only
            this._container.opacity = 1.0;
            this._container.set_can_target(true);
            this._widgetContainer.set_can_target(false);

            this._desktopManager.widgetManager?.clearSelectedInstance();
            this._mainapp.set_accels_for_action('app.lowerWidgetLayer', []);
        }

        this._desktopManager.widgetManager
            ?.handleWidgetContainerLayerChange(this.monitorIndex, this._widgetContainerOnTop);
    }

    _onWidgetContextMenu(gesture, _nPress, x, y) {
        if (!this._widgetContainerOnTop)
            return;

        if (this._findWidgetAt(x, y))
            return;

        gesture.set_state(Gtk.EventSequenceState.CLAIMED);

        const menu = new Gio.Menu();
        menu.append(_('Back to Desktop'), 'app.lowerWidgetLayer');
        menu.append(_('Toggle Widget Grid'), 'app.toggleWidgetGrid');
        menu.append(_('Add Widget...'), 'app.addWidget');

        const popover = Gtk.PopoverMenu.new_from_model(menu);
        popover.set_parent(this._widgetContainer);
        popover.set_pointing_to(new Gdk.Rectangle({x, y, width: 1, height: 1}));
        popover.set_has_arrow(false);
        popover.popup();
        popover.connect('closed', () => {
            GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                popover.unparent();
                return GLib.SOURCE_REMOVE;
            });
        });
    }

    _onKeyPress(actor, keyval, keycode, state)  {
        if (this._widgetContainerOnTop)
            return true;

        return super._onKeyPress(actor, keyval, keycode, state);
    }

    beginWidgetMove(instanceId, startX, startY, allowChrome = false) {
        this.restoreWidgetLayerFocus();
        this._dragStartX = startX;
        this._dragStartY = startY;
        this._selectedWidget = instanceId;

        this._draggedWidget = this._findWidgetByInstanceId(instanceId);

        this._dragPointerOffsetX = 0;
        this._dragPointerOffsetY = 0;

        if (!this._draggedWidget ||
            (!allowChrome && this._isWidgetChromeActor(this._draggedWidget)))
            return false;

        const frame =
            this._desktopManager.widgetManager.getInstanceFrame(instanceId);

        if (frame) {
            this._dragPointerOffsetX = startX - frame.x;
            this._dragPointerOffsetY = startY - frame.y;
        }

        if (this._selectedWidget === instanceId)
            this._desktopManager.widgetManager.hideSelectionChromeDuringDrag();

        this._setWidgetDraggingState(true);
        return true;
    }

    _onWidgetMoveDragBegin(gesture, startX, startY) {
        const target = this._findWidgetAt(startX, startY);
        if (!target)
            return;

        if (!this._isWidgetDraggableChromeActor(target))
            return;

        const instanceId = target.widgetInstanceId;
        if (!instanceId)
            return;

        // Record the chrome press; actual drag start waits for movement.
        this._pendingChromeDrag = {
            instanceId,
            startX,
            startY,
        };
    }

    _onWidgetMoveDragUpdate(gesture, offsetX, offsetY) {
        if (this._pendingChromeDrag) {
            // Ignore small jitter until the pointer has moved far enough
            // to count as a real drag. This will reliably deliver clicks
            // to the underlying chrome as we are using a grouped controllers
            const dist = offsetX * offsetX + offsetY * offsetY;
            const threshold =
                this._chromeDragThreshold * this._chromeDragThreshold;
            if (dist < threshold)
                return;

            const started = this.beginWidgetMove(
                this._pendingChromeDrag.instanceId,
                this._pendingChromeDrag.startX,
                this._pendingChromeDrag.startY,
                true
            );

            if (!started) {
                this._pendingChromeDrag = null;
                gesture.set_state(Gtk.EventSequenceState.DENIED);
                return;
            }

            gesture.set_state(Gtk.EventSequenceState.CLAIMED);
            this._pendingChromeDrag = null;
        }

        this.updateWidgetMove(offsetX, offsetY);
    }

    _onWidgetMoveDragEnd(_gesture, offsetX, offsetY) {
        const draggedChrome = this._draggedWidget &&
            this._isWidgetDraggableChromeActor(this._draggedWidget);
        this.endWidgetMove(offsetX, offsetY);
        if (draggedChrome)
            this._desktopManager.widgetManager.clearSelectedInstance();

        this.click = null;
        this._pendingChromeDrag = null;
    }

    _findWidgetAt(lx, ly) {
        const picked =
            this._widgetContainer.pick(lx, ly, Gtk.PickFlags.DEFAULT);

        return this._widgetFromPickedActor(picked);
    }

    _widgetFromPickedActor(picked) {
        if (!picked)
            return null;

        // We only want to return a direct child in widgetContainer,
        let w = picked;
        while (w && w !== this._widgetContainer) {
            if (w.get_parent() === this._widgetContainer)
                return w;

            w = w.get_parent();
        }

        return null;
    }

    _findWidgetByInstanceId(instanceId) {
        if (!instanceId)
            return null;

        let child = this._widgetContainer.get_first_child();
        while (child) {
            if (child.widgetInstanceId === instanceId)
                return child;

            child = child.get_next_sibling();
        }

        return null;
    }

    updateWidgetMove(offsetX, offsetY) {
        if (!this._draggedWidget)
            return;

        const lx = this._dragStartX + offsetX;
        const ly = this._dragStartY + offsetY;
        this._moveDraggedWidgetToPointer(lx, ly);
    }

    _getWidgetSnappedPosition(lx, ly) {
        let newLocalX = Math.round(lx / this._gridSize) * this._gridSize;
        let newLocalY = Math.round(ly / this._gridSize) * this._gridSize;
        newLocalX = Math.max(0, Math.min(newLocalX, this._width - this._gridSize));
        newLocalY = Math.max(0, Math.min(newLocalY, this._height - this._gridSize));
        return [newLocalX, newLocalY];
    }

    endWidgetMove(offsetX, offsetY) {
        if (!this._draggedWidget)
            return;

        const lx = this._dragStartX + offsetX;
        const ly = this._dragStartY + offsetY;
        this._finishDraggedWidgetAtPointer(lx, ly);
    }

    _moveDraggedWidgetToPointer(lx, ly) {
        if (!this._draggedWidget)
            return;

        const instanceId = this._draggedWidget.widgetInstanceId;
        const [offX, offY] = this._getWidgetOffsets(instanceId);
        let newLocalX = lx - offX;
        let newLocalY = ly - offY;

        if (this.widgetGridEnabled) {
            [newLocalX, newLocalY] =
                this._getWidgetSnappedPosition(newLocalX, newLocalY);
        }

        this._widgetContainer.move(this._draggedWidget, newLocalX, newLocalY);
    }

    _finishDraggedWidgetAtPointer(lx, ly) {
        if (!this._draggedWidget)
            return;

        const instanceId = this._draggedWidget.widgetInstanceId;
        const [offX, offY] = this._getWidgetOffsets(instanceId);
        let newLocalX = lx - offX;
        let newLocalY = ly - offY;

        if (this.widgetGridEnabled) {
            [newLocalX, newLocalY] =
                this._getWidgetSnappedPosition(newLocalX, newLocalY);
        }

        this._desktopManager.widgetManager.setInstanceFrame(instanceId, newLocalX, newLocalY);

        this._desktopManager.reconcileLayout([], [instanceId]);

        if (this._selectedWidget === instanceId) {
            this._desktopManager.widgetManager
                .updateSelectionChromePositionFor(instanceId);
        }

        this._setWidgetDraggingState(false);
        this._draggedWidget = null;
        this._dragPointerOffsetX = null;
        this._dragPointerOffsetY = null;
    }

    _setWidgetDraggingState(isDragging) {
        if (!this._draggedWidget)
            return;

        if (isDragging)
            this._draggedWidget.add_css_class('dragging');
        else
            this._draggedWidget.remove_css_class('dragging');
    }

    _getWidgetOffsets(instanceId) {
        const inst = this._desktopManager.widgetManager.getInstance(instanceId);
        const fallbackOffsetX = inst ? inst.width / 2 : 0;
        const fallbackOffsetY = inst ? inst.height / 2 : 0;

        const offsetX =
            typeof this._dragPointerOffsetX === 'number'
                ? this._dragPointerOffsetX
                : fallbackOffsetX;
        const offsetY =
            typeof this._dragPointerOffsetY === 'number'
                ? this._dragPointerOffsetY
                : fallbackOffsetY;

        return [offsetX, offsetY];
    }

    _onClick(gesture, nPress, x, y) {
        this.restoreWidgetLayerFocus();
        const widget = this._findWidgetAt(x, y);
        let instanceId = widget?.widgetInstanceId;
        this.click = null;

        if (!widget) {
            this._selectedWidget = null;
            this._desktopManager.widgetManager.selectInstance(null);
            return;
        }

        if (this._isWidgetMoveButtonActor(widget)) {
            instanceId = this._selectedWidget;
            if (!instanceId)
                return;

            this.beginWidgetMove(instanceId, x, y);
            gesture.set_state(Gtk.EventSequenceState.CLAIMED);
            this.click = null;
            return;
        }

        if (this._isWidgetChromeActor(widget)) {
            this.click = null;
            return;
        }

        if (this._isWidgetDraggableChromeActor(widget))
            return;

        if (!instanceId)
            return;

        this._selectedWidget = instanceId;
        this._desktopManager.widgetManager.selectInstance(instanceId);

        if (this._isWidgetHostDraggableAt(instanceId, x, y)) {
            this.beginWidgetMove(instanceId, x, y);
            gesture.set_state(Gtk.EventSequenceState.CLAIMED);
            this.click = null;
            return;
        }

        this.click = [x, y];
    }

    _onClickRelease(gesture, _nPress, x, y) {
        if (!this.click) {
            this.click = null;
            return;
        }

        if (!this._selectedWidget)
            return;

        // Reliable for the normal widget-content path: if the press stayed
        // within click radius and did not become a drag, we hand the click
        // back to the child actor here. Chrome drag handles use their own
        // thresholded path and do not depend on this fallback.
        const [clickX, clickY] = this.click ?? [x, y];
        const dx = x - clickX;
        const dy = y - clickY;
        const dist = dx * dx + dy * dy;
        // Keep a small click radius so tiny pointer jitter does not turn a
        // normal widget click into a drag-like sequence.
        const radius = 4 * 4;
        const isClick = dist <= radius;
        this.click = null;

        if (!isClick)
            return;

        // At this point we’ve done all our selection work in _onClick.
        // For a real click, we now DENY the sequence
        // so that the underlying actor (HTML WebView or Gtk.Button add
        // widget) sees a normal click.
        gesture.set_state(Gtk.EventSequenceState.DENIED);
    }

    _isWidgetChromeActor(actor) {
        const name = actor.get_name?.();
        if (typeof name !== 'string')
            return false;

        return (
            name === 'ding-widget-prefs-button' ||
            name === 'ding-widget-pin-button' ||
            name === 'ding-widget-move-button' ||
            name === 'ding-widget-close-button'
        );
    }

    _isWidgetMoveButtonActor(actor) {
        return actor && actor.get_name() === 'ding-widget-move-button';
    }

    _isWidgetDraggableChromeActor(actor) {
        const name = actor?.get_name?.();
        return name === 'ding-widget-add-button' ||
            name === 'ding-widget-grid-toggle-button';
    }

    _isWidgetHostDraggableAt(instanceId, localX, localY) {
        if (!instanceId)
            return false;

        const inst = this._desktopManager.widgetManager.getInstance(instanceId);
        if (!inst || inst.kind !== 'html' || !inst.host)
            return false;

        if (typeof inst.host.isDraggable !== 'function')
            return false;

        const frame = this._desktopManager.widgetManager.getInstanceFrame(instanceId);
        if (!frame)
            return false;

        const widgetLocalX = localX - frame.x;
        const widgetLocalY = localY - frame.y;
        return inst.host.isDraggable(widgetLocalX, widgetLocalY);
    }

    _doDrawOnGrid(snapshot) {
        super._doDrawOnGrid(snapshot);
        this._doDrawGridRectangles(snapshot);
    }

    _doDrawGridRectangles(snapshot) {
        if (!this.widgetGridEnabled)
            return;

        const width = this._drawArea.get_width();
        const height = this._drawArea.get_height();
        const gridColor = new Gdk.RGBA({red: 0.3, green: 0.3, blue: 0.3, alpha: 0.18});
        const rect = new Graphene.Rect();

        for (let x = 0; x < width; x += this._gridSize) {
            rect.init(x + 0.5, 0, 1, height);
            snapshot.append_color(gridColor, rect);
        }

        for (let y = 0; y < height; y += this._gridSize) {
            rect.init(0, y + 0.5, width, 1);
            snapshot.append_color(gridColor, rect);
        }
    }
};

const DesktopRelayoutOverlay = GObject.registerClass(
class DesktopRelayoutOverlay extends Gtk.Widget {
    constructor(startingItems, originX, originY) {
        super({can_target: false, hexpand: true, vexpand: true});
        this._originX = originX;
        this._originY = originY;
        this._glideProgress = 0;
        this._itemsToDraw = startingItems;
        this._lastDrawnItems = startingItems;
        this._lastDrawnGlideProgress = 0;
    }

    setItemsToDraw(items) {
        this._itemsToDraw = items;
        this.queue_draw();
    }

    setGlideProgress(progress) {
        this._glideProgress = progress;
        this.queue_draw();
    }

    captureDrawnSnapshots(layer) {
        const snapshots = new Map();

        for (const {id, node, from, to} of this._lastDrawnItems[layer]) {
            const position = this._getItemPosition(
                from, to, this._lastDrawnGlideProgress
            );

            snapshots.set(id, {node, bounds: {...from, ...position}});
        }

        return snapshots;
    }

    _getItemPosition(from, to, progress) {
        if (progress === 0)
            return from;

        return {
            x: from.x + (to.x - from.x) * progress,
            y: from.y + (to.y - from.y) * progress,
        };
    }

    vfunc_snapshot(snapshot) {
        this._drawItems(snapshot, this._itemsToDraw.widgets);
        this._drawItems(snapshot, this._itemsToDraw.icons);

        // Progress can advance before GTK draws the next frame.
        this._lastDrawnItems = this._itemsToDraw;
        this._lastDrawnGlideProgress = this._glideProgress;
    }

    _drawItems(snapshot, items) {
        for (const {node, from, to} of items) {
            const {x, y} = this._getItemPosition(
                from, to, this._glideProgress
            );

            const offset = new Graphene.Point({
                x: x - this._originX,
                y: y - this._originY,
            });

            snapshot.save();
            snapshot.translate(offset);
            snapshot.append_node(node);
            snapshot.restore();
        }
    }
});

const DesktopGrid = class extends WidgetGrid {
    constructor(params) {
        super(params);
        this._snapshotPic = new OffsetPicture();
        this._oldMargins = null;
        this._animationInProgress = false;
        this._freezeDesktop = false;
        this._tweenDelta = null;
        this._setupAnimations();
    }

    destroy() {
        this.finishRelayoutGlide();
        this._cancelPendingWindowRelayout();
        this._stopDesktopFade();
        super.destroy();
    }

    resizeWindow() {
        this._cancelPendingWindowRelayout();
        super.resizeWindow();
    }

    _setWidgetContainerLayer(onTop) {
        if (onTop !== this.isWidgetContainerOnTop())
            this.finishRelayoutGlide();

        super._setWidgetContainerLayer(onTop);
    }

    showStartingSnapshots(snapshots) {
        if (!this._overlay.get_mapped() || this.isWidgetContainerOnTop())
            return;

        const overlay = new DesktopRelayoutOverlay(
            snapshots, this._x, this._y
        );

        this._relayoutOverlay = overlay;
        this._rootFixed.setDrawingSuppressed(true);

        this._container.set_can_target(false);

        overlay.connect('unmap', () => {
            if (this._relayoutOverlay === overlay)
                this.finishRelayoutGlide();
        });
        this._overlay.add_overlay(overlay);
        this._overlay.set_clip_overlay(overlay, true);
    }

    startRelayoutGlide(transitions) {
        const overlay = this._relayoutOverlay;

        if (!overlay)
            return;

        const anyItemMoves = transitions.icons.some(({moves}) => moves) ||
            transitions.widgets.some(({moves}) => moves);

        if (!anyItemMoves || !overlay.get_mapped()) {
            this.finishRelayoutGlide();
            return;
        }

        const icons = this._collectGlideItems(transitions.icons);
        const widgets = this._collectGlideItems(transitions.widgets);

        if (!icons || !widgets) {
            this.finishRelayoutGlide();
            return;
        }

        overlay.setItemsToDraw({icons, widgets});

        const target = Adw.CallbackAnimationTarget.new(
            progress => overlay.setGlideProgress(progress)
        );

        const animation = new Adw.TimedAnimation({
            widget: overlay,
            value_from: 0,
            value_to: 1,
            duration: 350,
            easing: Adw.Easing.EASE_OUT_CUBIC,
            target,
        });

        this._relayoutGlide = animation;
        animation.connect('done', () => {
            if (this._relayoutGlide === animation)
                this.finishRelayoutGlide();
        });
        animation.play();
    }

    _collectGlideItems(transitions) {
        const items = [];

        for (const {id, actor, from, to, node} of transitions) {
            if (!actor.get_mapped())
                return null;

            // A newly visible item stays at its destination for the glide.
            const renderNode = node ?? this._captureRenderNode(actor, to);

            if (!renderNode)
                return null;

            items.push({id, node: renderNode, from, to});
        }

        return items;
    }

    finishRelayoutGlide() {
        const overlay = this._relayoutOverlay;

        if (!overlay)
            return;

        this._relayoutOverlay = null;
        this._relayoutGlide?.pause();
        this._relayoutGlide = null;
        this._rootFixed.setDrawingSuppressed(false);
        this._container.set_can_target(!this.isWidgetContainerOnTop());
        this._clearOverlay(overlay);
    }

    finishWindowRelayoutAnimation() {
        if (!this._freezeDesktop)
            return;

        this._cancelPendingWindowRelayout();
        this._offsetAnim.pause();
        this._springAnimation.pause();
        this._displayLive();
    }

    fadeOutForMonitorChange() {
        return this._fadeDesktopOpacityTo(
            0, this.Enums.DESKTOP_FADE_OUT_DURATION_MS
        );
    }

    hideDesktopWhilePlacingItems() {
        // Icons need their first snapshot even while the desktop is hidden.
        this._rootFixed.setDrawingSuppressed(true);
    }

    fadeInDesktop() {
        this._rootFixed.opacity = 0;
        this._rootFixed.setDrawingSuppressed(false);
        this._fadeDesktopOpacityTo(1, this.Enums.DESKTOP_FADE_IN_DURATION_MS);
    }

    restoreLiveDesktop() {
        this._stopDesktopFade();
        this._rootFixed.opacity = 1;
        this._rootFixed.setDrawingSuppressed(false);
    }

    _stopDesktopFade() {
        this._desktopFade?.pause();
        this._desktopFade = null;
    }

    _fadeDesktopOpacityTo(opacity, duration) {
        this._stopDesktopFade();

        if (!this._overlay.get_mapped()) {
            this._rootFixed.opacity = opacity;
            return Promise.resolve();
        }

        const animation = new Adw.TimedAnimation({
            widget: this._overlay,
            value_from: this._rootFixed.opacity,
            value_to: opacity,
            duration,
            easing: Adw.Easing.EASE_IN_OUT_SINE,
            target: Adw.CallbackAnimationTarget.new(value => {
                this._rootFixed.opacity = value;
            }),
        });

        this._desktopFade = animation;
        return new Promise(resolve => {
            animation.connect('done', () => {
                if (this._desktopFade === animation)
                    this._desktopFade = null;
                resolve();
            });
            animation.play();
        });
    }

    captureStartingSnapshots() {
        this._desktopFade?.skip();
        const options = {includeRenderNodes: true};

        return {
            desktop: this,
            icons: this._captureIconSnapshots(options),
            widgets: this._captureEmbeddedWidgetSnapshots(options),
        };
    }

    async captureEndingPositions() {
        const noPositions = {
            desktop: this,
            icons: new Map(),
            widgets: new Map(),
        };

        const hasItems = this._fileItems.size > 0 ||
            this._getEmbeddedWidgetActors().size > 0;

        if (!hasItems)
            return noPositions;

        const snapshotReady = await this._drawArea.waitForNextSnapshot();

        if (!snapshotReady)
            return noPositions;

        const icons = this._captureIconSnapshots();
        const widgets = this._captureEmbeddedWidgetSnapshots();

        if (!icons || !widgets)
            return noPositions;

        return {desktop: this, icons, widgets};
    }

    _captureIconSnapshots({includeRenderNodes = false} = {}) {
        return this._captureLayerSnapshots(
            'icons', this._getIconActors(), includeRenderNodes
        );
    }

    _getIconActors() {
        const actors = new Map();

        if (!this._fileItems.size)
            return actors;

        const urisByActor = new Map(
            Array.from(this._fileItems.keys(), ({uri, container}) => [
                container, uri,
            ])
        );

        // Capture icons back to front in GTK child order. Raising a
        // free-position icon changes that order without changing _fileItems.
        for (let actor = this._container.get_first_child(); actor;
            actor = actor.get_next_sibling()) {
            const uri = urisByActor.get(actor);

            if (uri)
                actors.set(uri, actor);
        }

        return actors;
    }

    _captureEmbeddedWidgetSnapshots({includeRenderNodes = false} = {}) {
        return this._captureLayerSnapshots(
            'widgets', this._getEmbeddedWidgetActors(), includeRenderNodes
        );
    }

    _captureLayerSnapshots(layer, actorsById, includeRenderNodes) {
        const snapshots = new Map();

        if (!actorsById.size)
            return snapshots;

        // The starting capture reuses the overlay's last drawn positions.
        // Ending positions come from the live GTK allocation.
        const overlaySnapshots = includeRenderNodes
            ? this._relayoutOverlay?.captureDrawnSnapshots(layer)
            : null;

        for (const [id, actor] of actorsById) {
            if (overlaySnapshots?.has(id))
                continue;

            const snapshot = this._captureActorSnapshot(
                actor, includeRenderNodes
            );

            if (!snapshot) {
                // Every mapped actor needs a destination when both layers
                // are hidden. Fall back to the live layers if one is missing.
                if (!includeRenderNodes && actor.get_mapped())
                    return null;

                continue;
            }

            snapshots.set(id, includeRenderNodes
                ? snapshot
                : {bounds: snapshot.bounds, actor});
        }

        // Keep the outgoing overlay entries in their last drawn order.
        if (overlaySnapshots) {
            for (const [id, snapshot] of overlaySnapshots)
                snapshots.set(id, snapshot);
        }

        return snapshots;
    }

    _getEmbeddedWidgetActors() {
        const actors = new Map();

        if (!this.Prefs.showDesktopWidgets || this.isWidgetContainerOnTop())
            return actors;

        // In the normal desktop layer, pinned widgets use their own windows.
        // Walk GTK children back to front to preserve widget stacking.
        for (let actor = this._widgetContainer.get_first_child(); actor;
            actor = actor.get_next_sibling()) {
            // Exclude widget chrome and other add widget buttons.
            if (actor.widgetInstanceId && actor.get_name() === 'ding-widget')
                actors.set(actor.widgetInstanceId, actor);
        }

        return actors;
    }

    _captureActorSnapshot(actor, includeRenderNodes) {
        if (!actor.get_mapped())
            return null;

        const [found, rectangle] = actor.compute_bounds(this._overlay);

        if (!found || rectangle.get_width() <= 0 ||
            rectangle.get_height() <= 0)
            return null;

        const bounds = {
            x: rectangle.get_x() + this._x,
            y: rectangle.get_y() + this._y,
            width: rectangle.get_width(),
            height: rectangle.get_height(),
        };

        const node = includeRenderNodes
            ? this._captureRenderNode(actor, bounds)
            : null;

        if (includeRenderNodes && !node)
            return null;

        return {bounds, node};
    }

    _captureWidgetImage(widget) {
        const paintable = Gtk.WidgetPaintable.new(widget);
        const image = paintable.get_current_image();

        paintable.set_widget(null);
        return image;
    }

    _captureRenderNode(actor, bounds) {
        const image = this._captureWidgetImage(actor);
        const snapshot = new Gtk.Snapshot();

        image.snapshot(snapshot, bounds.width, bounds.height);
        return snapshot.to_node();
    }

    _setupAnimations() {
        this._setupSpringAnimation();
        this._setupOffsetAnimation();
    }

    _captureSnapshotPaintable(widget) {
        return new Promise(resolve => {
            // Bounded retry: a hidden, unmapped or destroyed window never
            // gets a size, so give up (null) instead of spinning forever.
            const retryIntervalMs = 16;
            const maximumRetries = 125; // about two seconds
            let retries = 0;

            const capture = () => {
                const width = widget.get_width();
                const height = widget.get_height();
                if (width <= 0 || height <= 0)
                    return null;

                const size = new Graphene.Size({width, height});
                const snap = Gtk.Snapshot.new();
                widget.vfunc_snapshot(snap);
                return snap.to_paintable(size);
            };

            const retry = () => {
                if (this._destroying || !widget.get_visible()) {
                    resolve(null);
                    return GLib.SOURCE_REMOVE;
                }

                try {
                    const paintable = capture();
                    if (paintable) {
                        resolve(paintable);
                        return GLib.SOURCE_REMOVE;
                    }
                } catch (e) {
                    logError(e);
                    resolve(this._captureWidgetImage(widget));
                    return GLib.SOURCE_REMOVE;
                }

                retries++;
                if (retries > maximumRetries) {
                    resolve(null);
                    return GLib.SOURCE_REMOVE;
                }

                return GLib.SOURCE_CONTINUE;
            };

            if (retry() === GLib.SOURCE_REMOVE)
                return;

            GLib.timeout_add(GLib.PRIORITY_DEFAULT_IDLE, retryIntervalMs,
                retry);
        });
    }

    async displaySnapshot() {
        this._desktopFade?.skip();
        if (this._freezeDesktop || !this._overlay.get_mapped())
            return;

        const snapshot = await this._captureSnapshotPaintable(this._window);

        // Nothing to animate from; the relayout then shows live content.
        if (!snapshot || this._destroying)
            return;

        this._freezeDesktop = true;
        this._resetSnapshotTransform();
        this._snapshotPic.set_paintable(snapshot);

        this._oldMargins = this._getCurrentMargins();
        this._snapshotDesktopDescription = this._desktopDescription;

        this._overlay.add_overlay(this._snapshotPic);

        this._snapshotPic.opacity = 1;
        this._overlay.queue_draw();
        // Newly built icons still need their first GTK snapshot to settle.
        this._rootFixed.setDrawingSuppressed(true);
    }

    _getCurrentMargins() {
        const margin = {
            left: this._marginLeft ?? 0,
            top:  this._marginTop  ?? 0,
            right: this._marginRight ?? 0,
            bottom: this._marginBottom ?? 0,
        };
        const contentRectangle = this._computeContentRectangle(margin);
        margin.contentRectangle = contentRectangle;
        return margin;
    }

    _computeContentRectangle(margins) {
        const contentRectangle = new Gdk.Rectangle({
            x: margins.left,
            y: margins.top,
            width: this._windowWidth - margins.left - margins.right,
            height: this._windowHeight - margins.top - margins.bottom,
        });
        return contentRectangle;
    }

    _setSnapshotOffset(dx, dy) {
        this._snapshotPic.tx = Math.round(dx);
        this._snapshotPic.ty = Math.round(dy);
    }

    _setSnapshotScale(scale, pivotx, pivoty) {
        this._snapshotPic.scale = Number(scale);
        this._snapshotPic.pivot_x = Math.round(pivotx);
        this._snapshotPic.pivot_y = Math.round(pivoty);
    }

    _resetSnapshotTransform() {
        this._setSnapshotOffset(0, 0);
        this._setSnapshotScale(1.0, 0, 0);
    }

    _clearOverlay(widget) {
        if (widget?.get_parent() === this._overlay)
            this._overlay.remove_overlay(widget);
    }

    _displayLive() {
        this._rootFixed.opacity = 1.0;
        this._rootFixed.setDrawingSuppressed(false);
        this._snapshotPic.opacity = 0;
        this._resetSnapshotTransform();
        this._clearOverlay(this._snapshotPic);
        this._snapshotPic.set_paintable(null);
        this._animationInProgress = false;
        this._freezeDesktop = false;
        this._snapshotDesktopDescription = null;
    }

    _computeTweenDelta(Old, New) {
        const sameShape =
            Old.contentRectangle.width === New.contentRectangle.width &&
            Old.contentRectangle.height === New.contentRectangle.height;

        if (sameShape) {
            // If the content rectangles are the same shape, we can just tween
            // the top left corner of the content rectangle as the anchor
            // for pixel perfect alignment of the content rectangle.
            const dx = Old.left - New.left;
            const dy = Old.top - New.top;
            const pivotx = Old.contentRectangle.x;
            const pivoty = Old.contentRectangle.y;

            return {sameShape, dx, dy, pivotx, pivoty};
        }

        // If either axis changes size, tween the center to account for the
        // change in the content rectangle's dimensions.
        const ocx = Old.contentRectangle.x + Old.contentRectangle.width  / 2;
        const ocy = Old.contentRectangle.y + Old.contentRectangle.height / 2;
        const ncx = New.contentRectangle.x + New.contentRectangle.width  / 2;
        const ncy = New.contentRectangle.y + New.contentRectangle.height / 2;
        const dx = ocx - ncx;
        const dy = ocy - ncy;
        const pivotx = ncx;
        const pivoty = ncy;

        return {sameShape, dx, dy, pivotx, pivoty};
    }

    requestAnimatedRelayout(iconSizeChanged = false) {
        if (!this._freezeDesktop)
            return;

        this._cancelPendingWindowRelayout();

        // Allow a mode switch to finish before the bounce. Other relayouts
        // keep the short wait that coalesces requests in the same burst.
        const resolutionChange = !iconSizeChanged && this.animationsEnabled &&
            this._snapshotResolutionChanged();

        const delay = resolutionChange
            ? this.Enums.DESKTOP_RESOLUTION_BOUNCE_DELAY_MS : 100;

        const targetMargins = this._getCurrentMargins();

        this._relayoutCoalesceSource = GLib.timeout_add(
            GLib.PRIORITY_DEFAULT, delay, () => {
                this._relayoutCoalesceSource = 0;
                this._playReprofileTransition(targetMargins, iconSizeChanged);
                return GLib.SOURCE_REMOVE;
            }
        );
    }

    _cancelPendingWindowRelayout() {
        if (this._relayoutCoalesceSource) {
            GLib.source_remove(this._relayoutCoalesceSource);
            this._relayoutCoalesceSource = 0;
        }
    }

    _snapshotResolutionChanged() {
        const previous = this._snapshotDesktopDescription;
        const current = this._desktopDescription;

        return previous && previous.zoom === current.zoom &&
            previous.scaleFactor === current.scaleFactor &&
            (previous.width !== current.width ||
                previous.height !== current.height);
    }

    _setupSpringAnimation() {
        const softness = this.Enums.DESKTOP_BOUNCE_SOFTNESS;

        // Below 1, the spring overshoots before settling.
        const dampingRatio = 0.70;
        // Higher stiffness pulls the snapshot back to normal scale faster.
        const stiffness = 250 + Math.round((1 - softness) * 350);
        // Higher mass adds inertia and slows the bounce.
        const mass = 1.0;

        const springParams =
            Adw.SpringParams.new(dampingRatio, mass, stiffness);

        const springTarget = Adw.CallbackAnimationTarget.new(v => {
            const s = Number(v); // animates around 1.0 due to initial_velocity

            this._setSnapshotScale(
                s, this._tweenDelta.pivotx, this._tweenDelta.pivoty
            );
        });

        this._springAnimation = new Adw.SpringAnimation({
            widget: this._overlay,
            value_from: 1.0,
            value_to:   1.0,
            spring_params: springParams,
            initial_velocity: -2.4, // Negative velocity makes it dip first.
            epsilon: 0.001,
            clamp: false,
            target: springTarget,
        });
    }

    _setupOffsetAnimation() {
        const target = Adw.CallbackAnimationTarget.new(value => {
            const t = Number(value); // 0.0 to 1.0

            this._setSnapshotOffset(
                -this._tweenDelta.dx * t, -this._tweenDelta.dy * t
            );

            // Fade in the live layers as the old snapshot fades out.
            this._snapshotPic.opacity = 1 - t;
            this._rootFixed.opacity = t;
        });

        this._offsetAnim = new Adw.TimedAnimation({
            widget: this._overlay,
            value_from: 0.0,
            value_to: 1.0,
            duration: this.Enums.DESKTOP_BOUNCE_DURATION_MS,
            easing: Adw.Easing.EASE_IN_OUT_SINE,
            target,
        });

        this._offsetAnim.connect('done', () => {
            // Stop the spring before restoring the scene at its normal scale.
            this._springAnimation.pause();
            this._displayLive();
        });
    }

    _playReprofileTransition(targetMargins, iconSizeChanged) {
        if (!this.animationsEnabled || !this._freezeDesktop) {
            this._displayLive();
            return;
        }

        if (this._animationInProgress) {
            this._offsetAnim.pause();
            this._springAnimation.pause();
        }

        this._animationInProgress = true;
        const tween = this._computeTweenDelta(this._oldMargins, targetMargins);
        this._tweenDelta = tween;

        const moves = tween.dx !== 0 || tween.dy !== 0;
        const playsSpring = iconSizeChanged || !tween.sameShape;

        if (!moves && !playsSpring) {
            // No visible change, so just end the animation
            this._displayLive();
            return;
        }

        if (iconSizeChanged && tween.sameShape) {
            const {x, y, width, height} = targetMargins.contentRectangle;

            tween.pivotx = x + width / 2;
            tween.pivoty = y + height / 2;
        }

        this._rootFixed.opacity = 0;
        this._rootFixed.setDrawingSuppressed(false);

        // Initialize transform for the OLD snapshot we are animating
        // - translation starts at the old position
        // - scale is 1.0 (no depth change yet)
        // - pivot is the center for size changes, otherwise the top left
        this._setSnapshotOffset(0, 0);
        this._setSnapshotScale(1.0, tween.pivotx, tween.pivoty);

        if (playsSpring)
            this._springAnimation.play();
        this._offsetAnim.play();
    }

    get animationsEnabled() {
        return this.Prefs.globalAnimations;
    }
};
