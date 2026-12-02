// Geodesy helpers. Distances in metres, angles in degrees.

export const EARTH_RADIUS_M = 6371008.8;
export const NM_TO_M = 1852;
export const FT_TO_M = 0.3048;
export const KT_TO_MS = 0.514444;
export const FPM_TO_MS = 0.00508;

const RAD = Math.PI / 180;
const DEG = 180 / Math.PI;

/** Point reached travelling `distM` metres from (lat, lon) on initial bearing `bearingDeg`. */
export function destination(lat, lon, bearingDeg, distM) {
    const d = distM / EARTH_RADIUS_M;
    const b = bearingDeg * RAD;
    const p1 = lat * RAD;
    const l1 = lon * RAD;
    const sinP2 = Math.sin(p1) * Math.cos(d) + Math.cos(p1) * Math.sin(d) * Math.cos(b);
    const p2 = Math.asin(sinP2);
    const l2 = l1 + Math.atan2(Math.sin(b) * Math.sin(d) * Math.cos(p1), Math.cos(d) - Math.sin(p1) * sinP2);
    return [p2 * DEG, normalizeLon(l2 * DEG)];
}

export function distance(lat1, lon1, lat2, lon2) {
    const dp = (lat2 - lat1) * RAD;
    const dl = (lon2 - lon1) * RAD;
    const a = Math.sin(dp / 2) ** 2 + Math.cos(lat1 * RAD) * Math.cos(lat2 * RAD) * Math.sin(dl / 2) ** 2;
    return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(a)));
}

export function bearing(lat1, lon1, lat2, lon2) {
    const p1 = lat1 * RAD;
    const p2 = lat2 * RAD;
    const dl = (lon2 - lon1) * RAD;
    const y = Math.sin(dl) * Math.cos(p2);
    const x = Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dl);
    return normalizeHeading(Math.atan2(y, x) * DEG);
}

/** Closed ring of [lon, lat] around a centre. */
export function circle(lat, lon, radiusM, steps = 128) {
    const ring = [];
    for (let i = 0; i <= steps; i++) {
        const [la, lo] = destination(lat, lon, (i / steps) * 360, radiusM);
        ring.push([lo, la]);
    }
    return ring;
}

export function circleBounds(lat, lon, radiusM) {
    const [north] = destination(lat, lon, 0, radiusM);
    const [south] = destination(lat, lon, 180, radiusM);
    const [, east] = destination(lat, lon, 90, radiusM);
    const [, west] = destination(lat, lon, 270, radiusM);
    return [[west, south], [east, north]];
}

/** Metres per CSS pixel at a latitude for MapLibre's 512px tiles. */
export function metersPerPixel(lat, zoom) {
    return (40075016.686 * Math.cos(lat * RAD)) / (512 * 2 ** zoom);
}

export const normalizeHeading = (deg) => ((deg % 360) + 360) % 360;
export const normalizeLon = (deg) => ((((deg + 180) % 360) + 360) % 360) - 180;

/** Signed shortest difference b - a in degrees, in (-180, 180]. */
export function angleDelta(a, b) {
    const d = normalizeHeading(b - a);
    return d > 180 ? d - 360 : d;
}

const COMPASS = ["N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE", "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW"];
export const compassPoint = (deg) => COMPASS[Math.round(normalizeHeading(deg) / 22.5) % 16];
