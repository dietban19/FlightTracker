// Aircraft motion: turns irregular, delayed position reports into continuous movement.
//
// The old approach dead-reckoned ahead of the newest report and corrected the drawn position
// every time a new report disagreed, which showed up as surges, stalls and sideways slides on
// every poll. This module uses snapshot interpolation instead (the technique networked games
// use, see https://gafferongames.com/post/snapshot_interpolation/):
//
// 1. History. Each aircraft keeps its last few position fixes, each stamped with the time the
//    position was measured (not when it reached us). Duplicate, late and implausible reports
//    are filtered before they enter the history.
//
// 2. Display clock. Each aircraft is drawn a little in the past, at `displayTime`, so it is
//    nearly always between two known fixes. The delay adapts to how often the aircraft reports
//    and how late reports arrive. The clock only runs forward: when the delay changes, the
//    clock runs slightly faster or slower until it catches up, and never jumps.
//
// 3. Interpolation. Between two fixes the path is a cubic Hermite curve in local metres, with
//    endpoint velocities from the reported ground speed and track. Velocities that disagree
//    with the path between the fixes are pulled toward it, so noise cannot cause loops or
//    overshoot. Altitude uses a monotone Hermite curve, so it never bounces past a fix.
//
// 4. Extrapolation. If the clock passes the newest fix (late or missing data), the aircraft
//    carries on along its last velocity and turn for a bounded time, then holds still.
//
// 5. Reconciliation. When new data changes the curve under the displayed time (only after
//    extrapolation or an out-of-order report), the difference is absorbed into an offset that
//    a critically damped spring removes. Large differences snap.
//
// 6. Attitude. Heading follows the direction of travel on the curve (plus the reported crab
//    angle when the nose heading is known). Pitch follows the flight-path angle and roll the
//    reported roll or a multi-fix track trend, never the noisy second derivative of the position curve.
//    All are eased with frame-rate-independent exponentials.
//
// The architecture (per-aircraft forward-only display clock, a gap average that ignores
// coverage holes) is informed by hook-365/adsb-3d (MIT licence), reimplemented here.
//
// Times are milliseconds on one clock (performance.now() in the app). Distances are metres,
// speeds m/s, angles degrees. Headings are compass degrees (0 = north, clockwise).

import { EARTH_RADIUS_M, angleDelta, normalizeHeading, normalizeLon } from "./geo.js";
import { MOTION } from "./config.js";

const RAD = Math.PI / 180;
const DEG = 180 / Math.PI;
const GRAVITY = 9.81;
const HARD_HISTORY_LIMIT = 16; // never keep more fixes than this, whatever the display time
const MAX_LAG_S = 15;
const MAX_GAP_SEED_S = 15;

const isNum = Number.isFinite;
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const lerp = (a, b, s) => a + (b - a) * s;
const cosLat = (lat) => Math.max(0.01, Math.cos(lat * RAD));

/** Fraction of the remaining gap to close over `dt` seconds for an exponential ease with time constant `tau`. */
export const easeFactor = (dt, tau) => (tau > 0 ? 1 - Math.exp(-dt / tau) : 1);

/** Interpolates headings along the shortest arc (350° → 10° passes through 0°). */
export function lerpAngle(a, b, s) {
    return normalizeHeading(a + angleDelta(a, b) * s);
}

/** Heading interpolation that tolerates a missing side. */
function lerpAngleOpt(a, b, s) {
    if (a != null && b != null) return lerpAngle(a, b, s);
    return a ?? b ?? null;
}

/**
 * Metres east (x) and north (y) of an origin on a local flat-earth plane. Longitude differences
 * take the short way round, so a path across the antimeridian stays continuous.
 */
export function toLocal(lat0, lon0, lat, lon, out = {}) {
    let dLon = (lon - lon0) % 360;
    if (dLon > 180) dLon -= 360;
    else if (dLon < -180) dLon += 360;
    out.x = dLon * RAD * EARTH_RADIUS_M * cosLat(lat0);
    out.y = (lat - lat0) * RAD * EARTH_RADIUS_M;
    return out;
}

