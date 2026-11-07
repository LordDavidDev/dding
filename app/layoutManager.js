import {Gio, GLib} from '../dependencies/gi.js';

// Standalone monitor snapshots and deterministic layout profile keys.
// Desktop storage is initialized asynchronously with the app's utilities.
export class LayoutManager {
    constructor(desktopUtilities) {
        this._profile = null;
        this._namespace = null;
        this._profiles = new Map();
        this._pendingSave = null;
        this._desktopUtilities = desktopUtilities;
        this._layoutsStateFile = desktopUtilities.getLayoutsStateFile();
        this._savingProfiles = null;
        this._loadProfilesPromise = this._initializeProfiles();

    }

    setNamespace(desktopNamespace) {
        this._namespace = desktopNamespace;

        if (this._profile) {
            const profileKey = this._createProfileKey(
                desktopNamespace, this._profile.monitors
            );

            this._profile = Object.freeze({
                ...this._profile,
                namespace: desktopNamespace,
                key: profileKey,
            });

            this._registerCurrentProfile();
        }

    }

    updateMonitorConfiguration(desktopList, monitorMembers) {
        const logicalMonitors = desktopList.map(monitorGeometry => {
            // Preserve DesktopGrid's conversion to logical dimensions.
            // Margins are excluded from these monitor-local bounds.
            const geometryDivisor = monitorGeometry.scaleFactor === 1
                ? 1 : monitorGeometry.zoom;

            const logicalWidth =
                Math.floor(monitorGeometry.width / geometryDivisor);

            const logicalHeight =
                Math.floor(monitorGeometry.height / geometryDivisor);

            if (!Number.isFinite(logicalWidth) ||
                !Number.isFinite(logicalHeight) ||
                logicalWidth <= 0 || logicalHeight <= 0)
                throw new Error('Invalid logical monitor dimensions');

            // monitorMembers = {
            //     0: [
            //         {connector: 'DP-1', vendor: '...',
            //          product: '...', serial: '...'},
            //         {connector: 'HDMI-1', vendor: '...',
            //          product: '...', serial: '...'},
            //     ],
            // };
            // Each value is an array: mirrored displays share one logical
            // monitor. Copy specifications without freezing the input objects.
            const physicalMonitors =
                monitorMembers[monitorGeometry.monitorIndex] ?? [];

            const physicalSpecifications = physicalMonitors.map(
                physicalMonitor => Object.freeze({
                    connector: physicalMonitor.connector ?? '',
                    vendor: physicalMonitor.vendor ?? '',
                    product: physicalMonitor.product ?? '',
                    serial: physicalMonitor.serial ?? '',
                })
            );

            return Object.freeze({
                monitorIndex: monitorGeometry.monitorIndex,
                width: logicalWidth,
                height: logicalHeight,
                members: Object.freeze(physicalSpecifications),
            });
        });

        const profileKey =
            this._createProfileKey(this._namespace, logicalMonitors);

        // Stored profile shape: {namespace, key, monitors: [
        //     {monitorIndex, width, height, members: [
        //         {connector, vendor, product, serial}, ...
        //     ]}, ...
        // ]}.
        // Live monitor/member order is preserved; only key inputs are sorted.
        this._profile = Object.freeze({
            namespace: this._namespace,
            key: profileKey,
            monitors: Object.freeze(logicalMonitors),
        });

        this._registerCurrentProfile();
    }

    stopLayoutManager() {
        this.savePendingProfiles().catch(error => console.error(error,
            'Failed to save layout profiles during shutdown'));
    }

    async savePendingProfiles() {
        await this._loadProfilesPromise;

        if (!this._savingProfiles) {
            this._savingProfiles = this._saveProfiles().finally(() => {
                this._savingProfiles = null;
            });
        }

        await this._savingProfiles;
    }

    _initializeProfiles() {
        const loadProfilesPromise = this._loadProfiles();

        loadProfilesPromise.catch(error => {
            this._desktopUtilities = null;
            console.error(error,
                'Failed to load profiles; automatic saving disabled');
        });

        return loadProfilesPromise;
    }

    _registerCurrentProfile() {
        const profileKey = this._profile.key;

        // Remember the first snapshot for each exact key. Later snapshots
        // retain current indices in this._profile without replacing history.
        // Saved monitor indices are historical, not rendering destinations.
        if (!this._profiles.has(profileKey)) {
            this._profiles.set(profileKey, this._profile);
            this._queueSave();
        }

    }

    async _loadProfiles() {
        let savedState;

        try {
            savedState = await this._desktopUtilities.readJsonFile(
                this._layoutsStateFile, null, true
            );

            if (savedState === null)
                throw new Error('Invalid layout state');

        } catch (error) {

            if (!error.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND))
                throw error;

            savedState = null;
        }

        const loadedProfiles = this._validateSavedState(savedState);
        let hasNewProfiles = false;

