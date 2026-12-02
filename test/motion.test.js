// Deterministic tests for the aircraft motion system (node --test).
//
// Each scenario generates "true" flight paths, turns them into reports with realistic timing
// (measured at one time, arriving later), feeds them to MotionTrack as a renderer would, and
// checks the drawn result frame by frame.

import { test } from "node:test";
import assert from "node:assert/strict";
import { MotionTrack, lerpAngle, toLocal } from "../lib/radar/motion.js";
import { destination, distance, angleDelta, normalizeHeading } from "../lib/radar/geo.js";
import { MOTION } from "../lib/radar/config.js";
import { AircraftStore } from "../lib/radar/store.js";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Small seeded PRNG so "random" scenarios are repeatable. */
function rng(seed) {
    let s = seed >>> 0;
    return () => {
        s = (s * 1664525 + 1013904223) >>> 0;
        return s / 2 ** 32;
    };
}

/**
 * Integrates a flight: `control(t)` returns { gs, trackRate, vr, onGround } (m/s, deg/s, m/s).
 * Returns truth(tMs) giving { lat, lon, alt, track, gs, trackRate, vr, onGround }.
 */
function simulate({ lat, lon, alt = 3000, track = 90, durationS = 120, control }) {
    const stepS = 0.05;
    const states = [];
    let st = { lat, lon, alt, track };
    for (let i = 0; i <= durationS / stepS; i++) {
        const t = i * stepS;
        const c = control(t);
        states.push({ ...st, gs: c.gs, trackRate: c.trackRate ?? 0, vr: c.vr ?? 0, onGround: Boolean(c.onGround) });
        const mid = st.track + ((c.trackRate ?? 0) * stepS) / 2;
        const [la, lo] = destination(st.lat, st.lon, mid, c.gs * stepS);
        st = {
            lat: la, lon: lo,
            alt: c.onGround ? 0 : Math.max(0, st.alt + (c.vr ?? 0) * stepS),
            track: normalizeHeading(st.track + (c.trackRate ?? 0) * stepS)
        };
    }
    // Linear between integration steps (exact enough at 50 ms), so truth has no step error.
    return (tMs) => {
        const x = Math.max(0, Math.min(states.length - 1.000001, tMs / 1000 / stepS));
        const i = Math.floor(x);
        const a = states[i];
        const b = states[i + 1];
        const k = x - i;
        let dLon = b.lon - a.lon;
        if (dLon > 180) dLon -= 360;
        else if (dLon < -180) dLon += 360;
        let lon = a.lon + dLon * k;
        if (lon > 180) lon -= 360;
        else if (lon < -180) lon += 360;
        return {
            ...a,
            lat: a.lat + (b.lat - a.lat) * k,
            lon,
            alt: a.alt + (b.alt - a.alt) * k,
            track: normalizeHeading(a.track + angleDelta(a.track, b.track) * k)
        };
    };
}

/** Reports measured every `interval()` seconds, arriving `lag()` seconds later. */
function reports(truth, { durationS, interval = () => 2, lag = () => 1.5, map = (r) => r, startS = 0 }) {
    const out = [];
    for (let t = startS; t <= durationS; t += interval()) {
        const s = truth(t * 1000);
        out.push({
            arrival: (t + lag()) * 1000,
            fix: map({
                time: t * 1000, lat: s.lat, lon: s.lon, alt: s.alt,
                groundSpeed: s.gs, track: s.track, trackRate: s.trackRate, verticalRate: s.vr,
                roll: null, onGround: s.onGround
            }, t)
        });
    }
    return out.sort((a, b) => a.arrival - b.arrival);
}