/** Inverse of toLocal (same origin and scale, so a round trip is exact). */
export function fromLocal(lat0, lon0, x, y, out = {}) {
    out.lat = lat0 + (y / EARTH_RADIUS_M) * DEG;
    out.lon = normalizeLon(lon0 + (x / (EARTH_RADIUS_M * cosLat(lat0))) * DEG);
    return out;
}

/** Fritsch–Carlson style tangent: never steeper than 3× the chord and never against it, so no overshoot. */
function monotoneTangent(rate, chord) {
    if (Math.abs(chord) < 0.05) return 0;
    if (!isNum(rate)) return chord;
    if (Math.sign(rate) !== Math.sign(chord)) return 0;
    return Math.sign(chord) * Math.min(Math.abs(rate), 3 * Math.abs(chord));
}

/** Copies a report into the canonical fix shape, with null for anything unknown. */
function makeFix(f) {
    return {
        time: f.time,
        lat: f.lat,
        lon: normalizeLon(f.lon),
        alt: isNum(f.alt) ? Math.max(0, f.alt) : null,
        groundSpeed: isNum(f.groundSpeed) && f.groundSpeed >= 0 ? f.groundSpeed : null,
        track: isNum(f.track) ? normalizeHeading(f.track) : null,
        trackRate: isNum(f.trackRate) ? f.trackRate : null,
        verticalRate: isNum(f.verticalRate) ? f.verticalRate : null,
        roll: isNum(f.roll) ? f.roll : null,
        heading: isNum(f.heading) ? normalizeHeading(f.heading) : null, // nose heading, when reported
        onGround: Boolean(f.onGround)
    };
}

function newSample() {
    return {
        lat: 0, lon: 0, alt: 0,
        vx: 0, vy: 0, vz: 0,         // curve velocity, m/s east/north/up
        ax: 0, ay: 0,                // curve acceleration, m/s²
        track: null,                 // interpolated reported track
        nose: null,                  // interpolated reported nose heading
        crab: 0,                     // nose heading − track (airborne, when known)
        roll: null,                  // interpolated reported roll
        bank: 0,                     // resolved bank estimate (degrees)
        trackRate: null,             // interpolated reported turn rate, deg/s
        verticalRate: null,          // interpolated reported vertical rate, m/s
        onGround: false,
        mode: "none"                 // hermite | linear | extrapolate | hold | backfill
    };
}

export class MotionTrack {
    constructor(params = MOTION) {
        this.p = params;
        this.cosMaxTangentAngle = Math.cos(params.tangentMaxAngleDeg * RAD);
        this.fixes = [];

        // Cadence and latency estimates feeding the adaptive delay.
        this.gapEma = null;
        this.gapRejects = 0;
        this.lagEma = null;
        this.lagDev = 0;
        this.delayS = this.computeDelay();

        this.displayTime = null;
        this.lastUpdate = null;
        this.pendingJump = null;
        this.pendingAlt = null;

        // Reconciliation offset (metres east/north) and its rate, removed by a critically damped spring.
        this.ox = 0;
        this.oy = 0;
        this.wx = 0;
        this.wy = 0;

        // Render state, mutated in place by update().
        this.state = {
            initialized: false,
            lat: 0, lon: 0, alt: 0,
            heading: 0, pitch: 0, roll: 0,
            speed: 0, verticalSpeed: 0,
            onGround: false,
            mode: "none",
            displayTime: null
        };

        // Scratch objects so per-frame work allocates nothing.
        this._d = { x: 0, y: 0 };
        this._d2 = { x: 0, y: 0 };
        this._v0 = { x: 0, y: 0, measured: false };
        this._v1 = { x: 0, y: 0, measured: false };
        this._pos = { lat: 0, lon: 0 };
        this._frame = newSample();
        this._before = newSample();
        this._after = newSample();
        this._expected = newSample();
    }

    get newest() {
        return this.fixes[this.fixes.length - 1] ?? null;
    }

    // -----------------------------------------------------------------------
    // Ingest
    // -----------------------------------------------------------------------

