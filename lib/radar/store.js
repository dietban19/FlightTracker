// Aircraft state: ingests API snapshots and predicts smooth positions between them.
//
// Each report is a "fix" (position at a known time). Between reports we dead-reckon
// along the ground track using ground speed, turn rate and vertical rate. When a new
// fix disagrees with the prediction, the difference is blended out over CORRECTION_MS
// so aircraft never visibly jump.

import {
    destination, distance, angleDelta, normalizeHeading,
    FT_TO_M, KT_TO_MS, FPM_TO_MS
} from "./geo.js";
import { altitudeColor } from "./colors.js";
import {
    MAX_EXTRAPOLATION_S, STALE_AFTER_S, TRAIL_MAX_POINTS, CORRECTION_MS
} from "./config.js";

const SNAP_DISTANCE_M = 4000;      // corrections larger than this are applied instantly
const MAX_TURN_EXTRAPOLATION_S = 8;
const MAX_CLIMB_EXTRAPOLATION_S = 8;
const ALT_GLITCH_M = 600;          // a single report this far off the expected altitude is held back
const ALT_TAU_S = 1.2;             // time constants for easing the drawn altitude and attitude
const PITCH_TAU_S = 1.4;
const ROLL_TAU_S = 0.9;
const GRAVITY = 9.81;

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

const smoothstep = (t) => t * t * (3 - 2 * t);
/** Fraction of the remaining distance to close this frame for a first-order ease. */
const ease = (dt, tau) => 1 - Math.exp(-dt / tau);

class Aircraft {
    constructor(raw) {
        this.hex = raw.hex;
        this.kind = classify(raw);
        this.trail = [];
        this.trailVersion = 0;
        this.correction = null;
        this.heading = 0;
        // Render state, mutated in place every frame.
        this.position = [0, 0, 0];      // [lon, lat, alt m] true position
        this.groundPosition = [0, 0, 0];
        this.modelPosition = [0, 0, 0]; // lifted so the scaled-up model clears the ground
        this.orientation = [0, 0, 0];   // deck.gl [pitch, yaw, roll]
        this.color = [255, 255, 255];
        this.stale = false;
        // Eased render state (null until the first frame)
        this.drawAlt = null;
        this.pitch = 0;
        this.roll = 0;
        this.lastFrameAt = null;
        this.vrSmooth = null;
        this.geomOffset = 0;      // alt_geom − alt_baro, so either source gives the same height
        this.pendingAlt = null;
        this.ingest(raw, performance.now());
    }

    ingest(raw, receivedAt) {
        const prevRaw = this.raw;
        this.raw = raw;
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
        const gs = Number.isFinite(raw.gs) ? raw.gs * KT_TO_MS : 0;

        // Heading: ground track is the direction of travel. When it is missing (common for
        // parked aircraft) fall back to the reported nose heading, then the last known value.
        let track = raw.track;
        if (!Number.isFinite(track) || (this.onGround && gs < 1.5)) {
            track = [raw.true_heading, raw.mag_heading, raw.track].find(Number.isFinite);
        }
        if (!Number.isFinite(track)) track = this.fix?.track ?? 0;

        // Vertical rate is noisy in ADS-B; average successive reports so the climb stays steady.
        const rawVr = [raw.geom_rate, raw.baro_rate].find(Number.isFinite) ?? 0;
        this.vrSmooth = this.vrSmooth == null || this.onGround ? rawVr : this.vrSmooth + (rawVr - this.vrSmooth) * 0.45;

        // Altitude: one consistent source. Barometric when present, otherwise GPS height
        // corrected by the last seen difference between the two.
        if (Number.isFinite(raw.alt_baro) && Number.isFinite(raw.alt_geom)) this.geomOffset = raw.alt_geom - raw.alt_baro;
        let altFt = Number.isFinite(raw.alt_baro) ? raw.alt_baro
            : Number.isFinite(raw.alt_geom) ? raw.alt_geom - this.geomOffset
            : this.fix ? this.fix.alt / FT_TO_M : 0;
        let altM = this.onGround ? 0 : Math.max(0, altFt * FT_TO_M);

        // Hold back a single report that is far off what we expected; accept it if the next agrees.
        if (this.fix && !this.onGround && prevRaw?.alt_baro !== "ground") {
            const expected = this.predict(receivedAt - age * 1000, false).alt;
            const confirmed = this.pendingAlt != null && Math.abs(altM - this.pendingAlt) < 150;
            if (Math.abs(altM - expected) > ALT_GLITCH_M && !confirmed) {
                this.pendingAlt = altM;
                altM = expected;
            } else {
                this.pendingAlt = null;
            }
        }

        const fix = {
            t: receivedAt - age * 1000,
            lat: raw.lat,
            lon: raw.lon,
            alt: altM,
            gs,
            track,
            trackRate: Number.isFinite(raw.track_rate) ? raw.track_rate : 0,
            vr: this.onGround ? 0 : this.vrSmooth * FPM_TO_MS,
            roll: Number.isFinite(raw.roll) ? raw.roll : null
        };

        // Blend from where the aircraft is drawn now to where the new fix says it should be.
        if (this.fix && prevRaw) {
            const before = this.predict(receivedAt, true);
            this.fix = fix;
            const after = this.predict(receivedAt, false);
            const jump = distance(before.lat, before.lon, after.lat, after.lon);
            this.correction = jump > SNAP_DISTANCE_M ? null : {
                t: receivedAt,
                lat: before.lat - after.lat,
                lon: before.lon - after.lon,
                heading: angleDelta(after.heading, before.heading)
            };
            if (jump > SNAP_DISTANCE_M) {
                this.trail = [];
                this.trailVersion++;
            }
        } else {
            this.fix = fix;
        }

        this.pushTrail(fix);
    }