/** Runs the renderer at `fps`, delivering reports when they arrive. Returns one record per frame. */
function run(track, list, { fps = 60, untilS, fromS = 0 }) {
    const frames = [];
    const results = [];
    let next = 0;
    const n = Math.round((untilS - fromS) * fps);
    for (let i = 0; i <= n; i++) {
        const now = fromS * 1000 + (i * 1000) / fps;
        while (next < list.length && list[next].arrival <= now) {
            results.push(track.addFix(list[next].fix, list[next].arrival));
            next++;
        }
        const s = track.update(now);
        if (!s.initialized) continue; // nothing to draw before the first report
        frames.push({ now, lat: s.lat, lon: s.lon, alt: s.alt, heading: s.heading, pitch: s.pitch, roll: s.roll, mode: s.mode, displayTime: s.displayTime });
    }
    return { frames, results };
}

const metres = (a, b) => distance(a.lat, a.lon, b.lat, b.lon);

/** Per-frame ground speed of the drawn aircraft, m/s. */
function speeds(frames) {
    const out = [];
    for (let i = 1; i < frames.length; i++) {
        out.push(metres(frames[i - 1], frames[i]) / ((frames[i].now - frames[i - 1].now) / 1000));
    }
    return out;
}

const steady = (frames, fromS) => frames.filter((f) => f.now >= fromS * 1000);
const max = (xs) => xs.reduce((m, x) => Math.max(m, x), -Infinity);
const min = (xs) => xs.reduce((m, x) => Math.min(m, x), Infinity);

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

test("lerpAngle takes the shortest way across north", () => {
    assert.ok(Math.abs(lerpAngle(359, 1, 0.5) - 0) < 1e-9 || Math.abs(lerpAngle(359, 1, 0.5) - 360) < 1e-9);
    assert.equal(lerpAngle(350, 10, 0.25), 355);
    assert.equal(lerpAngle(10, 350, 0.25), 5);
    assert.equal(lerpAngle(90, 270, 0), 90);
});

test("constant-speed straight flight: accurate, constant speed, never backwards", () => {
    const gs = 230;
    const truth = simulate({ lat: 53.3, lon: -113.6, track: 70, control: () => ({ gs }) });
    const track = new MotionTrack();
    const { frames } = run(track, reports(truth, { durationS: 60 }), { untilS: 50 });
    const s = steady(frames, 10);

    for (const f of s) assert.ok(metres(f, truth(f.displayTime)) < 5, "drawn position matches the truth at display time");
    const v = speeds(s);
    assert.ok(min(v) > gs * 0.98 && max(v) < gs * 1.02, `speed stays constant (${min(v).toFixed(1)}–${max(v).toFixed(1)})`);
    for (let i = 1; i < s.length; i++) assert.ok(s[i].displayTime > s[i - 1].displayTime, "display clock runs forward");
    for (const f of s) assert.ok(Math.abs(angleDelta(f.heading, 70)) < 0.5);
    assert.ok(s.every((f) => f.mode === "hermite"), "always between two known fixes in steady state");
});

test("turning: follows the arc, heading tracks the path, banks into the turn", () => {
    const gs = 120;
    const rate = 3; // standard-rate turn
    const truth = simulate({ lat: 40, lon: -100, track: 0, control: () => ({ gs, trackRate: rate }) });
    const track = new MotionTrack();
    const { frames } = run(track, reports(truth, { durationS: 90 }), { untilS: 80 });
    const s = steady(frames, 10);
    for (const f of s) {
        const t = truth(f.displayTime);
        assert.ok(metres(f, t) < 10, `on the arc (${metres(f, t).toFixed(1)} m)`);
        assert.ok(Math.abs(angleDelta(f.heading, t.track)) < 3, "heading follows the turn");
    }
    const expectedBank = (Math.atan((gs * rate * Math.PI) / 180 / 9.81) * 180) / Math.PI;
    assert.ok(Math.abs(s.at(-1).roll - expectedBank) < 3, `bank ≈ ${expectedBank.toFixed(1)}°`);
    const v = speeds(s);
    assert.ok(min(v) > gs * 0.97 && max(v) < gs * 1.03, "no surging in the turn");
});