    /**
     * Adds a position report. `receivedAt` is when it reached us, on the same clock as `time`.
     * Returns what happened: added | inserted | duplicate | late | held | reset | invalid.
     * `reset` means the history restarted (a discontinuity or long coverage gap).
     */
    addFix(input, receivedAt = input?.time) {
        if (!input || !isNum(input.time) || !isNum(input.lat) || !isNum(input.lon)) return "invalid";
        const p = this.p;
        const fixes = this.fixes;
        const fix = makeFix(input);
        const newest = this.newest;

        if (fix.onGround) {
            fix.alt = 0;
            fix.verticalRate = 0;
        } else if (fix.alt == null) {
            fix.alt = newest?.alt ?? 0;
        }

        if (!newest) {
            this.noteLag(fix, receivedAt);
            return this.mutate(() => fixes.push(fix), "added");
        }

        if (this.isDuplicate(fix)) return "duplicate";
        // Conflicting measurements at the same time cannot form a valid interpolation segment.
        if (fixes.some((f) => f.time === fix.time)) return "late";
        this.noteLag(fix, receivedAt);

        // Out of order: only useful while it is still ahead of what is on screen.
        if (fix.time <= newest.time) {
            if (fix.time <= fixes[0].time || (this.displayTime != null && fix.time <= this.displayTime)) return "late";
            return this.mutate(() => {
                let i = fixes.length - 1;
                while (i > 0 && fixes[i - 1].time > fix.time) i--;
                fixes.splice(i, 0, fix);
                this.trim();
            }, "inserted");
        }

        const gapS = (fix.time - newest.time) / 1000;
        if (gapS > p.resetGapS) {
            this.pendingJump = null;
            return this.mutate(() => this.restart([fix]), "reset");
        }

        // Plausibility: compare with where the history says the aircraft should be by now.
        const expected = this.extrapolate(fixes.length - 1, fix.time, this._expected, Infinity);
        const jump = this.distanceTo(expected, fix);
        if (jump > p.jumpBaseM + p.jumpPerSecondM * gapS) {
            const pending = this.pendingJump;
            if (pending && fix.time > pending.time && this.consistent(pending, fix)) {
                // Two reports agree on the new place: it is real (e.g. a coverage gap), so restart there.
                this.pendingJump = null;
                return this.mutate(() => this.restart([pending, fix]), "reset");
            }
            this.pendingJump = fix; // hold back a single outlier until another report confirms it
            return "held";
        }
        this.pendingJump = null;

        // Altitude glitch rejection: a single report far from the expected height is held back.
        if (!fix.onGround && !newest.onGround) {
            const confirmed = this.pendingAlt != null && Math.abs(fix.alt - this.pendingAlt) < p.altConfirmM;
            if (Math.abs(fix.alt - expected.alt) > p.altGlitchM && !confirmed) {
                this.pendingAlt = fix.alt;
                fix.alt = expected.alt;
                fix.verticalRate = newest.verticalRate;
            } else {
                this.pendingAlt = null;
            }
        }

        this.noteGap(gapS);
        return this.mutate(() => {
            fixes.push(fix);
            this.trim();
        }, "added");
    }

    /** Applies a history change and moves any resulting jump at the displayed time into the offset. */
    mutate(change, result) {
        const shown = this.state.initialized && this.displayTime != null && this.fixes.length > 0;
        if (shown) this.sample(this.displayTime, this._before);
        change();
        this.delayS = this.computeDelay();
        if (shown) {
            const after = this.sample(this.displayTime, this._after);
            const d = toLocal(after.lat, after.lon, this._before.lat, this._before.lon, this._d2);
            this.ox += d.x;
            this.oy += d.y;
            if (Math.hypot(this.ox, this.oy) > this.p.snapDistanceM) this.clearOffset();
        }
        return result;
    }

    restart(fixes) {
        this.fixes = fixes;
        this.pendingAlt = null;
    }

    clearOffset() {
        this.ox = this.oy = this.wx = this.wy = 0;
    }

