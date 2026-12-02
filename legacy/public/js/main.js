// App entry: map setup, render loop, data polling and controls.
//
// Camera rule: the map only moves when the user asks it to (picking a location,
// "Center", "Follow", or picking an off-screen aircraft from the list). Data
// refreshes never move the camera.

import {
    AIRPORTS, BASEMAPS, DEFAULT_SETTINGS, POLL_INTERVAL_MS, MAX_BACKOFF_MS, PITCH_3D
} from "./config.js";
import { circle, circleBounds, distance, metersPerPixel, NM_TO_M } from "./geo.js";
import { altitudeColor, rgbCss } from "./colors.js";
import { MODELS } from "./models.js";
import { AircraftStore } from "./store.js";
import { buildLayers } from "./layers.js";
import { RadarOverlay } from "./overlay.js";
import { AircraftList, DetailsPanel, Status, fmt } from "./ui.js";

const $ = (id) => document.getElementById(id);
const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;
const isNarrow = () => innerWidth <= 760;

// ---------------------------------------------------------------------------
// Settings (persisted)
// ---------------------------------------------------------------------------

const STORAGE_KEY = "flight-radar:settings:v2";
const settings = loadSettings();

function loadSettings() {
    try {
        const saved = JSON.parse(localStorage.getItem(STORAGE_KEY));
        return { ...DEFAULT_SETTINGS, ...saved, location: { ...DEFAULT_SETTINGS.location, ...saved?.location } };
    } catch {
        return { ...DEFAULT_SETTINGS };
    }
}

function saveSettings() {
    try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
    } catch { /* storage unavailable: ignore */ }
}

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

const store = new AircraftStore();
const state = {
    selectedHex: null,
    lostAircraft: null,     // last snapshot of a selected aircraft that dropped out of coverage
    hoveredHex: null,
    following: false,
    cameraLocked: false,    // follow has caught up; camera updates are pinned to the aircraft
    centering: false,       // one-shot glide to the selected aircraft ("Centre")
    frame: 0,
    trailFrame: 0,
    lastTrailBuild: 0,
    ring: []
};

// ---------------------------------------------------------------------------
// Map + deck.gl overlay
// ---------------------------------------------------------------------------

const map = new maplibregl.Map({
    container: "map",
    style: BASEMAPS[settings.basemap] ?? BASEMAPS.dark,
    center: [settings.location.lon, settings.location.lat],
    zoom: 8,
    pitch: settings.view === "3d" ? PITCH_3D : 0,
    maxPitch: 75,
    attributionControl: { compact: true },
    fadeDuration: 0,
    // While following, every camera update (zoom buttons, scroll, rotate) stays centred on the aircraft.
    transformCameraUpdate: (camera) => {
        const a = state.following && state.cameraLocked ? store.get(state.selectedHex) : null;
        if (!a) return {};
        const goal = cameraGoal(a);
        const update = { center: new maplibregl.LngLat(goal.lon, goal.lat), elevation: goal.elevation };
        if (goal.elevation > 0) update.zoom = Math.min(camera.zoom, followMaxZoom(goal.elevation, goal.lat));
        return update;
    }
});

map.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), "bottom-right");
map.setCenterClampedToGround(false); // lets the camera orbit an aircraft at its real altitude
map.fitBounds(searchBounds(), { padding: mapPadding(), duration: 0 });

const overlay = new RadarOverlay(map, {
    pickingRadius: 8,
    onClick: (info) => {
        if (info.object) select(info.object.hex);
        else if (!state.following) deselect();
    },
    onHover: (info) => showHover(info)
});

function mapPadding() {
    if (isNarrow()) return { top: 50, bottom: 30, left: 20, right: 20 };
    return { top: 50, bottom: 40, left: 40, right: state.selectedHex ? 380 : 50 };
}

function searchBounds() {
    return circleBounds(settings.location.lat, settings.location.lon, settings.radius * NM_TO_M);
}

