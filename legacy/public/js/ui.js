// DOM rendering for the aircraft list, the details panel and the status bar.

import { rgbCss } from "./colors.js";
import { distance, bearing, compassPoint, NM_TO_M } from "./geo.js";

const $ = (id) => document.getElementById(id);
const nf = new Intl.NumberFormat();

/** "BOEING 737 MAX 8" → "Boeing 737 MAX 8": only the all-caps manufacturer name is softened. */
const titleCase = (text) => text?.replace(/^([A-Z]{4,})\b/, (w) => w[0] + w.slice(1).toLowerCase());

// ---------------------------------------------------------------------------
// Formatting
// ---------------------------------------------------------------------------

export const fmt = {
    altitude(a) {
        if (a.onGround) return { value: "Ground", sub: "" };
        if (a.altFt == null) return { value: "—", sub: "" };
        const ft = Math.round(a.altFt / 25) * 25;
        const sub = ft >= 18000
            ? `FL${String(Math.round(ft / 100)).padStart(3, "0")}`
            : `${nf.format(Math.round(ft * 0.3048))} m`;
        return { value: `${nf.format(ft)} ft`, sub };
    },
    speed(raw) {
        if (!Number.isFinite(raw.gs)) return { value: "—", sub: "" };
        return { value: `${Math.round(raw.gs)} kt`, sub: `${nf.format(Math.round(raw.gs * 1.852))} km/h` };
    },
    track(a) {
        const t = a.fix?.track;
        if (!Number.isFinite(t)) return { value: "—", sub: "" };
        return { value: `${String(Math.round(t) % 360).padStart(3, "0")}°`, sub: compassPoint(t) };
    },
    verticalRate(a) {
        const raw = a.raw;
        const vr = [raw.geom_rate, raw.baro_rate].find(Number.isFinite);
        if (a.onGround || vr == null) return { value: "—", sub: "", cls: "" };
        if (Math.abs(vr) < 128) return { value: "Level", sub: `${vr > 0 ? "+" : ""}${vr} ft/min`, cls: "" };
        return {
            value: `${vr > 0 ? "▲" : "▼"} ${nf.format(Math.abs(vr))}`,
            sub: vr > 0 ? "ft/min · climbing" : "ft/min · descending",
            cls: vr > 0 ? "climb" : "descend"
        };
    },
    ago(seconds) {
        if (seconds < 1.5) return "just now";
        if (seconds < 90) return `${Math.round(seconds)}s ago`;
        return `${Math.round(seconds / 60)} min ago`;
    }
};

const SOURCES = {
    adsb_icao: "ADS-B", adsb_icao_nt: "ADS-B", adsr_icao: "ADS-R", tisb_icao: "TIS-B",
    adsc: "ADS-C", mlat: "MLAT", mode_s: "Mode S", adsb_other: "ADS-B", adsr_other: "ADS-R",
    tisb_other: "TIS-B", tisb_trackfile: "TIS-B"
};

const CATEGORY_NAMES = {
    A1: "Light", A2: "Small", A3: "Large", A4: "High vortex", A5: "Heavy", A6: "High performance",
    A7: "Rotorcraft", B1: "Glider", B2: "Balloon", B4: "Ultralight", B6: "Drone",
    C1: "Emergency vehicle", C2: "Service vehicle", C3: "Obstacle"
};

// ---------------------------------------------------------------------------
// Aircraft list
// ---------------------------------------------------------------------------