    /** Drops old fixes, but never the segment currently on screen. */
    trim() {
        const f = this.fixes;
        while (
            f.length > HARD_HISTORY_LIMIT ||
            (f.length > this.p.maxFixes && (this.displayTime == null || f[1].time <= this.displayTime))
        ) {
            f.shift();
        }
    }

    /** The same measurement served again (cached responses, stale positions with a shifted timestamp). */
    isDuplicate(fix) {
        const p = this.p;
        for (const f of this.fixes) {
            if (Math.abs(f.time - fix.time) <= p.duplicateWindowS * 1000 && this.distanceTo(f, fix) <= p.duplicateDistanceM) {
                return true;
            }
        }
        // A moving aircraft cannot be at exactly the same spot again: this is an old position re-served.
        const newest = this.newest;
        if ((newest.groundSpeed ?? 0) > p.movingSpeed && this.distanceTo(newest, fix) <= p.duplicateDistanceM) return true;
        return false;
    }

    consistent(from, to) {
        const p = this.p;
        const dt = (to.time - from.time) / 1000;
        let ex = 0;
        let ey = 0;
        if (from.groundSpeed != null && from.track != null) {
            ex = from.groundSpeed * Math.sin(from.track * RAD) * dt;
            ey = from.groundSpeed * Math.cos(from.track * RAD) * dt;
        }
        const d = toLocal(from.lat, from.lon, to.lat, to.lon, this._d2);
        const limit = p.jumpBaseM + p.jumpPerSecondM * dt + (from.groundSpeed == null ? p.maxSpeed * dt : 0);
        return Math.hypot(d.x - ex, d.y - ey) <= limit;
    }

    distanceTo(a, b) {
        const d = toLocal(a.lat, a.lon, b.lat, b.lon, this._d2);
        return Math.hypot(d.x, d.y);
    }

    noteLag(fix, receivedAt) {
        if (!isNum(receivedAt)) return;
        const lag = clamp((receivedAt - fix.time) / 1000, 0, MAX_LAG_S);
        if (this.lagEma == null) {
            this.lagEma = lag;
            return;
        }
        const a = this.p.lagEmaAlpha;
        this.lagDev += a * (Math.abs(lag - this.lagEma) - this.lagDev);
        this.lagEma += a * (lag - this.lagEma);
    }

    /** Average reporting interval. Coverage holes are ignored unless they persist (cadence really changed). */
    noteGap(gapS) {
        const p = this.p;
        if (this.gapEma == null) {
            this.gapEma = Math.min(gapS, MAX_GAP_SEED_S);
            return;
        }
        if (gapS > Math.max(3 * this.gapEma, p.coverageHoleS)) {
            if (++this.gapRejects >= 3) {
                this.gapEma = Math.min(gapS, MAX_GAP_SEED_S);
                this.gapRejects = 0;
            }
            return;
        }
        this.gapRejects = 0;
        this.gapEma += p.gapEmaAlpha * (gapS - this.gapEma);
    }

    /**
     * How far behind real time to draw: long enough that the next fix has normally arrived
     * before the display clock needs it (reporting interval + arrival latency + jitter).
     */
    computeDelay() {
        const p = this.p;
        const gap = this.gapEma ?? p.expectedGapS;
        const lag = this.lagEma ?? p.expectedLagS;
        return clamp(gap + lag + 2 * this.lagDev + p.delayMarginS, p.minDelayS, p.maxDelayS);
    }

    // -----------------------------------------------------------------------
    // Sampling (pure: depends only on the history and t)
    // -----------------------------------------------------------------------

    /** Position, velocity and reported attributes on the motion curve at time t (ms). */
    sample(t, out = newSample()) {
        const f = this.fixes;
        const n = f.length;
        if (!n) return null;
        if (n === 1 || t <= f[0].time) return this.extrapolate(0, t, out);
        if (t >= f[n - 1].time) return this.extrapolate(n - 1, t, out);
        let i = n - 2;
        while (i > 0 && f[i].time > t) i--;
        return this.interpolate(i, t, out);
    }