function updateRing() {
    state.ring = circle(settings.location.lat, settings.location.lon, settings.radius * NM_TO_M);
}

// ---------------------------------------------------------------------------
// UI components
// ---------------------------------------------------------------------------

const list = new AircraftList({ onSelect: (hex, opts) => select(hex, opts) });
const details = new DetailsPanel({
    onClose: () => deselect(),
    onFollow: () => setFollowing(!state.following),
    onCenter: () => centerOnSelected()
});
const status = new Status({ onRetry: () => poll() });

// Altitude key: discrete steps every 5,000 ft read as data rather than decoration.
$("legendScale").replaceChildren(...[0, 5, 10, 15, 20, 25, 30, 35, 40].map((k) => {
    const span = document.createElement("span");
    span.style.background = rgbCss(altitudeColor(k * 1000 + 1));
    return span;
}));

// ---------------------------------------------------------------------------
// Render loop
// ---------------------------------------------------------------------------

const TRAIL_REBUILD_MS = 250;
const MIN_FRAME_MS = 1000 / 40;
let lastFrame = 0;

function renderFrame(now) {
    requestAnimationFrame(renderFrame);
    if (now - lastFrame < MIN_FRAME_MS) return;
    lastFrame = now;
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

    const visible = [];
    for (const a of store.values()) {
        if (a.kind === "ground" && !settings.ground && a.hex !== state.selectedHex) continue;
        a.update(now, (lift[a.kind] ?? 0) * a.scale);
        visible.push(a);
    }

    const selected = state.selectedHex ? store.get(state.selectedHex) : null;

    if (now - state.lastTrailBuild > TRAIL_REBUILD_MS) {
        state.lastTrailBuild = now;
        state.trailFrame++;
        buildTrails(visible, selected, is3d);
    }

    if ((state.following || state.centering) && selected) cameraStep(selected);

    overlay.setProps({
        layers: buildLayers({
            is3d,
            aircraft: visible,
            selected,
            hoveredHex: state.hoveredHex,
            settings,
            ring: state.ring,
            sizeScale,
            zoom,
            frame: state.frame,
            trailFrame: state.trailFrame
        })
    });
}