test("turning without reported turn rate or ground speed still follows the arc", () => {
    const truth = simulate({ lat: 40, lon: -100, track: 0, control: () => ({ gs: 120, trackRate: -3 }) });
    const track = new MotionTrack();
    const list = reports(truth, { durationS: 90, map: (r) => ({ ...r, trackRate: null, groundSpeed: null }) });
    const { frames } = run(track, list, { untilS: 80 });
    const s = steady(frames, 12);
    for (const f of s) assert.ok(metres(f, truth(f.displayTime)) < 25, "near the arc from position data alone");
    const v = speeds(s);
    assert.ok(min(v) > 110 && max(v) < 130, "speed stays steady");
    assert.ok(s.at(-1).roll < -10, "banks left in a left turn (from reported track trend)");
});

test("climbing and descending: altitude follows smoothly, pitch matches", () => {
    const truth = simulate({
        lat: 51, lon: 0, alt: 1000, track: 180,
        control: (t) => ({ gs: 150, vr: t < 60 ? 10 : -8 })
    });
    const track = new MotionTrack();
    const { frames } = run(track, reports(truth, { durationS: 120 }), { untilS: 110 });
    const climb = frames.filter((f) => f.now > 15000 && f.displayTime < 58000);
    const descent = frames.filter((f) => f.displayTime > 75000);
    for (const f of [...climb, ...descent]) assert.ok(Math.abs(f.alt - truth(f.displayTime).alt) < 20, "altitude close to truth");
    for (let i = 1; i < climb.length; i++) assert.ok(climb[i].alt >= climb[i - 1].alt - 1e-6, "climb never dips");
    for (let i = 1; i < descent.length; i++) assert.ok(descent[i].alt <= descent[i - 1].alt + 1e-6, "descent never bumps up");
    assert.ok(climb.at(-1).pitch > 2 && climb.at(-1).pitch < 6, "nose up in the climb");
    assert.ok(descent.at(-1).pitch < -1.5, "nose down in the descent");
});

test("irregular report intervals and latency: smooth, forward, accurate", () => {
    const gs = 200;
    const r = rng(42);
    const truth = simulate({ lat: 35, lon: 139, track: 225, durationS: 200, control: (t) => ({ gs, trackRate: t > 80 && t < 110 ? 2 : 0 }) });
    const track = new MotionTrack();
    const list = reports(truth, { durationS: 190, interval: () => 0.5 + r() * 5, lag: () => 0.3 + r() * 3 });
    const { frames } = run(track, list, { untilS: 180 });
    const s = steady(frames, 20);
    const v = speeds(s);
    assert.ok(min(v) > gs * 0.88 && max(v) < gs * 1.12, `speed within ±12% (${min(v).toFixed(0)}–${max(v).toFixed(0)})`);
    for (const f of s) assert.ok(metres(f, truth(f.displayTime)) < 120, "stays near the true path");
    for (let i = 1; i < s.length; i++) assert.ok(s[i].displayTime > s[i - 1].displayTime);
    // Adaptive delay grew to cover the slower, jittery cadence.
    assert.ok(track.delayS > 4 && track.delayS <= MOTION.maxDelayS);
});

test("duplicate reports are ignored", () => {
    const truth = simulate({ lat: 10, lon: 10, track: 0, control: () => ({ gs: 200 }) });
    const track = new MotionTrack();
    const first = reports(truth, { durationS: 2 })[0].fix;
    assert.equal(track.addFix(first, 1000), "added");
    // Same measurement served again (cached response), with a slightly shifted timestamp.
    assert.equal(track.addFix({ ...first }, 3000), "duplicate");
    assert.equal(track.addFix({ ...first, time: first.time + 300 }, 3000), "duplicate");
    // An old position served with a much later time: a moving aircraft can't be in the same spot.
    assert.equal(track.addFix({ ...first, time: first.time + 4000 }, 5000), "duplicate");
    assert.equal(track.fixes.length, 1);
});