    /**
     * Velocity at fix i: the reported one when ground speed and track are known, otherwise a
     * finite difference across the neighbouring fixes (keeping the reported speed if there is one).
     */
    velocityAt(i, out) {
        const fixes = this.fixes;
        const f = fixes[i];
        if (f.groundSpeed != null && f.track != null) {
            out.x = f.groundSpeed * Math.sin(f.track * RAD);
            out.y = f.groundSpeed * Math.cos(f.track * RAD);
            out.measured = true;
            return out;
        }
        out.measured = false;
        const a = fixes[Math.max(0, i - 1)];
        const b = fixes[Math.min(fixes.length - 1, i + 1)];
        const dt = (b.time - a.time) / 1000;
        if (a === b || dt <= 0) {
            out.x = out.y = 0;
            return out;
        }
        const d = toLocal(a.lat, a.lon, b.lat, b.lon, this._d2);
        out.x = d.x / dt;
        out.y = d.y / dt;
        const speed = Math.hypot(out.x, out.y);
        if (f.groundSpeed != null && speed > 0.5) {
            out.x *= f.groundSpeed / speed;
            out.y *= f.groundSpeed / speed;
        }
        return out;
    }

    /**
     * A single velocity tangent per fix, constrained against both adjoining chords.
     * Both Hermite segments at a shared fix use the same tangent, avoiding a speed
     * or direction step caused by segment-specific limiting.
     */
    tangentAt(i, out) {
        this.velocityAt(i, out);
        const fixes = this.fixes;
        let sx = 0, sy = 0, minSpeed = Infinity;
        let valid = true;
        const speed = Math.hypot(out.x, out.y);
        for (let j = Math.max(0, i - 1); j < Math.min(fixes.length - 1, i + 1); j++) {
            const a = fixes[j], b = fixes[j + 1];
            const h = (b.time - a.time) / 1000;
            if (h <= 0 || h > this.p.hermiteMaxGapS) continue;
            const d = toLocal(a.lat, a.lon, b.lat, b.lon, this._d2);
            const cx = d.x / h, cy = d.y / h;
            const chord = Math.hypot(cx, cy);
            if (chord < this.p.minChordSpeed) continue;
            sx += cx;
            sy += cy;
            minSpeed = Math.min(minSpeed, chord);
            if (speed < 1e-6 || (out.x * cx + out.y * cy) / (speed * chord) < this.cosMaxTangentAngle) valid = false;
        }
        if (minSpeed === Infinity) return out;
        // Keep a genuinely stopped endpoint stopped; otherwise fall back to a shared chord direction.
        if (!valid && !(out.measured && speed < 1e-6)) {
            const norm = Math.hypot(sx, sy);
            out.x = norm > 1e-6 ? sx / norm * minSpeed : 0;
            out.y = norm > 1e-6 ? sy / norm * minSpeed : 0;
        }
        // Do not point backwards relative to either adjoining segment (e.g. a turnaround).
        for (let j = Math.max(0, i - 1); j < Math.min(fixes.length - 1, i + 1); j++) {
            const a = fixes[j], b = fixes[j + 1];
            const h = (b.time - a.time) / 1000;
            if (h <= 0 || h > this.p.hermiteMaxGapS) continue;
            const d = toLocal(a.lat, a.lon, b.lat, b.lon, this._d2);
            if (out.x * d.x + out.y * d.y < 0) {
                out.x = out.y = 0;
                return out;
            }
        }
        const limitedSpeed = Math.hypot(out.x, out.y);
        const cap = this.p.tangentMaxRatio * minSpeed;
        if (limitedSpeed > cap) {
            out.x *= cap / limitedSpeed;
            out.y *= cap / limitedSpeed;
        }
        return out;
    }

