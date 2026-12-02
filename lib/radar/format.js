// Display formatting shared by the React components.

import { compassPoint } from "./geo.js";

export const nf = new Intl.NumberFormat();

/** "BOEING 737 MAX 8" → "Boeing 737 MAX 8": only the all-caps manufacturer name is softened. */
export const titleCase = (text) => text?.replace(/^([A-Z]{4,})\b/, (w) => w[0] + w.slice(1).toLowerCase());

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

export const SOURCES = {
    adsb_icao: "ADS-B", adsb_icao_nt: "ADS-B", adsr_icao: "ADS-R", tisb_icao: "TIS-B",
    adsc: "ADS-C", mlat: "MLAT", mode_s: "Mode S", adsb_other: "ADS-B", adsr_other: "ADS-R",
    tisb_other: "TIS-B", tisb_trackfile: "TIS-B"
};

export const CATEGORY_NAMES = {
    A1: "Light", A2: "Small", A3: "Large", A4: "High vortex", A5: "Heavy", A6: "High performance",
    A7: "Rotorcraft", B1: "Glider", B2: "Balloon", B4: "Ultralight", B6: "Drone",
    C1: "Emergency vehicle", C2: "Service vehicle", C3: "Obstacle"
};