test("a repeated API response through the store does not disturb motion", () => {
    const store = new AircraftStore();
    const raw = { hex: "abc123", lat: 50, lon: 8, alt_baro: 30000, gs: 450, track: 90, seen_pos: 0.5 };
    store.ingest([raw], 1000, 1000);
    const a = store.get("abc123");
    a.update(5000, 0);
    const before = [...a.position];
    // Next poll returns the same cached snapshot: identical data time, later arrival.
    store.ingest([{ ...raw }], 3000, 1000);
    assert.equal(a.motion.fixes.length, 1);
    assert.equal(a.trail.length, 1);
    a.update(5000, 0);
    assert.deepEqual(a.position, before);
});

test("out-of-order reports are inserted if still ahead of the display, dropped if not", () => {
    const truth = simulate({ lat: 0, lon: 0, track: 90, control: () => ({ gs: 100 }) });
    const r = (t) => reports(truth, { durationS: t, startS: t })[0].fix;
    const track = new MotionTrack();
    track.addFix(r(0), 500);
    track.addFix(r(4), 4500);
    track.update(5000); // display ≈ 5000 − 4250 = 750 ms
    assert.equal(track.addFix(r(2), 5000), "inserted");
    assert.deepEqual(track.fixes.map((f) => f.time), [0, 2000, 4000]);
    track.addFix(r(6), 6500);
    for (let now = 5016; now <= 12000; now += 16) track.update(now);
    assert.ok(track.displayTime > 3000, "the display has passed 3 s");
    assert.equal(track.addFix(r(3), 12000), "late");
    assert.deepEqual(track.fixes.map((f) => f.time), [0, 2000, 4000, 6000]);
});

test("noisy, quantised altitude does not bounce, and a single glitch is rejected", () => {
    const r = rng(7);
    const truth = simulate({ lat: 45, lon: 7, alt: 10668, track: 300, control: () => ({ gs: 240 }) });
    const list = reports(truth, {
        durationS: 80,
        map: (rep, t) => ({
            ...rep,
            alt: t === 40 ? rep.alt + 1500 : Math.round((rep.alt + (r() - 0.5) * 15) / 7.62) * 7.62, // 25 ft steps + a glitch
            verticalRate: (r() - 0.5) * 1.5
        })
    });
    const track = new MotionTrack();
    const { frames } = run(track, list, { untilS: 75 });
    const alts = steady(frames, 10).map((f) => f.alt);
    assert.ok(max(alts) - min(alts) < 12, `level flight stays level (${(max(alts) - min(alts)).toFixed(1)} m band)`);
});

test("heading interpolation across 360°", () => {
    const truth = simulate({ lat: 60, lon: 20, track: 350, control: () => ({ gs: 150, trackRate: 1 }) });
    const track = new MotionTrack();
    const { frames } = run(track, reports(truth, { durationS: 40 }), { untilS: 35 });
    const s = steady(frames, 8);
    for (let i = 1; i < s.length; i++) {
        assert.ok(Math.abs(angleDelta(s[i - 1].heading, s[i].heading)) < 0.5, "no swing at north");
    }
    assert.ok(s.some((f) => f.heading > 355) && s.some((f) => f.heading < 5), "crossed north");
});

test("crossing the International Date Line", () => {
    const gs = 250;
    const truth = simulate({ lat: 52, lon: 179.85, track: 90, control: () => ({ gs }) });
    const track = new MotionTrack();
    const { frames } = run(track, reports(truth, { durationS: 60 }), { untilS: 55 });
    const s = steady(frames, 8);
    const v = speeds(s);
    assert.ok(max(v) < gs * 1.02 && min(v) > gs * 0.98, "continuous across the antimeridian");
    assert.ok(s.some((f) => f.lon > 179.9) && s.some((f) => f.lon < -179.9), "actually crossed");
    for (const f of s) assert.ok(f.lon >= -180 && f.lon <= 180);
    for (const f of s) assert.ok(metres(f, truth(f.displayTime)) < 5);
});