    /**
     * A turn-rate estimate from reported tracks over several fixes, not the
     * second derivative of a short, noisy position spline. With no reliable
     * track trend we leave the wings level rather than invent a bank.
     */
    turnRateAt(i) {
        const f = this.fixes[i];
        if (f.trackRate != null) return f.trackRate;
        let first = null, last = null, unwrapped = 0, initial = 0, previous = null;
        for (let j = Math.max(0, i - 2); j <= Math.min(this.fixes.length - 1, i + 2); j++) {
            const q = this.fixes[j];
            if (q.track == null || q.onGround || Math.abs(q.time - f.time) > this.p.bankTrendWindowS * 1000) continue;
            if (!first) {
                first = q;
                initial = unwrapped = q.track;
            } else {
                unwrapped += angleDelta(previous, q.track);
            }
            previous = q.track;
            last = q;
        }
        const span = first && last ? (last.time - first.time) / 1000 : 0;
        if (span < this.p.bankTrendMinSpanS) return 0;
        const rate = (unwrapped - initial) / span;
        return Math.abs(rate) < this.p.bankTrendDeadbandDegS ? 0 : rate;
    }

    /** Resolve each endpoint's bank before interpolating, so missing fields don't switch a whole segment's source. */
    bankAt(i, speed) {
        const f = this.fixes[i];
        if (f.onGround) return 0;
        const v = f.groundSpeed ?? speed;
        if (v <= this.p.attitudeMinSpeed) return 0;
        const bank = f.roll ?? Math.atan(v * this.turnRateAt(i) * RAD / GRAVITY) * DEG;
        return clamp(bank, -this.p.maxBankDeg, this.p.maxBankDeg);
    }

    interpolate(i, t, out) {
        const p = this.p;
        const a = this.fixes[i];
        const b = this.fixes[i + 1];
        const h = (b.time - a.time) / 1000;
        const s = (t - a.time) / 1000 / h;
        const d = toLocal(a.lat, a.lon, b.lat, b.lon, this._d);
        const cx = d.x / h;
        const cy = d.y / h;
        const chordSpeed = Math.hypot(cx, cy);

        // Tangents (m per segment). Equal to the chord, the curve is exactly linear.
        let m0x = d.x, m0y = d.y, m1x = d.x, m1y = d.y;
        const curved = h <= p.hermiteMaxGapS && chordSpeed >= p.minChordSpeed;
        if (curved) {
            const v0 = this.tangentAt(i, this._v0);
            const v1 = this.tangentAt(i + 1, this._v1);
            m0x = v0.x * h; m0y = v0.y * h;
            m1x = v1.x * h; m1y = v1.y * h;
        }

        // Cubic Hermite basis, its first and second derivatives (w.r.t. s). The start point is the origin.
        const s2 = s * s;
        const s3 = s2 * s;
        const h00 = 2 * s3 - 3 * s2 + 1, h10 = s3 - 2 * s2 + s, h01 = -2 * s3 + 3 * s2, h11 = s3 - s2;
        const d00 = 6 * s2 - 6 * s, d10 = 3 * s2 - 4 * s + 1, d01 = -6 * s2 + 6 * s, d11 = 3 * s2 - 2 * s;
        const e10 = 6 * s - 4, e01 = -12 * s + 6, e11 = 6 * s - 2;

        const px = h10 * m0x + h01 * d.x + h11 * m1x;
        const py = h10 * m0y + h01 * d.y + h11 * m1y;
        fromLocal(a.lat, a.lon, px, py, out);
        out.vx = (d10 * m0x + d01 * d.x + d11 * m1x) / h;
        out.vy = (d10 * m0y + d01 * d.y + d11 * m1y) / h;
        out.ax = (e10 * m0x + e01 * d.x + e11 * m1x) / (h * h);
        out.ay = (e10 * m0y + e01 * d.y + e11 * m1y) / (h * h);

        // Altitude: monotone Hermite, using the reported vertical rates where they agree with the climb.
        const cz = (b.alt - a.alt) / h;
        let mz0 = cz * h;
        let mz1 = cz * h;
        if (h <= p.hermiteMaxGapS) {
            mz0 = monotoneTangent(a.verticalRate, cz) * h;
            mz1 = monotoneTangent(b.verticalRate, cz) * h;
        }
        out.alt = Math.max(0, h00 * a.alt + h10 * mz0 + h01 * b.alt + h11 * mz1);
        out.vz = (d00 * a.alt + d10 * mz0 + d01 * b.alt + d11 * mz1) / h;

        out.track = lerpAngleOpt(a.track, b.track, s);
        out.nose = lerpAngleOpt(a.heading, b.heading, s);
        out.crab = lerp(this.crabOf(a), this.crabOf(b), s);
        out.roll = a.roll != null && b.roll != null ? lerp(a.roll, b.roll, s) : null;
        out.bank = lerp(this.bankAt(i, chordSpeed), this.bankAt(i + 1, chordSpeed), s);
        out.trackRate = a.trackRate != null && b.trackRate != null ? lerp(a.trackRate, b.trackRate, s) : null;
        out.verticalRate = a.verticalRate != null || b.verticalRate != null
            ? lerp(a.verticalRate ?? 0, b.verticalRate ?? 0, s)
            : null;
        out.onGround = a.onGround && b.onGround;
        out.mode = curved ? "hermite" : "linear";
        return out;
    }