function buildTrails(visible, selected, is3d) {
    const z = (p) => (is3d ? p[2] : 0);
    for (const a of visible) {
        if (a.kind === "ground" || !settings.trails) {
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

/** Where the camera should look for an aircraft: at the model itself in 3D, the map in 2D. */
function cameraGoal(a) {
    const elevation = settings.view === "3d" && !a.onGround ? a.modelPosition[2] : 0;
    return { lon: a.groundPosition[0], lat: a.groundPosition[1], elevation };
}

/**
 * Deepest zoom while orbiting an aircraft at height h: keeps the camera at least a quarter
 * of the aircraft's altitude away, so the ground below stays in view and loads.
 */
function followMaxZoom(heightM, lat) {
    const minDistanceM = Math.max(150, heightM * 0.25);
    const mpp = minDistanceM / (1.5 * map.getContainer().clientHeight);
    return Math.log2((40075016.686 * Math.cos((lat * Math.PI) / 180)) / (512 * mpp));
}

/** Glides the camera toward the aircraft each frame and locks on once close. */
function cameraStep(a) {
    if (state.following && state.cameraLocked) {
        // Locked: the transformCameraUpdate hook pins the camera. Nudge it when nothing else moves it.
        if (!map.isMoving()) map.jumpTo({});
        return;
    }
    if (map.isEasing()) return; // let tilt/zoom animations finish, then catch up
    const goal = cameraGoal(a);
    const c = map.getCenter();
    const e = map.getCenterElevation();
    const gap = distance(c.lat, c.lng, goal.lat, goal.lon) + Math.abs(e - goal.elevation);
    const k = reducedMotion || gap < 25 ? 1 : 0.14;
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
function groundCamera() {
    if (map.getCenterElevation() !== 0) map.jumpTo({ elevation: 0 });
}

requestAnimationFrame(renderFrame);

// ---------------------------------------------------------------------------
// Data polling
// ---------------------------------------------------------------------------

let pollTimer = null;
let pollController = null;
let failures = 0;

function schedule(delay) {
    clearTimeout(pollTimer);
    pollTimer = setTimeout(poll, delay);
}

async function poll() {
    clearTimeout(pollTimer);
    if (document.hidden) {
        status.paused();
        return; // resumed by visibilitychange
    }

    pollController?.abort();
    const controller = new AbortController();
    pollController = controller;
    const { lat, lon } = settings.location;
    const url = `/api/flights?lat=${lat.toFixed(4)}&lon=${lon.toFixed(4)}&dist=${settings.radius}`;

    status.loading();
    try {
        const response = await fetch(url, { signal: controller.signal });
        const body = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(body.error || `Server error (${response.status})`);
        if (!Array.isArray(body.ac)) throw new Error("Unexpected response from server");

        const removed = store.ingest(body.ac, performance.now());
        failures = 0;
        onDataUpdated(removed);
        schedule(POLL_INTERVAL_MS);
    } catch (error) {
        if (error.name === "AbortError") return;
        failures++;
        const delay = Math.min(MAX_BACKOFF_MS, POLL_INTERVAL_MS * 2 ** (failures - 1));
        const message = error instanceof TypeError ? "Can't reach the server" : error.message;
        status.failure(message, Math.round(delay / 1000));
        console.error("[flights]", error);
        schedule(delay);
    } finally {
        if (pollController === controller) pollController = null;
    }
}

function visibleForList() {
    const items = [];
    for (const a of store.values()) {
        if (a.kind === "ground" && !settings.ground) continue;
        items.push(a);
    }
    return items;
}

function onDataUpdated(removed) {
    const items = visibleForList();
    status.success(items.length);
    list.render(items, settings.location);

    if (state.selectedHex) {
        const a = store.get(state.selectedHex);
        if (a) {
            state.lostAircraft = a;
            details.update(a, settings.location);
            if (state.following) keepFollowedInRange(a);
        } else if (removed.has(state.selectedHex) && state.lostAircraft) {
            setFollowing(false);
            details.update(state.lostAircraft, settings.location, { lost: true });
        }
    }
}

// While following, slide the search area along with the aircraft so it never drops out of coverage.
function keepFollowedInRange(a) {
    const off = distance(settings.location.lat, settings.location.lon, a.raw.lat, a.raw.lon);
    if (off < settings.radius * NM_TO_M * 0.5) return;
    setLocation({ name: `Following ${a.label}`, code: null, lat: a.raw.lat, lon: a.raw.lon });
}

document.addEventListener("visibilitychange", () => {
    if (!document.hidden) poll();
});

// Keep "updated Xs ago" fresh.
setInterval(() => {
    status.render();
    const a = store.get(state.selectedHex);
    if (a) details.tick(a);
}, 1000);

// ---------------------------------------------------------------------------
// Selection, follow and camera actions
// ---------------------------------------------------------------------------

function select(hex, { reveal = false } = {}) {
    const a = store.get(hex);
    if (!a) return;
    if (state.selectedHex !== hex) setFollowing(false);
    state.selectedHex = hex;
    state.lostAircraft = a;
    state.lastTrailBuild = 0; // rebuild the highlighted trail right away
    details.open(a, settings.location);
    list.setSelected(hex);

    // Only move the camera when the aircraft was picked from the list and is off-screen.
    if (reveal && !isOnScreen(a)) state.centering = true;
}

function deselect() {
    if (!state.selectedHex) return;
    setFollowing(false);
    state.centering = false;
    state.selectedHex = null;
    state.lostAircraft = null;
    details.close();
    list.setSelected(null);
}

function isOnScreen(a) {
    const p = map.project([a.raw.lon, a.raw.lat]);
    const rect = map.getContainer().getBoundingClientRect();
    const right = rect.width - (isNarrow() || !state.selectedHex ? 0 : 340);
    return p.x > 0 && p.x < right && p.y > 0 && p.y < rect.height;
}

function setFollowing(on) {
    state.following = Boolean(on && store.get(state.selectedHex));
    state.cameraLocked = false;
    details.setFollowing(state.following);
    updateSearchAreaButton();
}

function centerOnSelected() {
    if (store.get(state.selectedHex)) state.centering = true;
}

// User dragging the map takes over from follow mode.
map.on("dragstart", () => {
    state.centering = false;
    setFollowing(false);
});

// ---------------------------------------------------------------------------
// Hover tooltip
// ---------------------------------------------------------------------------

const hoverTip = $("hoverTip");

function showHover(info) {
    const a = info.object;
    state.hoveredHex = a?.hex ?? null;
    map.getCanvas().style.cursor = a ? "pointer" : "";

    if (!a || isNarrow()) {
        hoverTip.hidden = true;
        return;
    }
    const alt = fmt.altitude(a).value;
    const speed = Number.isFinite(a.raw.gs) ? `${Math.round(a.raw.gs)} kt` : "";
    hoverTip.replaceChildren();
    const title = document.createElement("strong");
    title.textContent = a.label;
    const sub = document.createElement("span");
    sub.textContent = ` ${[a.raw.t, alt, speed].filter(Boolean).join(" · ")}`;
    hoverTip.append(title, sub);
    hoverTip.style.left = `${info.x}px`;
    hoverTip.style.top = `${info.y}px`;
    hoverTip.hidden = false;
}

map.getCanvas().addEventListener("mouseleave", () => {
    hoverTip.hidden = true;
    state.hoveredHex = null;
});

// ---------------------------------------------------------------------------
// Location picker
// ---------------------------------------------------------------------------

const locationButton = $("locationButton");
const locationPopover = $("locationPopover");
const locationFilter = $("locationFilter");
const locationList = $("locationList");
let activeIndex = -1;

function renderLocations() {
    const q = locationFilter.value.trim().toLowerCase();
    const matches = AIRPORTS.filter((a) => `${a.code} ${a.name}`.toLowerCase().includes(q));
    activeIndex = matches.length ? 0 : -1;
    locationList.replaceChildren(...matches.map((a, i) => {
        const li = document.createElement("li");
        li.setAttribute("role", "option");
        li.id = `loc-${a.code}`;
        li.dataset.code = a.code;
        li.setAttribute("aria-selected", String(settings.location.code === a.code));
        li.classList.toggle("is-active", i === activeIndex);
        const name = document.createElement("span");
        name.textContent = a.name;
        const code = document.createElement("span");
        code.className = "code";
        code.textContent = a.code;
        li.append(name, code);
        return li;
    }));
    if (!matches.length) {
        const li = document.createElement("li");
        li.textContent = "No airports match";
        li.style.color = "var(--text-faint)";
        li.style.cursor = "default";
        locationList.append(li);
    }
}

function setActive(index) {
    const items = [...locationList.querySelectorAll("li[data-code]")];
    if (!items.length) return;
    activeIndex = (index + items.length) % items.length;
    items.forEach((li, i) => li.classList.toggle("is-active", i === activeIndex));
    items[activeIndex].scrollIntoView({ block: "nearest" });
    locationFilter.setAttribute("aria-activedescendant", items[activeIndex].id);
}

function openLocations(open) {
    locationPopover.hidden = !open;
    locationButton.setAttribute("aria-expanded", String(open));
    if (open) {
        locationFilter.value = "";
        renderLocations();
        locationFilter.focus();
    }
}

locationButton.addEventListener("click", () => openLocations(locationPopover.hidden));
locationFilter.addEventListener("input", renderLocations);
locationFilter.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown") { e.preventDefault(); setActive(activeIndex + 1); }
    else if (e.key === "ArrowUp") { e.preventDefault(); setActive(activeIndex - 1); }
    else if (e.key === "Enter") {
        const li = locationList.querySelectorAll("li[data-code]")[activeIndex];
        if (li) chooseAirport(li.dataset.code);
    } else if (e.key === "Escape") {
        openLocations(false);
        locationButton.focus();
    }
});
locationList.addEventListener("click", (e) => {
    const li = e.target.closest("li[data-code]");
    if (li) chooseAirport(li.dataset.code);
});

function chooseAirport(code) {
    const a = AIRPORTS.find((x) => x.code === code);
    openLocations(false);
    setLocation({ name: `${a.name} (${a.code})`, code: a.code, lat: a.lat, lon: a.lon }, { fly: true });
}

$("useMyLocation").addEventListener("click", () => {
    if (!navigator.geolocation) {
        status.failure("Location isn't available in this browser");
        return;
    }
    const button = $("useMyLocation");
    button.disabled = true;
    button.querySelector("span").textContent = "Locating…";
    navigator.geolocation.getCurrentPosition(
        (pos) => {
            button.disabled = false;
            button.querySelector("span").textContent = "Use my location";
            openLocations(false);
            setLocation({ name: "My location", code: null, lat: pos.coords.latitude, lon: pos.coords.longitude }, { fly: true });
        },
        (err) => {
            button.disabled = false;
            button.querySelector("span").textContent = "Use my location";
            status.failure(err.code === 1 ? "Location permission denied" : "Couldn't get your location");
        },
        { enableHighAccuracy: false, timeout: 10000, maximumAge: 300000 }
    );
});

function setLocation(location, { fly = false } = {}) {
    const moved = distance(settings.location.lat, settings.location.lon, location.lat, location.lon) > 1000;
    settings.location = location;
    saveSettings();
    $("locationName").textContent = location.name;
    updateRing();

    if (moved && fly) {
        deselect();
        store.clear();
        list.render([], settings.location);
        groundCamera();
        map.fitBounds(searchBounds(), { padding: mapPadding(), duration: reducedMotion ? 0 : 1200 });
    }
    updateSearchAreaButton();
    poll();
}

// ---------------------------------------------------------------------------
// Search radius + "search this area"
// ---------------------------------------------------------------------------

const radiusInput = $("radius");

function syncRadiusUi() {
    radiusInput.value = settings.radius;
    $("radiusValue").textContent = `${settings.radius} NM`;
    const pct = ((settings.radius - radiusInput.min) / (radiusInput.max - radiusInput.min)) * 100;
    radiusInput.style.setProperty("--fill", `${pct}%`);
}

radiusInput.addEventListener("input", () => {
    settings.radius = Number(radiusInput.value);
    syncRadiusUi();
    updateRing();
});
radiusInput.addEventListener("change", () => {
    saveSettings();
    updateSearchAreaButton();
    poll();
});

const searchAreaButton = $("searchArea");

function updateSearchAreaButton() {
    const c = map.getCenter();
    const off = distance(c.lat, c.lng, settings.location.lat, settings.location.lon);
    searchAreaButton.hidden = state.following || off < settings.radius * NM_TO_M * 0.4;
}

map.on("moveend", updateSearchAreaButton);

searchAreaButton.addEventListener("click", () => {
    const c = map.getCenter().wrap();
    setLocation({ name: `Map area · ${c.lat.toFixed(2)}, ${c.lng.toFixed(2)}`, code: null, lat: c.lat, lon: c.lng });
});

$("resetView").addEventListener("click", () => {
    setFollowing(false);
    groundCamera();
    map.fitBounds(searchBounds(), {
        padding: mapPadding(),
        pitch: settings.view === "3d" ? PITCH_3D : 0,
        bearing: 0,
        duration: reducedMotion ? 0 : 900
    });
});

// ---------------------------------------------------------------------------
// 2D / 3D
// ---------------------------------------------------------------------------

const viewButtons = document.querySelectorAll("[data-view]");

function setView(view, { animate = true } = {}) {
    settings.view = view;
    saveSettings();
    viewButtons.forEach((b) => b.setAttribute("aria-checked", String(b.dataset.view === view)));
    state.lastTrailBuild = 0;
    if (!animate) return;
    if (view === "2d") groundCamera();
    // Only tilt the camera; the map centre stays where the user left it.
    map.easeTo({
        pitch: view === "3d" ? PITCH_3D : 0,
        ...(view === "2d" ? { bearing: 0 } : {}),
        duration: reducedMotion ? 0 : 900
    });
}

viewButtons.forEach((b) => b.addEventListener("click", () => setView(b.dataset.view)));

// Tilting the map by hand (right-drag / two-finger drag) switches to 3D automatically.
map.on("pitchend", () => {
    if (settings.view === "2d" && map.getPitch() > 15) setView("3d", { animate: false });
});

// ---------------------------------------------------------------------------
// Display options
// ---------------------------------------------------------------------------

document.querySelectorAll("[data-basemap]").forEach((b) => {
    b.addEventListener("click", () => setBasemap(b.dataset.basemap));
});

function setBasemap(key) {
    if (!BASEMAPS[key]) return;
    const changed = settings.basemap !== key;
    settings.basemap = key;
    saveSettings();
    document.querySelectorAll("[data-basemap]").forEach((b) => b.setAttribute("aria-checked", String(b.dataset.basemap === key)));
    if (changed) map.setStyle(BASEMAPS[key]);
}

for (const [id, key] of [["optLabels", "labels"], ["optTrails", "trails"], ["optStems", "stems"], ["optGround", "ground"]]) {
    const input = $(id);
    input.checked = settings[key];
    input.addEventListener("change", () => {
        settings[key] = input.checked;
        saveSettings();
        state.lastTrailBuild = 0;
        if (key === "ground") onDataUpdated(new Set());
    });
}

// Close popovers on outside click
document.addEventListener("pointerdown", (e) => {
    if (!locationPopover.hidden && !$("locationCombo").contains(e.target)) openLocations(false);
});

// ---------------------------------------------------------------------------
// Sidebar visibility
// ---------------------------------------------------------------------------

function setSidebar(open) {
    settings.sidebar = open;
    saveSettings();
    document.body.classList.toggle("sidebar-hidden", !open);
    $("sidebarOpen").hidden = open;
    // The map keeps its centre on resize, so it shifts only by the change in width.
    requestAnimationFrame(() => map.resize());
}

$("sidebarClose").addEventListener("click", () => setSidebar(false));
$("sidebarOpen").addEventListener("click", () => setSidebar(true));

// ---------------------------------------------------------------------------
// List panel collapse
// ---------------------------------------------------------------------------

const listToggle = $("listToggle");
listToggle.addEventListener("click", () => {
    const open = listToggle.getAttribute("aria-expanded") !== "true";
    listToggle.setAttribute("aria-expanded", String(open));
    $("listBody").hidden = !open;
});
if (isNarrow()) listToggle.click();

// ---------------------------------------------------------------------------
// Keyboard shortcuts
// ---------------------------------------------------------------------------

document.addEventListener("keydown", (e) => {
    const typing = e.target.matches("input, select, textarea");
    if (e.key === "Escape") {
        if (!locationPopover.hidden) return openLocations(false);
        if (typing) return e.target.blur();
        return deselect();
    }
    if (typing || e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === "3") setView(settings.view === "3d" ? "2d" : "3d");
    else if (e.key === "[" && !isNarrow()) setSidebar(settings.sidebar === false);
    else if (e.key === "f" && state.selectedHex) setFollowing(!state.following);
    else if (e.key === "/") {
        e.preventDefault();
        if (settings.sidebar === false) setSidebar(true);
        if (listToggle.getAttribute("aria-expanded") !== "true") listToggle.click();
        $("listFilter").focus();
    }
});

// ---------------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------------

$("locationName").textContent = settings.location.name;
syncRadiusUi();
updateRing();
setView(settings.view, { animate: false });
setBasemap(settings.basemap);
if (settings.sidebar === false && !isNarrow()) setSidebar(false);
poll();