test("stationary aircraft stays put with a steady heading", () => {
    const track = new MotionTrack();
    const list = [];
    for (let t = 0; t <= 60; t += 2) {
        list.push({ arrival: t * 1000 + 1500, fix: { time: t * 1000, lat: 53.31, lon: -113.58, alt: 0, groundSpeed: 0, track: null, heading: 123, onGround: true } });
    }
    const { frames, results } = run(track, list, { untilS: 60 });
    assert.ok(results.every((r) => r === "added"), "new reports of a parked aircraft are accepted");
    for (const f of frames) {
        assert.ok(metres(f, { lat: 53.31, lon: -113.58 }) < 0.01);
        assert.equal(f.alt, 0);
        assert.ok(Math.abs(angleDelta(f.heading, 123)) < 1e-6);
    }
});

test("taxiing: smooth on the ground, turning onto the runway", () => {
    const truth = simulate({
        lat: 53.3, lon: -113.58, alt: 0, track: 0, durationS: 80,
        control: (t) => ({ gs: 8, trackRate: t > 20 && t < 35 ? 6 : 0, onGround: true })
    });
    const track = new MotionTrack();
    const list = reports(truth, { durationS: 75, map: (r) => ({ ...r, trackRate: null }) });
    const { frames } = run(track, list, { untilS: 70 });
    const s = steady(frames, 8);
    for (const f of s) {
        assert.equal(f.alt, 0);
        assert.equal(f.pitch, 0);
        assert.equal(f.roll, 0);
        assert.ok(metres(f, truth(f.displayTime)) < 3, "on the taxi path");
    }
    const v = speeds(s);
    assert.ok(min(v) > 7.2 && max(v) < 8.8, "steady taxi speed");
});

test("take-off and landing: continuous altitude and attitude", () => {
    // Taxi, take-off roll, climb out, then descend and land (field elevation 0).
    const truth = simulate({
        lat: 47, lon: 8, alt: 0, track: 140, durationS: 260,
        control: (t) => {
            if (t < 20) return { gs: 10, onGround: true };
            if (t < 45) return { gs: 10 + (t - 20) * 3.4, onGround: true };
            if (t < 120) return { gs: 95, vr: 8 };
            if (t < 200) return { gs: 80, vr: -6.5 };
            if (t < 210) return { gs: 75, vr: -8 };
            return { gs: Math.max(10, 75 - (t - 210) * 3), onGround: true };
        }
    });
    const track = new MotionTrack();
    const { frames } = run(track, reports(truth, { durationS: 255 }), { untilS: 250 });
    const s = steady(frames, 5);
    for (let i = 1; i < s.length; i++) {
        const dt = (s[i].now - s[i - 1].now) / 1000;
        assert.ok(s[i].alt >= 0 && Number.isFinite(s[i].alt));
        assert.ok(Math.abs(s[i].alt - s[i - 1].alt) / dt < 15, "no vertical jumps");
        assert.ok(Math.abs(s[i].pitch - s[i - 1].pitch) / dt < 10, "pitch changes gradually");
        assert.ok(metres(s[i], s[i - 1]) / dt < 110, "no position jumps");
    }
    assert.ok(max(s.filter((f) => f.displayTime > 60000 && f.displayTime < 110000).map((f) => f.pitch)) > 3, "pitched up after take-off");
    assert.ok(s.filter((f) => f.displayTime > 240000).every((f) => f.alt < 1 && Math.abs(f.pitch) < 1), "settled on the runway");
});