        // Loaded authority wins on overlap, including future placements.
        // Configurations observed during the read remain in the registry.
        // Do not replace the current snapshot or its active key.
        for (const [profileKey, profile] of this._profiles) {

            if (!loadedProfiles.has(profileKey)) {
                loadedProfiles.set(profileKey, profile);
                hasNewProfiles = true;
            }

        }

        this._profiles = loadedProfiles;
        if (hasNewProfiles)
            this._queueSave();
        else
            this._pendingSave = null;

    }

    _validateSavedState(savedState) {
        const loadedProfiles = new Map();

        if (savedState === null)
            return loadedProfiles;

        if (savedState.version !== 1 || !Array.isArray(savedState.profiles))
            throw new Error('Unsupported or invalid layout state');

        for (const savedProfile of savedState.profiles) {

            if (!savedProfile || typeof savedProfile.namespace !== 'string' ||
                !Array.isArray(savedProfile.monitors))
                throw new Error('Invalid saved layout profile');

            for (const logicalMonitor of savedProfile.monitors) {

                if (!logicalMonitor ||
                    !Number.isInteger(logicalMonitor.width) ||
                    !Number.isInteger(logicalMonitor.height) ||
                    logicalMonitor.width <= 0 || logicalMonitor.height <= 0 ||
                    !Array.isArray(logicalMonitor.members))
                    throw new Error('Invalid saved monitor geometry');

                for (const member of logicalMonitor.members) {

                    if (!member || ['connector', 'vendor', 'product', 'serial']
                        .some(field => typeof member[field] !== 'string'))
                        throw new Error('Invalid saved monitor specification');

                }

            }

            const expectedKey = this._createProfileKey(
                savedProfile.namespace, savedProfile.monitors
            );

            if (savedProfile.key !== expectedKey ||
                loadedProfiles.has(expectedKey))
                throw new Error('Invalid or duplicate layout profile key');

            const placements = savedProfile.placements;

            if (placements !== undefined &&
                (!placements || typeof placements !== 'object' ||
                    Array.isArray(placements)))
                throw new Error('Invalid saved placements');

            loadedProfiles.set(expectedKey, this._freezeSavedValue({
                ...savedProfile, placements: placements ?? {},
            }));
        }

        return loadedProfiles;
    }

    _freezeSavedValue(value) {

        if (value && typeof value === 'object') {
            Object.values(value).forEach(child =>
                this._freezeSavedValue(child));

            Object.freeze(value);
        }

        return value;
    }

    _queueSave() {
        // Keep the latest request, as in the widget-state writer.
        this._pendingSave = {profiles: this._profiles};

        if (this._savingProfiles)
            return;

        // Build and write snapshots outside the desktop serializer.
        GLib.timeout_add(GLib.PRIORITY_DEFAULT, 100, () => {
            this.savePendingProfiles().catch(error => console.error(error,
                'Failed to save layout profiles'));
            return GLib.SOURCE_REMOVE;
        });
    }

    async _saveProfiles() {
        while (this._pendingSave) {
            const pendingSave = this._pendingSave;

            const savedState = {
                version: 1,
                profiles: Array.from(
                    pendingSave.profiles.values(), profile => ({
                        ...profile, placements: profile.placements ?? {},
                    })
                ),
            };

            // Profiles are immutable. A complete snapshot retains placement
            // data and cannot change underneath the asynchronous writer.
            // eslint-disable-next-line no-await-in-loop
            await this._desktopUtilities.writeJsonFile(
                this._layoutsStateFile, savedState
            );

            // Clear only the request that completed. A newer request remains
            // queued. Failed writes retain the latest request for retry.
            if (this._pendingSave === pendingSave)
                this._pendingSave = null;

        }

    }

    _createProfileKey(desktopNamespace, logicalMonitors) {
        // Canonical JSON encoding preserves field boundaries. Sort encoded
        // physical tuples within each group, then encoded logical groups.
        // Thus member order and GNOME enumeration cannot affect the key;
        // group boundaries still distinguish mirrored and extended displays.
        // Sorting costs O(m log m + sum(k log k)), excluding string lengths,
        // for m logical monitors with k physical members in each group.
        // Missing specifications can collide; connector changes change keys.
        // No speculative identity recovery or persistent slot is introduced.
        const canonicalLogicalMonitors = logicalMonitors.map(
            logicalMonitor => {
                const canonicalPhysicalSpecifications =
                    logicalMonitor.members.map(physicalSpecification =>
                        JSON.stringify([
                            physicalSpecification.connector,
                            physicalSpecification.vendor,
                            physicalSpecification.product,
                            physicalSpecification.serial,
                        ])).sort();

                return JSON.stringify({
                    width: logicalMonitor.width,
                    height: logicalMonitor.height,
                    members: canonicalPhysicalSpecifications,
                });
            }
        ).sort();

        return JSON.stringify({
            namespace: desktopNamespace,
            monitors: canonicalLogicalMonitors,
        });
    }

    get activeProfile() {
        return this._profile;
    }
}