    /**
     * Dead reckoning from fix i to time t (before the fix too, for an aircraft we have only just
     * seen). Bounded by `limit` seconds, after which the aircraft holds still.
     */
    extrapolate(i, t, out, limit = this.p.maxExtrapolationS) {
        const p = this.p;
        const f = this.fixes[i];
        const dt = (t - f.time) / 1000;
        const holding = Math.abs(dt) > limit;
        const tt = clamp(dt, -limit, limit);
        const v = this.velocityAt(i, this._v0);
        const speed = Math.hypot(v.x, v.y);

        let x = v.x * tt;
        let y = v.y * tt;
        let vx = v.x;
        let vy = v.y;
        let track = f.track ?? (speed > 0.5 ? normalizeHeading(Math.atan2(v.x, v.y) * DEG) : null);
        let turning = false;
        if (tt > 0 && f.trackRate != null && speed > 0.5 && !f.onGround) {
            // Constant-rate arc for a limited time, then straight on.
            const turnT = Math.min(tt, p.maxTurnExtrapolationS);
            const dir0 = Math.atan2(v.x, v.y) * DEG;
            const avg = (dir0 + (f.trackRate * turnT) / 2) * RAD;
            const dir1 = (dir0 + f.trackRate * turnT) * RAD;
            x = speed * (turnT * Math.sin(avg) + (tt - turnT) * Math.sin(dir1));
            y = speed * (turnT * Math.cos(avg) + (tt - turnT) * Math.cos(dir1));
            vx = speed * Math.sin(dir1);
            vy = speed * Math.cos(dir1);
            track = normalizeHeading(dir1 * DEG);
            turning = tt < p.maxTurnExtrapolationS;
        }
        fromLocal(f.lat, f.lon, x, y, out);

        const climbing = !holding && Math.abs(tt) < p.maxClimbExtrapolationS;
        const vr = f.verticalRate ?? 0;
        out.alt = f.onGround ? 0 : Math.max(0, f.alt + vr * clamp(tt, -p.maxClimbExtrapolationS, p.maxClimbExtrapolationS));
        out.vx = holding ? 0 : vx;
        out.vy = holding ? 0 : vy;
        out.vz = climbing ? vr : 0;
        out.ax = 0;
        out.ay = 0;
        out.track = track;
        out.nose = f.heading;
        out.crab = this.crabOf(f);
        out.roll = holding ? null : f.roll;
        out.bank = holding ? 0 : this.bankAt(i, speed);
        out.trackRate = turning ? f.trackRate : null;
        out.verticalRate = climbing ? f.verticalRate : 0;
        out.onGround = f.onGround;
        out.mode = holding ? "hold" : dt > 0 ? "extrapolate" : "backfill";
        return out;
    }

    /** Angle between nose and direction of travel (wind correction), when both are reported. */
    crabOf(f) {
        if (f.onGround || f.heading == null || f.track == null) return 0;
        const c = angleDelta(f.track, f.heading);
        return Math.abs(c) <= this.p.maxCrabDeg ? c : 0;
    }

    // -----------------------------------------------------------------------
    // Per-frame update
    // -----------------------------------------------------------------------