    pushTrail(fix) {
        const last = this.trail[this.trail.length - 1];
        if (last && distance(last[1], last[0], fix.lat, fix.lon) < 25) return;
        this.trail.push([fix.lon, fix.lat, fix.alt]);
        if (this.trail.length > TRAIL_MAX_POINTS) this.trail.shift();
        this.trailVersion++;
    }

    /** Dead-reckoned state at time `now` (performance.now() ms). */
    predict(now, withCorrection = true) {
        const f = this.fix;
        const elapsed = Math.max(0, (now - f.t) / 1000);
        const dt = Math.min(elapsed, MAX_EXTRAPOLATION_S);
        const turnT = Math.min(dt, MAX_TURN_EXTRAPOLATION_S);

        let heading = f.track + f.trackRate * turnT;
        let lat = f.lat;
        let lon = f.lon;

        if (f.gs > 0.5) {
            // Travel along the average heading over the interval (approximates the turn arc).
            const avgHeading = f.track + (f.trackRate * turnT) / 2;
            [lat, lon] = destination(f.lat, f.lon, avgHeading, f.gs * dt);
        }
        let alt = Math.max(0, f.alt + f.vr * Math.min(dt, MAX_CLIMB_EXTRAPOLATION_S));

        if (withCorrection && this.correction) {
            const progress = (now - this.correction.t) / CORRECTION_MS;
            if (progress >= 1) {
                this.correction = null;
            } else {
                const k = 1 - smoothstep(Math.max(0, progress));
                lat += this.correction.lat * k;
                lon += this.correction.lon * k;
                heading += this.correction.heading * k;
            }
        }

        return { lat, lon, alt, heading: normalizeHeading(heading), elapsed };
    }

    /** Updates render arrays for this frame. `lift` = metres to raise the model by. */
    update(now, lift) {
        const p = this.predict(now);
        const f = this.fix;
        const first = this.lastFrameAt == null;
        const dt = first ? 0 : Math.min(0.5, Math.max(0, (now - this.lastFrameAt) / 1000));
        this.lastFrameAt = now;

        this.heading = p.heading;
        this.stale = p.elapsed > STALE_AFTER_S;

        // Altitude: move with the climb rate (so steady climbs don't lag), and ease out any
        // remaining difference to the predicted height instead of jumping to it.
        if (first || this.onGround) {
            this.drawAlt = p.alt;
        } else {
            const climbing = p.elapsed < MAX_CLIMB_EXTRAPOLATION_S;
            if (climbing) this.drawAlt += f.vr * dt;
            this.drawAlt += (p.alt - this.drawAlt) * ease(dt, ALT_TAU_S);
            this.drawAlt = Math.max(0, this.drawAlt);
        }
        this.predictedAltFt = this.drawAlt / FT_TO_M;

        this.position[0] = p.lon;
        this.position[1] = p.lat;
        this.position[2] = this.drawAlt;
        this.groundPosition[0] = p.lon;
        this.groundPosition[1] = p.lat;
        this.modelPosition[0] = p.lon;
        this.modelPosition[1] = p.lat;
        this.modelPosition[2] = this.drawAlt + lift;

        // Attitude: climb angle from vertical/ground speed, bank from reported roll or turn
        // rate. Both are eased so the model never snaps when a new report arrives.
        let pitchTarget = 0;
        let rollTarget = 0;
        if (!this.onGround && f.gs > 30) {
            pitchTarget = Math.max(-10, Math.min(12, (Math.atan2(f.vr, f.gs) * 180) / Math.PI));
            rollTarget = f.roll ?? (Math.atan((f.gs * f.trackRate * Math.PI) / 180 / GRAVITY) * 180) / Math.PI;
            rollTarget = Math.max(-35, Math.min(35, rollTarget));
        }
        if (first) {
            this.pitch = pitchTarget;
            this.roll = rollTarget;
        } else {
            this.pitch += (pitchTarget - this.pitch) * ease(dt, PITCH_TAU_S);
            this.roll += (rollTarget - this.roll) * ease(dt, ROLL_TAU_S);
        }
        this.orientation[0] = -this.pitch;
        this.orientation[1] = 90 - p.heading;
        this.orientation[2] = this.roll;
    }
}

export class AircraftStore {
    constructor() {
        this.aircraft = new Map();
    }

    /** Merge a snapshot. Returns the set of hex ids that were removed. */
    ingest(list, receivedAt = performance.now()) {
        const seen = new Set();
        for (const raw of list) {
            if (!raw.hex || !Number.isFinite(raw.lat) || !Number.isFinite(raw.lon)) continue;
            seen.add(raw.hex);
            const existing = this.aircraft.get(raw.hex);
            if (existing) existing.ingest(raw, receivedAt);
            else this.aircraft.set(raw.hex, new Aircraft(raw));
        }

        const removed = new Set();
        for (const hex of this.aircraft.keys()) {
            if (!seen.has(hex)) {
                this.aircraft.delete(hex);
                removed.add(hex);
            }
        }
        return removed;
    }

    /** Add or update one aircraft without touching the others (e.g. a search result). */
    add(raw, receivedAt = performance.now()) {
        if (!raw?.hex || !Number.isFinite(raw.lat) || !Number.isFinite(raw.lon)) return null;
        const existing = this.aircraft.get(raw.hex);
        if (existing) existing.ingest(raw, receivedAt);
        else this.aircraft.set(raw.hex, new Aircraft(raw));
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