test("coverage loss: brief dead reckoning, then hold", () => {
    const gs = 200;
    const truth = simulate({ lat: 30, lon: 30, track: 45, control: () => ({ gs }) });
    const track = new MotionTrack();
    const list = reports(truth, { durationS: 20 });
    const { frames } = run(track, list, { untilS: 60 });
    const last = list.at(-1).fix;
    const held = frames.filter((f) => f.displayTime > last.time + MOTION.maxExtrapolationS * 1000 + 100);
    assert.ok(held.length > 0 && held.every((f) => f.mode === "hold"));
    for (const f of held) assert.ok(metres(f, held[0]) < 1e-6, "holds still");
    const travelled = metres(held[0], last);
    assert.ok(Math.abs(travelled - gs * MOTION.maxExtrapolationS) < 5, "extrapolated a bounded distance");
});

test("recovery after missing reports: glides back without jumping", () => {
    const gs = 150;
    const truth = simulate({ lat: 30, lon: 30, track: 45, control: () => ({ gs }) });
    const track = new MotionTrack();
    // Reports stop between 20 s and 32 s.
    const list = reports(truth, { durationS: 80 }).filter((r) => r.fix.time <= 20000 || r.fix.time >= 32000);
    const { frames } = run(track, list, { untilS: 75 });
    const s = steady(frames, 5);
    for (let i = 1; i < s.length; i++) {
        const dt = (s[i].now - s[i - 1].now) / 1000;
        assert.ok(metres(s[i], s[i - 1]) / dt < gs * 2.5, "no teleport while reconciling");
    }
    for (const f of steady(frames, 45)) assert.ok(metres(f, truth(f.displayTime)) < 5, "back on track");
});

test("long coverage gap or a confirmed jump restarts the history", () => {
    const truth = simulate({ lat: 30, lon: 30, track: 45, durationS: 200, control: () => ({ gs: 150 }) });
    const at = (t) => reports(truth, { durationS: t, startS: t })[0].fix;
    const track = new MotionTrack();
    track.addFix(at(0), 1000);
    track.addFix(at(2), 3000);
    assert.equal(track.addFix(at(60), 61000), "reset");
    assert.equal(track.fixes.length, 1);

    // A single wild position is held back; a second agreeing report confirms it.
    const t2 = new MotionTrack();
    t2.addFix(at(0), 1000);
    t2.addFix(at(2), 3000);
    const far = (t) => ({ ...at(t), lat: at(t).lat + 0.5 });
    assert.equal(t2.addFix(far(4), 5000), "held");
    assert.equal(t2.addFix(at(6), 7000), "added", "outlier discarded when the next report is normal");
    assert.equal(t2.addFix(far(8), 9000), "held");
    assert.equal(t2.addFix(far(10), 11000), "reset", "two agreeing reports are believed");
});

test("aircraft missing from one response are retained, then expire", () => {
    const store = new AircraftStore();
    const raw = (lon) => ({ hex: "a1", lat: 50, lon, alt_baro: 20000, gs: 300, track: 90, seen_pos: 0 });
    store.ingest([raw(8)], 0, 0);
    let removed = store.ingest([], 2000, 2000);
    assert.equal(removed.size, 0);
    assert.ok(store.get("a1"));
    store.ingest([raw(8.01)], 4000, 4000);
    removed = store.ingest([], 4000 + 21000, 4000 + 21000);
    assert.ok(removed.has("a1"));
    assert.equal(store.get("a1"), undefined);
});

test("same animation at 30, 60 and 144 fps", () => {
    const r = rng(3);
    const truth = simulate({ lat: 48, lon: 2, track: 10, durationS: 100, control: (t) => ({ gs: 180, trackRate: t > 30 && t < 50 ? 2.5 : 0, vr: 5 }) });
    const list = reports(truth, { durationS: 95, interval: () => 1 + r() * 3, lag: () => 0.5 + r() * 2 });
    const at = (fps) => {
        const { frames } = run(new MotionTrack(), list, { fps, untilS: 90 });
        return frames.filter((f) => Math.abs(f.now / 1000 - Math.round(f.now / 1000)) < 1e-6 && f.now >= 10000);
    };
    const f30 = at(30);
    const f60 = at(60);
    const f144 = at(144);
    const byTime = (fs) => new Map(fs.map((f) => [Math.round(f.now), f]));
    const m60 = byTime(f60);
    const m144 = byTime(f144);
    let compared = 0;
    for (const a of f30) {
        for (const b of [m60.get(Math.round(a.now)), m144.get(Math.round(a.now))]) {
            if (!b) continue;
            compared++;
            assert.ok(metres(a, b) < 3, `position agrees (${metres(a, b).toFixed(2)} m at ${a.now} ms)`);
            assert.ok(Math.abs(a.alt - b.alt) < 1);
            assert.ok(Math.abs(angleDelta(a.heading, b.heading)) < 1);
            assert.ok(Math.abs(a.roll - b.roll) < 1);
        }
    }
    assert.ok(compared > 100);
});