    /** Advances the display clock to frame time `now` (ms) and updates `state` in place. */
    update(now) {
        const p = this.p;
        const st = this.state;
        if (!this.fixes.length) return st;

        const dt = this.lastUpdate == null ? 0 : Math.max(0, (now - this.lastUpdate) / 1000);
        this.lastUpdate = now;
        const target = now - this.delayS * 1000;

        // Display clock: forward only, slewed toward the target instead of jumping to it.
        let snap = !st.initialized;
        if (snap || dt > p.idleResetS || Math.abs(target - this.displayTime) > p.clockResetS * 1000) {
            this.displayTime = target;
            snap = true;
        } else {
            // The clock advances in real time, plus a share of its error from the target (which moves
            // when the delay changes). Using the exact solution of "error decays with time constant
            // clockSlewS" means any frame rate gives the same clock; the rate is then kept within limits.
            const error = target - dt * 1000 - this.displayTime;
            const step = clamp(
                dt * 1000 + error * (1 - Math.exp(-dt / p.clockSlewS)),
                p.clockMinRate * dt * 1000,
                p.clockMaxRate * dt * 1000
            );
            this.displayTime += step;
        }

        const S = this.sample(this.displayTime, this._frame);

        // Reconciliation offset, removed by a critically damped spring (exact step: frame-rate independent).
        if (snap) {
            this.clearOffset();
        } else if (this.ox || this.oy || this.wx || this.wy) {
            const w = 1 / p.reconcileTauS;
            const e = Math.exp(-w * dt);
            const cx = this.wx + w * this.ox;
            const cy = this.wy + w * this.oy;
            this.ox = (this.ox + cx * dt) * e;
            this.oy = (this.oy + cy * dt) * e;
            this.wx = (this.wx - cx * w * dt) * e;
            this.wy = (this.wy - cy * w * dt) * e;
            if (Math.hypot(this.ox, this.oy) < 0.01 && Math.hypot(this.wx, this.wy) < 0.01) this.clearOffset();
        }
        const pos = this.ox || this.oy ? fromLocal(S.lat, S.lon, this.ox, this.oy, this._pos) : S;
        st.lat = pos.lat;
        st.lon = pos.lon;

        // The interpolated altitude is authoritative for the drawing. Do not integrate a
        // separate reported rate into it: inconsistent rates can create vertical drift/bobbing.
        const vr = S.verticalRate ?? S.vz;
        if (snap) {
            st.alt = S.alt;
        } else {
            st.alt += (S.alt - st.alt) * easeFactor(dt, p.altTauS);
            st.alt = Math.max(0, st.alt);
        }

        // Prefer reported track (plus a plausible crab angle) over the noisy spline derivative.
        // Use the derivative only when there is no reported direction of travel.
        const speed = Math.hypot(S.vx, S.vy);
        let headingTarget;
        if (speed > p.movingSpeed) {
            const track = S.track ?? normalizeHeading(Math.atan2(S.vx, S.vy) * DEG);
            headingTarget = normalizeHeading(track + S.crab);
        } else headingTarget = S.nose ?? S.track ?? st.heading;

        // Attitude: flight-path angle for pitch; reported roll, else bank for the turn rate.
        let pitchTarget = 0;
        let rollTarget = 0;
        if (!S.onGround && speed > p.attitudeMinSpeed) {
            pitchTarget = clamp(Math.atan2(vr, speed) * DEG, p.minPitchDeg, p.maxPitchDeg);
            rollTarget = S.bank;
        }

        if (snap) {
            st.heading = headingTarget;
            st.pitch = pitchTarget;
            st.roll = rollTarget;
        } else {
            st.heading = normalizeHeading(st.heading + angleDelta(st.heading, headingTarget) * easeFactor(dt, p.headingTauS));
            st.pitch += (pitchTarget - st.pitch) * easeFactor(dt, p.pitchTauS);
            st.roll += (rollTarget - st.roll) * easeFactor(dt, p.rollTauS);
        }

        st.speed = speed;
        st.verticalSpeed = vr;
        st.onGround = S.onGround;
        st.mode = S.mode;
        st.displayTime = this.displayTime;
        st.initialized = true;
        return st;
    }
}
