// The imperative core: map, deck.gl overlay, render loop, data polling, selection and camera.
//
// React never runs per frame. The engine keeps its own mutable state and publishes an
// immutable snapshot (settings, selection, list data, status, hover) that components read
// through useSyncExternalStore. Each snapshot field keeps its identity until it changes,
// so a component re-renders only when the slice it selects changes.
//
// Camera rule: the map only moves when the user asks it to (picking a location,
// "Center", "Follow", or picking an off-screen aircraft from the list). Data
// refreshes never move the camera.

import maplibregl from "maplibre-gl";
import { BASEMAPS, DEFAULT_SETTINGS, POLL_INTERVAL_MS, MAX_BACKOFF_MS, PITCH_3D } from "./config.js";
import { circle, circleBounds, distance, metersPerPixel, NM_TO_M } from "./geo.js";
import { altitudeColor } from "./colors.js";
import { MODELS } from "./models.js";
import { AIRCRAFT_ASSETS } from "./aircraft-assets.js";
import { AircraftStore } from "./store.js";
import { buildLayers } from "./layers.js";
import { RadarOverlay } from "./overlay.js";
import { fmt } from "./format.js";

const STORAGE_KEY = "flight-radar:settings:v2";
const TRAIL_REBUILD_MS = 250;
const MIN_FRAME_MS = 1000 / 40;

export const isNarrow = () => window.innerWidth <= 760;
const reducedMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

function loadSettings() {
    try {
        const saved = JSON.parse(localStorage.getItem(STORAGE_KEY));
        return { ...DEFAULT_SETTINGS, ...saved, location: { ...DEFAULT_SETTINGS.location, ...saved?.location } };
    } catch {
        return { ...DEFAULT_SETTINGS };
    }
}

export class RadarEngine {
    constructor() {
        this.settings = loadSettings();
        // On narrow screens the sidebar is a bottom sheet and can't be hidden.
        if (isNarrow() && this.settings.sidebar === false) this.settings.sidebar = true;

        this.store = new AircraftStore();
        this.aircraftAssets = new Map();
        this.state = {
            selectedHex: null,
            lostAircraft: null,     // last snapshot of the selected aircraft, kept if it drops out of coverage
            lost: false,
            hoveredHex: null,
            following: false,
            cameraLocked: false,    // follow has caught up; camera updates are pinned to the aircraft
            centering: false,       // one-shot glide to the selected aircraft ("Centre")
            frame: 0,
            trailFrame: 0,
            lastTrailBuild: 0,
            ring: []
        };
        this.updateRing();

        this.map = null;
        this.overlay = null;
        this.raf = 0;
        this.lastFrame = 0;
        this.pollTimer = null;
        this.pollController = null;
        this.failures = 0;

        this.listeners = new Set();
        this.snapshot = {
            settings: { ...this.settings },
            selectedHex: null,
            selected: null,         // aircraft object (mutated in place; pair with dataVersion)
            lost: false,
            following: false,
            items: [],
            dataVersion: 0,
            status: { state: "loading", message: "Connecting…", count: 0, lastSuccess: null },
            searchAreaVisible: false,
            hover: null
        };
    }

    // -----------------------------------------------------------------------
    // External store
    // -----------------------------------------------------------------------

    subscribe = (fn) => {
        this.listeners.add(fn);
        return () => this.listeners.delete(fn);
    };

    getSnapshot = () => this.snapshot;

    publish(patch) {
        this.snapshot = { ...this.snapshot, ...patch };
        for (const fn of this.listeners) fn();
    }

    publishSettings() {
        try {
            localStorage.setItem(STORAGE_KEY, JSON.stringify(this.settings));
        } catch { /* storage unavailable: ignore */ }
        this.publish({ settings: { ...this.settings } });
    }

    publishSelection() {
        const st = this.state;
        this.publish({
            selectedHex: st.selectedHex,
            selected: st.lostAircraft,
            lost: st.lost,
            following: st.following
        });
    }

    setStatus(status) {
        this.publish({ status: { ...this.snapshot.status, ...status } });
    }

    // -----------------------------------------------------------------------
    // Lifecycle
    // -----------------------------------------------------------------------

