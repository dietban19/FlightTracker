// Aircraft state: metadata and reported data per aircraft, plus the drawn position.
//
// Reported data (raw, fix, trail) stays exactly as received. Movement between reports is the
// job of MotionTrack (motion.js), which draws each aircraft slightly in the past so it can
// interpolate between known positions. The render arrays below come from MotionTrack only.

import { distance, normalizeHeading, normalizeLon, EARTH_RADIUS_M, FT_TO_M, KT_TO_MS, FPM_TO_MS } from "./geo.js";
import { altitudeColor } from "./colors.js";
import { STALE_AFTER_S, TRAIL_MAX_POINTS, RETAIN_MISSING_S } from "./config.js";
import { MotionTrack } from "./motion.js";

const LIGHT_CATEGORIES = new Set(["A1", "B1", "B4", "B6"]);
const SIZE_BY_CATEGORY = { A2: 0.8, A3: 1, A4: 1.1, A5: 1.3, A6: 0.85 };
const EMERGENCY_SQUAWKS = { 7500: "Unlawful interference (7500)", 7600: "Radio failure (7600)", 7700: "General emergency (7700)" };

export function classify(raw) {
    const cat = raw.category || "";
    if (cat === "A7") return "heli";
    if (cat.startsWith("C")) return "ground";
    if (LIGHT_CATEGORIES.has(cat)) return "light";
    if (!cat && (raw.t === "GND" || raw.r === "GND")) return "ground";
    return "jet";
}

export function emergencyOf(raw) {
    if (EMERGENCY_SQUAWKS[raw.squawk]) return EMERGENCY_SQUAWKS[raw.squawk];
    if (raw.emergency && raw.emergency !== "none") {
        return `Emergency: ${raw.emergency.replace(/_/g, " ")}`;
    }
    return null;
}

export function altitudeFeet(raw) {
    if (raw.alt_baro === "ground") return 0;
    if (Number.isFinite(raw.alt_baro)) return raw.alt_baro;
    if (Number.isFinite(raw.alt_geom)) return raw.alt_geom;
    return null;
}

const ACCEPTED = new Set(["added", "inserted", "reset"]);

class Aircraft {
    constructor(raw, receivedAt, dataAt) {
        this.hex = raw.hex;
        this.kind = classify(raw);
        this.motion = new MotionTrack();
        this.trail = [];            // reported positions [lon, lat, alt m, time]
        this.trailVersion = 0;
        this.fix = null;            // newest accepted report, as used by the motion system
        this.track = null;          // reported direction of travel, for display
        this.lastSeenAt = receivedAt;
        // Render state, mutated in place every frame.
        this.heading = 0;
        this.position = [0, 0, 0];      // [lon, lat, alt m] drawn position
        this.groundPosition = [0, 0, 0];
        this.modelPosition = [0, 0, 0]; // lifted so the scaled-up model clears the ground
        this.orientation = [0, 0, 0];   // deck.gl [pitch, yaw, roll]
        this.shadowPosition = [0, 0, 0]; // where the sun casts the model's shadow on the ground
        this.shadowColor = [0, 0, 0, 0];
        this.color = [255, 255, 255];
        this.stale = false;
        this.displayTime = null;        // the moment the drawn position represents
        this.vrSmooth = null;
        this.geomOffset = 0;            // alt_geom − alt_baro, so either source gives the same height
        this.ingest(raw, receivedAt, dataAt);
    }

    /**
     * `receivedAt`: when the report arrived. `dataAt`: when the upstream snapshot was produced,
     * on the same performance.now() clock. Fix times are anchored to `dataAt` minus the report
     * age, so a late or re-served (cached) snapshot is not mistaken for fresh data.
     */
    ingest(raw, receivedAt, dataAt = receivedAt) {
        this.raw = raw;
        this.lastSeenAt = receivedAt;
        this.kind = classify(raw);
        const callsign = raw.flight?.trim() || "";
        this.callsign = /^0*$/.test(callsign) ? "" : callsign; // some transponders send all zeros
        this.label = this.callsign || raw.r || this.hex.toUpperCase();
        this.altFt = altitudeFeet(raw);
        this.onGround = raw.alt_baro === "ground";
        this.emergency = emergencyOf(raw);
        this.scale = this.kind === "jet" ? SIZE_BY_CATEGORY[raw.category] ?? 1 : 1;
        this.color = altitudeColor(this.altFt, this.onGround);

        const age = Number.isFinite(raw.seen_pos) ? raw.seen_pos : raw.seen ?? 0;
        const gs = Number.isFinite(raw.gs) ? raw.gs * KT_TO_MS : null;
        const nose = [raw.true_heading, raw.mag_heading].find(Number.isFinite);

        // Track is the direction of travel. Parked aircraft often omit it (or it is meaningless),
        // so for them the nose heading stands in. Unknown stays null: motion then estimates it.
        let track = Number.isFinite(raw.track) ? raw.track : null;
        if (nose != null && (track == null || (this.onGround && (gs ?? 0) < 1.5))) track = nose;
        if (track != null) this.track = normalizeHeading(track);

        // Vertical rate is noisy in ADS-B; average successive reports so the climb stays steady.
        const rawVr = [raw.geom_rate, raw.baro_rate].find(Number.isFinite) ?? 0;
        this.vrSmooth = this.vrSmooth == null || this.onGround ? rawVr : this.vrSmooth + (rawVr - this.vrSmooth) * 0.45;

        // Altitude: one consistent source. Barometric when present, otherwise GPS height
        // corrected by the last seen difference between the two.
        if (Number.isFinite(raw.alt_baro) && Number.isFinite(raw.alt_geom)) this.geomOffset = raw.alt_geom - raw.alt_baro;
        const altFt = Number.isFinite(raw.alt_baro) ? raw.alt_baro
            : Number.isFinite(raw.alt_geom) ? raw.alt_geom - this.geomOffset
            : null;

        const result = this.motion.addFix({
            time: dataAt - age * 1000,
            lat: raw.lat,
            lon: raw.lon,
            alt: this.onGround ? 0 : altFt == null ? null : altFt * FT_TO_M,
            groundSpeed: gs,
            track,
            trackRate: raw.track_rate,
            verticalRate: this.onGround ? 0 : this.vrSmooth * FPM_TO_MS,
            roll: raw.roll,
            heading: Number.isFinite(raw.true_heading) ? raw.true_heading : null,
            onGround: this.onGround
        }, receivedAt);

        if (result === "reset") {
            this.trail = [];
            this.trailVersion++;
        }
        if (ACCEPTED.has(result)) {
            this.fix = this.motion.newest;
            this.pushTrail(this.fix);
        } else if (!this.fix) {
            this.fix = this.motion.newest;
        }
        return result;
    }