test("toLocal is continuous across the antimeridian", () => {
    const d = toLocal(10, 179.999, 10, -179.999);
    assert.ok(d.x > 0 && d.x < 300);
});

test("noisy straight flight without roll or turn rate stays wings-level", () => {
    const truth = simulate({ lat: 53.3, lon: -113.6, track: 90, control: () => ({ gs: 230 }) });
    const list = reports(truth, { durationS: 80, map: (r, t) => ({
        ...r, lat: r.lat + (t % 4 === 0 ? 5 : -5) / 111195,
        trackRate: null, roll: null
    }) });
    const { frames } = run(new MotionTrack(), list, { untilS: 75 });
    const s = steady(frames, 15);
    assert.ok(s.every((f) => Math.abs(f.roll) < 1), "lateral position noise must not become bank");
    assert.ok(s.every((f) => Math.abs(angleDelta(f.heading, 90)) < 0.5), "stable reported track must stay steady");
});

test("missing roll fields blend endpoint banks without curvature spikes", () => {
    const truth = simulate({ lat: 40, lon: -100, track: 0, control: () => ({ gs: 120, trackRate: 3 }) });
    const bank = Math.atan(120 * 3 * Math.PI / 180 / 9.81) * 180 / Math.PI;
    const list = reports(truth, { durationS: 80, map: (r, t) => ({
        ...r, roll: t % 4 === 0 ? bank : null, trackRate: null
    }) });
    const { frames } = run(new MotionTrack(), list, { untilS: 75 });
    assert.ok(steady(frames, 20).every((f) => Math.abs(f.roll - bank) < 2), "steady turn keeps a steady bank");
});

test("adjacent Hermite segments share endpoint velocity despite unequal chord speeds", () => {
    const track = new MotionTrack();
    for (const [t, x] of [[0, 0], [2, 200], [4, 600]]) {
        const [lat, lon] = destination(0, 0, 90, x);
        track.addFix({ time: t * 1000, lat, lon, alt: 3000, track: 90, groundSpeed: 220 }, t * 1000);
    }
    const a = track.sample(1999.999), b = track.sample(2000.001);
    assert.ok(Math.hypot(a.vx - b.vx, a.vy - b.vy) < 0.01, "shared tangent keeps velocity continuous");
});

test("conflicting equal-time position reports cannot create zero-length segments", () => {
    const track = new MotionTrack();
    const f = { time: 1000, lat: 45, lon: 0, alt: 3000, groundSpeed: 100, track: 90 };
    assert.equal(track.addFix(f, 1500), "added");
    assert.equal(track.addFix({ ...f, lon: 0.01 }, 1600), "late");
    assert.equal(track.fixes.length, 1);
});

test("inconsistent reported vertical rate does not cause drift off level altitude", () => {
    const truth = simulate({ lat: 45, lon: 7, alt: 3000, track: 90, control: () => ({ gs: 200 }) });
    const list = reports(truth, { durationS: 80, map: (r) => ({ ...r, verticalRate: 5 }) });
    const { frames } = run(new MotionTrack(), list, { untilS: 75 });
    assert.ok(steady(frames, 15).every((f) => Math.abs(f.alt - 3000) < 0.5), "position curve controls altitude");
});