export class AircraftList {
    constructor({ onSelect }) {
        this.el = $("aircraftList");
        this.empty = $("listEmpty");
        this.filterInput = $("listFilter");
        this.sortSelect = $("listSort");
        this.count = $("aircraftCount");
        this.rows = new Map();
        this.selectedHex = null;
        this.lastItems = [];
        this.center = null;

        this.el.addEventListener("click", (e) => {
            const li = e.target.closest("li[data-hex]");
            if (li) onSelect(li.dataset.hex, { reveal: true });
        });
        this.el.addEventListener("keydown", (e) => {
            const li = e.target.closest("li[data-hex]");
            if (!li) return;
            if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                onSelect(li.dataset.hex, { reveal: true });
            } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                e.preventDefault();
                (e.key === "ArrowDown" ? li.nextElementSibling : li.previousElementSibling)?.focus();
            }
        });

        const rerender = () => this.render(this.lastItems, this.center);
        this.filterInput.addEventListener("input", rerender);
        this.sortSelect.addEventListener("change", rerender);
    }

    render(items, center) {
        this.lastItems = items;
        this.center = center;
        const query = this.filterInput.value.trim().toLowerCase();
        const sort = this.sortSelect.value;

        const rows = [];
        for (const a of items) {
            const raw = a.raw;
            if (query) {
                const haystack = `${a.callsign} ${raw.r ?? ""} ${raw.t ?? ""} ${raw.desc ?? ""} ${raw.ownOp ?? ""} ${a.hex}`.toLowerCase();
                if (!haystack.includes(query)) continue;
            }
            rows.push({ a, dist: center ? distance(center.lat, center.lon, raw.lat, raw.lon) : 0 });
        }

        const by = {
            distance: (x, y) => x.dist - y.dist,
            altitude: (x, y) => (y.a.altFt ?? -1) - (x.a.altFt ?? -1),
            speed: (x, y) => (y.a.raw.gs ?? -1) - (x.a.raw.gs ?? -1),
            callsign: (x, y) => x.a.label.localeCompare(y.a.label)
        }[sort];
        rows.sort((x, y) => (y.a.emergency ? 1 : 0) - (x.a.emergency ? 1 : 0) || by(x, y));

        const keep = new Set();
        const fragment = document.createDocumentFragment();
        for (const { a } of rows) {
            keep.add(a.hex);
            fragment.appendChild(this.row(a));
        }
        for (const [hex, li] of this.rows) {
            if (!keep.has(hex)) {
                li.remove();
                this.rows.delete(hex);
            }
        }
        this.el.appendChild(fragment);

        this.count.textContent = items.length;
        this.empty.hidden = rows.length > 0;
        this.empty.textContent = items.length ? "No aircraft match your search." : "No aircraft in this area right now.";
    }

    row(a) {
        let li = this.rows.get(a.hex);
        if (!li) {
            li = document.createElement("li");
            li.dataset.hex = a.hex;
            li.tabIndex = 0;
            li.setAttribute("role", "option");
            li.innerHTML = `<span class="dot"></span><div><div class="primary"></div><div class="secondary"></div></div><div class="meta"><strong></strong><span></span></div>`;
            this.rows.set(a.hex, li);
        }
        const raw = a.raw;
        const [dot, , meta] = li.children;
        const [primary, secondary] = li.children[1].children;
        dot.style.background = rgbCss(a.color);
        primary.textContent = a.label;
        secondary.textContent = [raw.t, raw.r, raw.ownOp].filter(Boolean).join(" · ") || "Unknown type";
        meta.children[0].textContent = a.onGround ? "GND" : a.altFt != null ? `${nf.format(Math.round(a.altFt / 100) * 100)} ft` : "—";
        meta.children[1].textContent = Number.isFinite(raw.gs) ? `${Math.round(raw.gs)} kt` : "";
        li.classList.toggle("emergency", Boolean(a.emergency));
        li.setAttribute("aria-selected", String(a.hex === this.selectedHex));
        return li;
    }

    setSelected(hex) {
        this.rows.get(this.selectedHex)?.setAttribute("aria-selected", "false");
        this.selectedHex = hex;
        const li = this.rows.get(hex);
        if (li) {
            li.setAttribute("aria-selected", "true");
            li.scrollIntoView({ block: "nearest" });
        }
    }
}

// ---------------------------------------------------------------------------
// Details panel
// ---------------------------------------------------------------------------

export class DetailsPanel {
    constructor({ onClose, onFollow, onCenter }) {
        this.el = $("details");
        this.hex = null;
        $("closeDetails").addEventListener("click", onClose);
        $("followButton").addEventListener("click", onFollow);
        $("centerButton").addEventListener("click", onCenter);
    }

    open(a, center) {
        const switching = this.hex !== a.hex;
        this.hex = a.hex;
        this.el.hidden = false;
        document.body.classList.add("has-details");
        this.update(a, center);
        if (switching) this.el.scrollTop = 0;
    }

    close() {
        this.hex = null;
        this.el.hidden = true;
        document.body.classList.remove("has-details");
    }

    setFollowing(on) {
        $("followButton").setAttribute("aria-pressed", String(on));
    }