    pushTrail(fix) {
        const last = this.trail[this.trail.length - 1];
        if (last && last[3] >= fix.time) return; // out-of-order reports don't extend the trail
        if (last && distance(last[1], last[0], fix.lat, fix.lon) < 25) return;
        this.trail.push([fix.lon, fix.lat, fix.alt, fix.time]);
        if (this.trail.length > TRAIL_MAX_POINTS) this.trail.shift();
        this.trailVersion++;
    }

    /** Number of reported trail points the drawn aircraft has already passed. */
    passedTrailPoints() {
        const t = this.displayTime ?? Infinity;
        let n = this.trail.length;
        while (n > 0 && this.trail[n - 1][3] > t) n--;
        return n;
    }

    /** Updates render arrays for frame time `now`. `lift` = metres to raise the model by. */
    update(now, lift) {
        const m = this.motion.update(now);
        this.displayTime = m.displayTime;
        this.heading = m.heading;
        this.stale = this.fix ? (now - this.fix.time) / 1000 > STALE_AFTER_S : false;
        this.predictedAltFt = m.alt / FT_TO_M;

        this.position[0] = m.lon;
        this.position[1] = m.lat;
        this.position[2] = m.alt;
        this.groundPosition[0] = m.lon;
        this.groundPosition[1] = m.lat;
        this.modelPosition[0] = m.lon;
        this.modelPosition[1] = m.lat;
        this.modelPosition[2] = m.alt + lift;

        this.orientation[0] = -m.pitch;
        this.orientation[1] = 90 - m.heading;
        this.orientation[2] = m.roll;
    }

    /**
     * Ground shadow for this frame. `perMetre` = [east, north] metres the shadow falls per metre
     * of model height (from the sun angle). It fades out between the ground and `fadeM`.
     */
    updateShadow(perMetre, baseAlpha, fadeM) {
        const fade = Math.max(0, 1 - this.position[2] / fadeM);
        this.shadowColor[3] = baseAlpha * fade * fade;
        if (this.shadowColor[3] < 1) {
            this.shadowColor[3] = 0;
            return;
        }
        const [lon, lat, h] = this.modelPosition;
        const k = (180 / Math.PI) / EARTH_RADIUS_M;
        this.shadowPosition[0] = normalizeLon(lon + (perMetre[0] * h * k) / Math.cos((lat * Math.PI) / 180));
        this.shadowPosition[1] = lat + perMetre[1] * h * k;
        this.shadowPosition[2] = 0;
    }
}

export class AircraftStore {
    constructor() {
        this.aircraft = new Map();
    }

    /**
     * Merge a snapshot. Aircraft missing from it are kept for RETAIN_MISSING_S (one dropped
     * response shouldn't make them vanish) and then removed. Returns the removed hex ids.
     */
    ingest(list, receivedAt = performance.now(), dataAt = receivedAt) {
        for (const raw of list) {
            if (!raw.hex || !Number.isFinite(raw.lat) || !Number.isFinite(raw.lon)) continue;
            const existing = this.aircraft.get(raw.hex);
            if (existing) existing.ingest(raw, receivedAt, dataAt);
            else this.aircraft.set(raw.hex, new Aircraft(raw, receivedAt, dataAt));
        }

        const removed = new Set();
        for (const [hex, a] of this.aircraft) {
            if (receivedAt - a.lastSeenAt > RETAIN_MISSING_S * 1000) {
                this.aircraft.delete(hex);
                removed.add(hex);
            }
        }
        return removed;
    }

    /** Add or update one aircraft without touching the others (e.g. a search result). */
    add(raw, receivedAt = performance.now(), dataAt = receivedAt) {
        if (!raw?.hex || !Number.isFinite(raw.lat) || !Number.isFinite(raw.lon)) return null;
        const existing = this.aircraft.get(raw.hex);
        if (existing) existing.ingest(raw, receivedAt, dataAt);
        else this.aircraft.set(raw.hex, new Aircraft(raw, receivedAt, dataAt));
        return this.aircraft.get(raw.hex);
    }

    clear() {
        this.aircraft.clear();
    }

    get(hex) {
        return this.aircraft.get(hex);
    }

    values() {
        return this.aircraft.values();
    }

    get size() {
        return this.aircraft.size;
    }
}