    mount(container) {
        const s = this.settings;
        const map = new maplibregl.Map({
            container,
            style: BASEMAPS[s.basemap] ?? BASEMAPS.dark,
            center: [s.location.lon, s.location.lat],
            zoom: 8,
            pitch: s.view === "3d" ? PITCH_3D : 0,
            maxPitch: 75,
            attributionControl: { compact: true },
            fadeDuration: 0,
            // While following, every camera update (zoom buttons, scroll, rotate) stays centred on the aircraft.
            transformCameraUpdate: (camera) => {
                const st = this.state;
                const a = st.following && st.cameraLocked ? this.store.get(st.selectedHex) : null;
                if (!a) return {};
                const goal = this.cameraGoal(a);
                const update = { center: new maplibregl.LngLat(goal.lon, goal.lat), elevation: goal.elevation };
                if (goal.elevation > 0) update.zoom = Math.min(camera.zoom, this.followMaxZoom(goal.elevation, goal.lat));
                return update;
            }
        });
        this.map = map;

        map.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), "bottom-right");
        map.setCenterClampedToGround(false); // lets the camera orbit an aircraft at its real altitude
        map.fitBounds(this.searchBounds(), { padding: this.mapPadding(), duration: 0 });

        this.overlay = new RadarOverlay(map, {
            pickingRadius: 8,
            onClick: (info) => {
                if (info.object) this.select(info.object.hex);
                else if (!this.state.following) this.deselect();
            },
            onHover: (info) => this.showHover(info)
        });

        // User dragging the map takes over from follow mode.
        map.on("dragstart", () => {
            this.state.centering = false;
            this.setFollowing(false);
        });
        map.on("moveend", () => this.updateSearchAreaButton());
        // Tilting the map by hand (right-drag / two-finger drag) switches to 3D automatically.
        map.on("pitchend", () => {
            if (this.settings.view === "2d" && map.getPitch() > 15) this.setView("3d", { animate: false });
        });
        map.getCanvas().addEventListener("mouseleave", this.onCanvasLeave);
        document.addEventListener("visibilitychange", this.onVisibilityChange);

        this.raf = requestAnimationFrame(this.renderFrame);
        this.poll();
    }

    destroy() {
        cancelAnimationFrame(this.raf);
        clearTimeout(this.pollTimer);
        this.pollController?.abort();
        document.removeEventListener("visibilitychange", this.onVisibilityChange);
        this.overlay?.destroy();
        this.aircraftAssets.clear();
        this.map?.remove();
        this.overlay = null;
        this.map = null;
    }

    onVisibilityChange = () => {
        if (!document.hidden) this.poll();
    };

    onCanvasLeave = () => {
        this.state.hoveredHex = null;
        if (this.snapshot.hover) this.publish({ hover: null });
    };

    resize() {
        this.map?.resize();
    }

    // -----------------------------------------------------------------------
    // Geometry helpers
    // -----------------------------------------------------------------------

    mapPadding() {
        if (isNarrow()) return { top: 50, bottom: 30, left: 20, right: 20 };
        return { top: 50, bottom: 40, left: 40, right: this.state.selectedHex ? 380 : 50 };
    }

    searchBounds() {
        const { location, radius } = this.settings;
        return circleBounds(location.lat, location.lon, radius * NM_TO_M);
    }

    updateRing() {
        const { location, radius } = this.settings;
        this.state.ring = circle(location.lat, location.lon, radius * NM_TO_M);
    }

    // -----------------------------------------------------------------------
    // Render loop
    // -----------------------------------------------------------------------

    aircraftAsset(rawType) {
        if (typeof rawType !== "string") return null;
        const type = rawType.trim().toUpperCase();
        const existing = this.aircraftAssets.get(type);
        if (existing) return existing.status === "failed" ? null : existing;
        const spec = AIRCRAFT_ASSETS.get(type);
        if (!spec) return null;
        const asset = { ...spec, status: "loading", lift: 0, aircraft: [] };
        this.aircraftAssets.set(type, asset);
        return asset;
    }

    renderFrame = (now) => {
        this.raf = requestAnimationFrame(this.renderFrame);
        if (now - this.lastFrame < MIN_FRAME_MS) return;
        this.lastFrame = now;

        const { map, settings, state, store } = this;
        state.frame++;

        const is3d = settings.view === "3d";
        const zoom = map.getZoom();
        const mpp = metersPerPixel(map.getCenter().lat, zoom);

        // Keep models a readable on-screen size (smaller when zoomed far out), never smaller than life.
        const density = Math.min(1, Math.max(0.5, (zoom - 4) / 4));
        const sizeScale = {};
        const lift = {};
        for (const [kind, model] of Object.entries(MODELS)) {
            sizeScale[kind] = Math.max(1, (model.pixels * density * mpp) / model.length);
            lift[kind] = is3d ? model.lift * sizeScale[kind] : 0;
        }

        const aircraftAssets = this.aircraftAssets;
        for (const asset of aircraftAssets.values()) asset.aircraft = [];
        const visible = [];
        for (const a of store.values()) {
            if (a.kind === "ground" && !settings.ground && a.hex !== state.selectedHex) continue;
            let modelLift = (lift[a.kind] ?? 0) * a.scale;
            const asset = is3d && a.kind !== "ground" ? this.aircraftAsset(a.raw.t) : null;
            if (asset) {
                if (!asset.aircraft.length) asset.sizeScale = Math.max(1, MODELS.jet.pixels * density * mpp / asset.length);
                asset.aircraft.push(a);
                if (asset.status === "ready") modelLift = asset.lift * asset.sizeScale;
            }
            a.update(now, modelLift);
            visible.push(a);
        }

        const selected = state.selectedHex ? store.get(state.selectedHex) : null;

        if (now - state.lastTrailBuild > TRAIL_REBUILD_MS) {
            state.lastTrailBuild = now;
            state.trailFrame++;
            this.buildTrails(visible, selected, is3d);
        }

        if ((state.following || state.centering) && selected) this.cameraStep(selected);

        this.overlay.setProps({
            layers: buildLayers({
                is3d,
                aircraft: visible,
                selected,
                hoveredHex: state.hoveredHex,
                settings,
                ring: state.ring,
                sizeScale,
                aircraftAssets,
                zoom,
                frame: state.frame,
                trailFrame: state.trailFrame
            })
        });
    };

    buildTrails(visible, selected, is3d) {
        const z = (p) => (is3d ? p[2] : 0);
        for (const a of visible) {
            if (a.kind === "ground" || !this.settings.trails) {
                a.trailPath = null;
                a.trailKey = null;
                continue;
            }
            // Rebuild the path only when the recorded trail changed; otherwise just move its head.
            const key = `${a.trailVersion}:${is3d}`;
            if (a.trailKey !== key) {
                a.trailKey = key;
                a.trailPath = a.trail.map((p) => [p[0], p[1], z(p)]);
                a.trailPath.push([0, 0, 0]);
            }
            const head = a.trailPath[a.trailPath.length - 1];
            head[0] = a.position[0];
            head[1] = a.position[1];
            head[2] = z(a.position);
        }

        if (selected?.trailPath) {
            const path = selected.trailPath;
            const segments = [];
            for (let i = 1; i < path.length; i++) {
                const altFt = (selected.trail[i - 1]?.[2] ?? selected.position[2]) / 0.3048;
                segments.push({ from: path[i - 1], to: path[i], color: [...altitudeColor(altFt, selected.onGround), 235] });
            }
            selected.trailSegments = segments;
        } else if (selected) {
            selected.trailSegments = null;
        }
    }

    // -----------------------------------------------------------------------
    // Camera
    // -----------------------------------------------------------------------

    /** Where the camera should look for an aircraft: at the model itself in 3D, the map in 2D. */
    cameraGoal(a) {
        const elevation = this.settings.view === "3d" && !a.onGround ? a.modelPosition[2] : 0;
        return { lon: a.groundPosition[0], lat: a.groundPosition[1], elevation };
    }

    /**
     * Deepest zoom while orbiting an aircraft at height h: keeps the camera at least a quarter
     * of the aircraft's altitude away, so the ground below stays in view and loads.
     */
    followMaxZoom(heightM, lat) {
        const minDistanceM = Math.max(150, heightM * 0.25);
        const mpp = minDistanceM / (1.5 * this.map.getContainer().clientHeight);
        return Math.log2((40075016.686 * Math.cos((lat * Math.PI) / 180)) / (512 * mpp));
    }

    /** Glides the camera toward the aircraft each frame and locks on once close. */
    cameraStep(a) {
        const { map, state } = this;
        if (state.following && state.cameraLocked) {
            // Locked: the transformCameraUpdate hook pins the camera. Nudge it when nothing else moves it.
            if (!map.isMoving()) map.jumpTo({});
            return;
        }
        if (map.isEasing()) return; // let tilt/zoom animations finish, then catch up
        const goal = this.cameraGoal(a);
        const c = map.getCenter();
        const e = map.getCenterElevation();
        const gap = distance(c.lat, c.lng, goal.lat, goal.lon) + Math.abs(e - goal.elevation);
        const k = reducedMotion() || gap < 25 ? 1 : 0.14;
        map.jumpTo({
            center: [c.lng + (goal.lon - c.lng) * k, c.lat + (goal.lat - c.lat) * k],
            elevation: e + (goal.elevation - e) * k
        });
        if (k === 1) {
            if (state.following) state.cameraLocked = true;
            state.centering = false;
        }
    }

    /** Bring the camera back to ground level before a camera move that targets the map itself. */
    groundCamera() {
        if (this.map.getCenterElevation() !== 0) this.map.jumpTo({ elevation: 0 });
    }

    // -----------------------------------------------------------------------
    // Data polling
    // -----------------------------------------------------------------------

    schedule(delay) {
        clearTimeout(this.pollTimer);
        this.pollTimer = setTimeout(() => this.poll(), delay);
    }

    poll = async () => {
        clearTimeout(this.pollTimer);
        if (!this.map) return; // not mounted
        if (document.hidden) {
            this.setStatus({ state: "loading", message: "Paused while tab is hidden" });
            return; // resumed by visibilitychange
        }

        this.pollController?.abort();
        const controller = new AbortController();
        this.pollController = controller;
        const { lat, lon } = this.settings.location;
        const url = `/api/flights?lat=${lat.toFixed(4)}&lon=${lon.toFixed(4)}&dist=${this.settings.radius}`;

        // Keep showing the live count during routine refreshes.
        if (this.snapshot.status.state !== "live") this.setStatus({ state: "loading", message: "Loading aircraft…" });

        try {
            const response = await fetch(url, { signal: controller.signal });
            const body = await response.json().catch(() => ({}));
            if (!response.ok) throw new Error(body.error || `Server error (${response.status})`);
            if (!Array.isArray(body.ac)) throw new Error("Unexpected response from server");

            const removed = this.store.ingest(body.ac, performance.now());
            this.failures = 0;
            this.onDataUpdated(removed);
            this.schedule(POLL_INTERVAL_MS);
        } catch (error) {
            if (error.name === "AbortError") return;
            this.failures++;
            const delay = Math.min(MAX_BACKOFF_MS, POLL_INTERVAL_MS * 2 ** (this.failures - 1));
            const message = error instanceof TypeError ? "Can't reach the server" : error.message;
            this.reportFailure(message, Math.round(delay / 1000));
            console.error("[flights]", error);
            this.schedule(delay);
        } finally {
            if (this.pollController === controller) this.pollController = null;
        }
    };

    retry = () => this.poll();

    reportFailure(message, retryInS) {
        this.setStatus({ state: "error", message: `${message}${retryInS ? ` · retrying in ${retryInS}s` : ""}` });
    }

    visibleForList() {
        const items = [];
        for (const a of this.store.values()) {
            if (a.kind === "ground" && !this.settings.ground) continue;
            items.push(a);
        }
        return items;
    }

    onDataUpdated(removed) {
        const items = this.visibleForList();
        this.setStatus({ state: "live", message: "", count: items.length, lastSuccess: performance.now() });

        const st = this.state;
        if (st.selectedHex) {
            const a = this.store.get(st.selectedHex);
            if (a) {
                st.lostAircraft = a;
                st.lost = false;
                if (st.following) this.keepFollowedInRange(a);
            } else if (removed.has(st.selectedHex) && st.lostAircraft) {
                this.setFollowing(false);
                st.lost = true;
            }
        }

        this.publish({ items, dataVersion: this.snapshot.dataVersion + 1 });
        this.publishSelection();
    }

    // While following, slide the search area along with the aircraft so it never drops out of coverage.
    keepFollowedInRange(a) {
        const { location, radius } = this.settings;
        const off = distance(location.lat, location.lon, a.raw.lat, a.raw.lon);
        if (off < radius * NM_TO_M * 0.5) return;
        this.setLocation({ name: `Following ${a.label}`, code: null, lat: a.raw.lat, lon: a.raw.lon });
    }

    // -----------------------------------------------------------------------
    // Selection, follow and camera actions
    // -----------------------------------------------------------------------

    select = (hex, { reveal = false } = {}) => {
        const a = this.store.get(hex);
        if (!a) return;
        const st = this.state;
        if (st.selectedHex !== hex) this.setFollowing(false);
        st.selectedHex = hex;
        st.lostAircraft = a;
        st.lost = false;
        st.lastTrailBuild = 0; // rebuild the highlighted trail right away

        // Only move the camera when the aircraft was picked from the list and is off-screen.
        if (reveal && !this.isOnScreen(a)) st.centering = true;
        this.publishSelection();
    };

    deselect = () => {
        const st = this.state;
        if (!st.selectedHex) return;
        this.setFollowing(false);
        st.centering = false;
        st.selectedHex = null;
        st.lostAircraft = null;
        st.lost = false;
        this.publishSelection();
    };

    isOnScreen(a) {
        const p = this.map.project([a.raw.lon, a.raw.lat]);
        const rect = this.map.getContainer().getBoundingClientRect();
        const right = rect.width - (isNarrow() || !this.state.selectedHex ? 0 : 340);
        return p.x > 0 && p.x < right && p.y > 0 && p.y < rect.height;
    }

    setFollowing = (on) => {
        const st = this.state;
        st.following = Boolean(on && this.store.get(st.selectedHex));
        st.cameraLocked = false;
        this.updateSearchAreaButton();
        this.publishSelection();
    };

    toggleFollowing = () => this.setFollowing(!this.state.following);

    centerOnSelected = () => {
        if (this.store.get(this.state.selectedHex)) this.state.centering = true;
    };

    // -----------------------------------------------------------------------
    // Hover
    // -----------------------------------------------------------------------

    showHover(info) {
        const a = info.object;
        this.state.hoveredHex = a?.hex ?? null;
        if (this.map) this.map.getCanvas().style.cursor = a ? "pointer" : "";

        if (!a || isNarrow()) {
            if (this.snapshot.hover) this.publish({ hover: null });
            return;
        }
        const alt = fmt.altitude(a).value;
        const speed = Number.isFinite(a.raw.gs) ? `${Math.round(a.raw.gs)} kt` : "";
        this.publish({
            hover: {
                label: a.label,
                sub: [a.raw.t, alt, speed].filter(Boolean).join(" · "),
                x: info.x,
                y: info.y
            }
        });
    }

    // -----------------------------------------------------------------------
    // Location, radius and search area
    // -----------------------------------------------------------------------

    setLocation = (location, { fly = false } = {}) => {
        const prev = this.settings.location;
        const moved = distance(prev.lat, prev.lon, location.lat, location.lon) > 1000;
        this.settings.location = location;
        this.updateRing();
        this.publishSettings();

        if (moved && fly && this.map) {
            this.deselect();
            this.store.clear();
            this.publish({ items: [], dataVersion: this.snapshot.dataVersion + 1 });
            this.groundCamera();
            this.map.fitBounds(this.searchBounds(), { padding: this.mapPadding(), duration: reducedMotion() ? 0 : 1200 });
        }
        this.updateSearchAreaButton();
        this.poll();
    };

    /** While the radius slider moves: redraw the ring only. */
    previewRadius = (radius) => {
        this.settings.radius = radius;
        this.updateRing();
        this.publish({ settings: { ...this.settings } });
    };

    /** When the radius slider is released: save and refetch. */
    commitRadius = () => {
        this.publishSettings();
        this.updateSearchAreaButton();
        this.poll();
    };

    updateSearchAreaButton() {
        if (!this.map) return;
        const c = this.map.getCenter();
        const { location, radius } = this.settings;
        const off = distance(c.lat, c.lng, location.lat, location.lon);
        const visible = !this.state.following && off >= radius * NM_TO_M * 0.4;
        if (visible !== this.snapshot.searchAreaVisible) this.publish({ searchAreaVisible: visible });
    }

    searchThisArea = () => {
        const c = this.map.getCenter().wrap();
        this.setLocation({ name: `Map area · ${c.lat.toFixed(2)}, ${c.lng.toFixed(2)}`, code: null, lat: c.lat, lon: c.lng });
    };

    resetView = () => {
        this.setFollowing(false);
        this.groundCamera();
        this.map.fitBounds(this.searchBounds(), {
            padding: this.mapPadding(),
            pitch: this.settings.view === "3d" ? PITCH_3D : 0,
            bearing: 0,
            duration: reducedMotion() ? 0 : 900
        });
    };

    // -----------------------------------------------------------------------
    // View and display options
    // -----------------------------------------------------------------------

    setView = (view, { animate = true } = {}) => {
        this.settings.view = view;
        this.state.lastTrailBuild = 0;
        this.publishSettings();
        if (!animate || !this.map) return;
        if (view === "2d") this.groundCamera();
        // Only tilt the camera; the map centre stays where the user left it.
        this.map.easeTo({
            pitch: view === "3d" ? PITCH_3D : 0,
            ...(view === "2d" ? { bearing: 0 } : {}),
            duration: reducedMotion() ? 0 : 900
        });
    };

    toggleView = () => this.setView(this.settings.view === "3d" ? "2d" : "3d");

    setBasemap = (key) => {
        if (!BASEMAPS[key]) return;
        const changed = this.settings.basemap !== key;
        this.settings.basemap = key;
        this.publishSettings();
        if (changed) this.map?.setStyle(BASEMAPS[key]);
    };

    /** labels | trails | stems | ground */
    setOption = (key, value) => {
        this.settings[key] = value;
        this.state.lastTrailBuild = 0;
        this.publishSettings();
        if (key === "ground") this.onDataUpdated(new Set());
    };

    setSidebar = (open) => {
        this.settings.sidebar = open;
        this.publishSettings();
    };
}