    update(a, center, { lost = false } = {}) {
        const raw = a.raw;
        $("dCallsign").textContent = a.label;
        $("dOperator").textContent = raw.ownOp || "";

        $("dMeta").textContent = [titleCase(raw.desc) || raw.t, raw.r].filter(Boolean).join("  ·  ");

        const alert = $("dAlert");
        const alertText = lost ? "Signal lost — this aircraft is no longer being tracked." : a.emergency;
        alert.hidden = !alertText;
        alert.textContent = alertText || "";

        const alt = fmt.altitude(a);
        $("dAlt").textContent = alt.value;
        $("dAltSub").textContent = alt.sub;

        const speed = fmt.speed(raw);
        $("dSpeed").textContent = speed.value;
        $("dSpeedSub").textContent = speed.sub;

        const track = fmt.track(a);
        $("dTrack").textContent = track.value;
        $("dTrackSub").textContent = track.sub;
        $("dCompass").style.transform = `rotate(${a.fix?.track ?? 0}deg)`;

        const vr = fmt.verticalRate(a);
        const vs = $("dVs");
        vs.textContent = vr.value;
        vs.className = `readout__value mono ${vr.cls}`;
        $("dVsSub").textContent = vr.sub;

        $("followButton").disabled = lost;
        $("centerButton").disabled = lost;

        // Facts, grouped
        const groups = [];
        const group = (title) => {
            const rows = [];
            groups.push({ title, rows });
            return (label, value, cls) => value != null && value !== "" && rows.push([label, value, cls]);
        };

        const flight = group("Flight");
        flight("Squawk", raw.squawk, a.emergency ? "is-danger" : "");
        if (Number.isFinite(raw.nav_altitude_mcp)) flight("Selected altitude", `${nf.format(raw.nav_altitude_mcp)} ft`);
        if (Number.isFinite(raw.ias)) flight("Airspeed", `${raw.ias} kt IAS${Number.isFinite(raw.tas) ? ` · ${raw.tas} TAS` : ""}`);
        if (Number.isFinite(raw.mach)) flight("Mach", raw.mach.toFixed(3));
        if (Number.isFinite(raw.ws) && Number.isFinite(raw.wd)) flight("Wind", `${String(raw.wd).padStart(3, "0")}° / ${raw.ws} kt`);
        if (Number.isFinite(raw.oat)) flight("Outside air", `${raw.oat} °C`);

        const aircraft = group("Aircraft");
        aircraft("Type code", raw.t);
        aircraft("Category", CATEGORY_NAMES[raw.category]);
        aircraft("Registration", raw.r);
        aircraft("Operator", raw.ownOp);
        aircraft("Built", raw.year);
        aircraft("ICAO address", a.hex.toUpperCase());

        const position = group("Position");
        if (center) {
            const d = distance(center.lat, center.lon, raw.lat, raw.lon) / NM_TO_M;
            const b = bearing(center.lat, center.lon, raw.lat, raw.lon);
            position("From centre", `${d.toFixed(1)} NM ${compassPoint(b)}`);
        }
        position("Coordinates", `${raw.lat.toFixed(4)}, ${raw.lon.toFixed(4)}`);
        position("Source", SOURCES[raw.type]);
        if (Number.isFinite(raw.rssi)) position("Signal", `${raw.rssi.toFixed(1)} dBFS`);
        position("Last update", this.agoText(a), "seen");

        $("dFacts").replaceChildren(...groups.filter((g) => g.rows.length).map(({ title, rows }) => {
            const section = document.createElement("section");
            const h = document.createElement("h3");
            h.textContent = title;
            const dl = document.createElement("dl");
            for (const [label, value, cls] of rows) {
                const dt = document.createElement("dt");
                dt.textContent = label;
                const dd = document.createElement("dd");
                dd.textContent = value;
                if (cls === "seen") dd.id = "dSeen";
                else if (cls) dd.className = cls;
                dl.append(dt, dd);
            }
            section.append(h, dl);
            return section;
        }));

        $("dExternal").href = `https://globe.adsb.fi/?icao=${encodeURIComponent(a.hex)}`;
    }

    agoText(a) {
        return fmt.ago(Math.max(0, (performance.now() - a.fix.t) / 1000));
    }

    tick(a) {
        const seen = $("dSeen");
        if (seen && a) seen.textContent = this.agoText(a);
    }
}

// ---------------------------------------------------------------------------
// Status bar
// ---------------------------------------------------------------------------

export class Status {
    constructor({ onRetry }) {
        this.el = $("status");
        this.text = $("statusText");
        this.retry = $("retryButton");
        this.retry.addEventListener("click", onRetry);
        this.lastSuccess = null;
        this.count = 0;
        this.state = "loading";
        this.error = null;
    }

    loading() {
        if (this.state === "live") return; // keep showing the live count during routine refreshes
        this.set("loading", "Loading aircraft…");
    }

    success(count) {
        this.lastSuccess = performance.now();
        this.count = count;
        this.error = null;
        this.state = "live";
        this.render();
    }

    failure(message, retryInS) {
        this.error = `${message}${retryInS ? ` · retrying in ${retryInS}s` : ""}`;
        this.state = "error";
        this.render();
    }

    paused() {
        this.set("loading", "Paused while tab is hidden");
    }

    set(state, text) {
        this.state = state;
        this.el.className = `status is-${state}`;
        this.text.textContent = text;
        this.retry.hidden = state !== "error";
    }

    render() {
        if (this.state === "error") {
            this.set("error", this.error);
            return;
        }
        if (this.state !== "live") return;
        const age = (performance.now() - this.lastSuccess) / 1000;
        this.set("live", `${nf.format(this.count)} aircraft · updated ${fmt.ago(age)}`);
    }
}
