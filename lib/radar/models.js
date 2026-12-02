// Procedural aircraft models for deck.gl's SimpleMeshLayer, plus 2D map icons.
//
// Mesh convention (metres): nose points along +X, left wing along +Y, up is +Z.
// With deck.gl's [pitch, yaw, roll] Euler order (Rz·Ry·Rx) that gives:
//   yaw   = 90 − track   (track is clockwise from true north)
//   pitch = −climbAngle  (rotation about the wing axis)
//   roll  = bank angle, right wing down positive
//
// Every model has two meshes drawn at the same transform:
//   body   – white airframe with windows, engines and gear (tinted only when selected)
//   livery – tail, cheatline and winglets, tinted with the aircraft's altitude colour

const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const mul = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len = (a) => Math.hypot(a[0], a[1], a[2]);
const norm = (a) => {
    const l = len(a) || 1;
    return [a[0] / l, a[1] / l, a[2] / l];
};
const centroid = (pts) => mul(pts.reduce(add, [0, 0, 0]), 1 / pts.length);

// Shades (multiplied with the layer colour)
const WHITE = [1, 1, 1];
const PANEL = [0.9, 0.9, 0.91];
const BELLY = [0.8, 0.81, 0.83];
const METAL = [0.62, 0.63, 0.66];
const GLASS = [0.13, 0.15, 0.19];
const DARK = [0.2, 0.21, 0.23];

class MeshBuilder {
    constructor() {
        this.parts = { body: newBuffer(), livery: newBuffer() };
    }

    tri(target, a, b, c, na, nb, nc, color) {
        if (len(cross(sub(b, a), sub(c, a))) < 1e-9) return;
        const buf = this.parts[target];
        buf.positions.push(...a, ...b, ...c);
        buf.normals.push(...na, ...nb, ...nc);
        for (let i = 0; i < 3; i++) buf.colors.push(...color);
    }

    /**
     * Skins a series of closed rings (all with the same point count) into a surface.
     * `paint(i, k, angle)` returns [target, color] for the face between rings i/i+1 and
     * points k/k+1; `angle` is the face's position around the ring (radians).
     */
    skin(rings, { paint = () => ["body", WHITE], smooth = true, caps = [true, true], capPaint } = {}) {
        const n = rings[0].length;
        const centers = rings.map(centroid);

        // Face normals, oriented away from the local axis.
        const faceN = [];
        for (let i = 0; i < rings.length - 1; i++) {
            const row = [];
            const ref = mul(add(centers[i], centers[i + 1]), 0.5);
            for (let k = 0; k < n; k++) {
                const k1 = (k + 1) % n;
                const a = rings[i][k], b = rings[i + 1][k], c = rings[i + 1][k1], d = rings[i][k1];
                let f = norm(cross(sub(c, a), sub(b, d)));
                if (dot(f, sub(centroid([a, b, c, d]), ref)) < 0) f = mul(f, -1);
                row.push(f);
            }
            faceN.push(row);
        }

        // Vertex normals: average of the faces around each grid point.
        const vertN = rings.map((ring, i) => ring.map((_, k) => {
            let s = [0, 0, 0];
            for (const fi of [i - 1, i]) {
                if (fi < 0 || fi >= faceN.length) continue;
                s = add(s, faceN[fi][k]);
                s = add(s, faceN[fi][(k - 1 + n) % n]);
            }
            return norm(s);
        }));

        for (let i = 0; i < rings.length - 1; i++) {
            for (let k = 0; k < n; k++) {
                const k1 = (k + 1) % n;
                const [target, color] = paint(i, k, ((k + 0.5) / n) * Math.PI * 2);
                const a = rings[i][k], b = rings[i + 1][k], c = rings[i + 1][k1], d = rings[i][k1];
                const f = faceN[i][k];
                const na = smooth ? vertN[i][k] : f;
                const nb = smooth ? vertN[i + 1][k] : f;
                const nc = smooth ? vertN[i + 1][k1] : f;
                const nd = smooth ? vertN[i][k1] : f;
                this.tri(target, a, b, c, na, nb, nc, color);
                this.tri(target, a, c, d, na, nc, nd, color);
            }
        }

        // Flat end caps (skipped when the ring has collapsed to a point).
        [0, rings.length - 1].forEach((idx, j) => {
            if (!caps[j]) return;
            const ring = rings[idx];
            const c = centers[idx];
            if (ring.every((p) => len(sub(p, c)) < 1e-6)) return;
            const inward = centers[idx === 0 ? 1 : idx - 1];
            let nrm = norm(cross(sub(ring[1], ring[0]), sub(ring[2], ring[0])));
            if (dot(nrm, sub(c, inward)) < 0) nrm = mul(nrm, -1);
            const [target, color] = capPaint ? capPaint(j) : paint(Math.min(idx, rings.length - 2), 0, 0);
            for (let k = 0; k < n; k++) this.tri(target, c, ring[k], ring[(k + 1) % n], nrm, nrm, nrm, color);
        });
    }

    build() {
        const out = {};
        for (const [name, b] of Object.entries(this.parts)) {
            out[name] = {
                positions: { size: 3, value: new Float32Array(b.positions) },
                normals: { size: 3, value: new Float32Array(b.normals) },
                colors: { size: 3, value: new Float32Array(b.colors) }
            };
        }
        const p = this.parts.body.positions.concat(this.parts.livery.positions);
        let minX = Infinity, maxX = -Infinity, minZ = Infinity;
        for (let i = 0; i < p.length; i += 3) {
            minX = Math.min(minX, p[i]);
            maxX = Math.max(maxX, p[i]);
            minZ = Math.min(minZ, p[i + 2]);
        }
        return { ...out, length: maxX - minX, lift: -minZ };
    }
}

function newBuffer() {
    return { positions: [], normals: [], colors: [] };
}

// ---------------------------------------------------------------------------
// Ring generators
// ---------------------------------------------------------------------------

/** Superellipse cross-section perpendicular to X. power 2 = ellipse, higher = boxier. */
function section(x, w, h, zc, n, { yc = 0, power = 2 } = {}) {
    const e = 2 / power;
    const sp = (v) => Math.sign(v) * Math.abs(v) ** e;
    const ring = [];
    for (let k = 0; k < n; k++) {
        const a = (k / n) * Math.PI * 2;
        ring.push([x, yc + w * sp(Math.cos(a)), zc + h * sp(Math.sin(a))]);
    }
    return ring;
}

/**
 * Symmetric airfoil (NACA 00xx) cross-section.
 * span "y": chord along −X, thickness along Z (wings, stabilisers)
 * span "z": chord along −X, thickness along Y (fins, pylons)
 */
function airfoil(le, chord, thickness, span = "y", n = 9) {
    const yt = (c) => 5 * thickness * (0.2969 * Math.sqrt(c) - 0.126 * c - 0.3516 * c * c + 0.2843 * c ** 3 - 0.1036 * c ** 4);
    const stations = [];
    for (let j = 0; j <= n; j++) stations.push((1 - Math.cos((Math.PI * j) / n)) / 2);
    const pts = [];
    const at = (c, side) => {
        const off = side * yt(c) * chord;
        return span === "y" ? [le[0] - c * chord, le[1], le[2] + off] : [le[0] - c * chord, le[1] + off, le[2]];
    };
    for (let j = n; j >= 0; j--) pts.push(at(stations[j], 1));   // upper: trailing → leading edge
    for (let j = 1; j < n; j++) pts.push(at(stations[j], -1));   // lower: leading → trailing edge
    return pts;
}

/** Circular tube between two points. */
function tubeRings(p0, p1, r0, r1 = r0, n = 8) {
    const d = norm(sub(p1, p0));
    const up = Math.abs(d[2]) > 0.9 ? [1, 0, 0] : [0, 0, 1];
    const u = norm(cross(d, up));
    const v = cross(u, d);
    const ring = (p, r) => {
        const out = [];
        for (let k = 0; k < n; k++) {
            const a = (k / n) * Math.PI * 2;
            out.push(add(p, add(mul(u, r * Math.cos(a)), mul(v, r * Math.sin(a)))));
        }
        return out;
    };
    return [ring(p0, r0), ring(p1, r1)];
}

/** Flat rectangular blade between two points (props and rotors). */
function bladeRings(p0, p1, width, thick, up = [0, 0, 1]) {
    const d = norm(sub(p1, p0));
    const u = mul(norm(cross(up, d)), width / 2);
    const v = mul(norm(cross(d, u)), thick / 2);
    const rect = (p) => [add(add(p, u), v), add(sub(p, u), v), sub(sub(p, u), v), sub(add(p, u), v)];
    return [rect(p0), rect(p1)];
}

const solid = (target, color) => () => [target, color];

// ---------------------------------------------------------------------------
// Airliner (A320-family proportions, ~37.6 m long, 35.8 m span)
// ---------------------------------------------------------------------------

function airliner() {
    const m = new MeshBuilder();
    const N = 28;
    const R = 1.98;
    const NOSE = 18.8;

    // Fuselage stations: ellipsoidal nose → constant barrel → upswept tail cone.
    const st = [];
    for (const s of [0, 0.015, 0.05, 0.1, 0.17, 0.26, 0.37, 0.5, 0.64, 0.79, 0.92, 1]) {
        const f = Math.sqrt(1 - (1 - s) ** 2);
        st.push([NOSE - s * 5.4, R * f, R * f * 1.02, -0.5 * (1 - s) ** 2]);
    }
    for (const x of [11, 4, -3, -9.6]) st.push([x, R, R * 1.02, 0]);
    for (const s of [0.12, 0.26, 0.4, 0.54, 0.68, 0.8, 0.9, 1]) {
        const r = R * (1 - s * 0.86) ** 1.05;
        st.push([-9.6 - s * 9.2, r, r, R * 0.64 * s ** 1.35]);
    }
    const rings = st.map(([x, w, h, z]) => section(x, w, h, z, N));

    m.skin(rings, {
        caps: [false, true],
        capPaint: () => ["body", METAL],
        paint: (i, k, a) => {
            const x = (st[i][0] + st[i + 1][0]) / 2;
            const s = Math.sin(a);
            const c = Math.cos(a);
            if (x > NOSE - 3.1 && x < NOSE - 1.6 && s > 0.2 && s < 0.78 && Math.abs(c) > 0.08) return ["body", GLASS];   // cockpit
            if (x < 12.6 && x > -9.2 && s > 0.27 && s < 0.4) return ["body", GLASS];                                      // cabin windows
            if (x < 15.5 && x > -12 && s > 0.03 && s < 0.2) return ["livery", WHITE];                                      // cheatline
            if (s < -0.2) return ["body", BELLY];
            return ["body", WHITE];
        }
    });

    for (const side of [1, -1]) {
        const y = (v) => v * side;

        // Main wing: root → kink → tip, airfoil sections with sweep and dihedral.
        m.skin([
            airfoil([4.9, y(1.0), -1.25], 6.4, 0.15),
            airfoil([2.4, y(6.2), -0.8], 3.9, 0.13),
            airfoil([-2.9, y(16.5), 0.2], 1.5, 0.1),
            airfoil([-3.05, y(16.8), 0.24], 1.32, 0.08)
        ], { paint: solid("body", PANEL) });

        // Sharklet
        m.skin([
            airfoil([-3.0, y(16.78), 0.2], 1.36, 0.08, "z"),
            airfoil([-3.55, y(16.95), 1.2], 0.95, 0.08, "z"),
            airfoil([-4.35, y(17.1), 2.35], 0.5, 0.08, "z")
        ], { paint: solid("livery", WHITE) });

        // Engine nacelle, fan face, exhaust cone and pylon
        const ey = y(5.75), ez = -2.05;
        const nacelle = [[3.75, 0.86], [3.62, 1.0], [3.3, 1.09], [2.2, 1.1], [0.9, 1.0], [-0.4, 0.8], [-1.15, 0.6]];
        m.skin(nacelle.map(([x, r]) => section(x, r, r, ez, 24, { yc: ey })), {
            capPaint: (j) => ["body", j === 0 ? DARK : METAL],
            paint: (i) => ["body", i === 0 ? METAL : PANEL]
        });
        m.skin([[-1.1, 0.45], [-1.6, 0.32], [-2.15, 0]].map(([x, r]) => section(x, r, r, ez, 16, { yc: ey })), {
            caps: [false, false],
            paint: solid("body", METAL)
        });
        m.skin([
            airfoil([3.0, ey, -1.12], 4.2, 0.09, "z"),
            airfoil([3.2, ey, -0.82], 4.6, 0.09, "z")
        ], { paint: solid("body", PANEL) });
    }

    // Horizontal stabiliser
    for (const side of [1, -1]) {
        m.skin([
            airfoil([-13.9, side * 0.5, 0.95], 3.9, 0.11),
            airfoil([-17.4, side * 6.2, 1.35], 1.4, 0.09),
            airfoil([-17.5, side * 6.35, 1.37], 1.2, 0.07)
        ], { paint: solid("body", PANEL) });
    }

    // Vertical fin (livery)
    m.skin([
        airfoil([-11.6, 0, 1.3], 6.6, 0.11, "z"),
        airfoil([-15.0, 0, 5.0], 3.6, 0.11, "z"),
        airfoil([-17.6, 0, 8.4], 1.9, 0.1, "z"),
        airfoil([-17.75, 0, 8.55], 1.6, 0.07, "z")
    ], { paint: solid("livery", WHITE) });

    return m.build();
}

// ---------------------------------------------------------------------------
// Light single (high-wing, fixed gear, ~8.3 m long, 11 m span)
// ---------------------------------------------------------------------------

function lightAircraft() {
    const m = new MeshBuilder();
    const N = 20;
    const st = [
        [3.34, 0.34, 0.34, 0.06], [3.15, 0.5, 0.5, 0.06], [2.6, 0.56, 0.58, 0.1], [1.8, 0.58, 0.7, 0.2],
        [1.2, 0.6, 0.78, 0.3], [0.2, 0.6, 0.78, 0.3], [-0.8, 0.54, 0.7, 0.32], [-1.9, 0.36, 0.46, 0.38],
        [-3.1, 0.18, 0.26, 0.45], [-4.05, 0.08, 0.14, 0.5]
    ];
    m.skin(st.map(([x, w, h, z]) => section(x, w, h, z, N, { power: 2.6 })), {
        caps: [true, true],
        capPaint: (j) => ["body", j === 0 ? DARK : WHITE],
        paint: (i, k, a) => {
            const x = (st[i][0] + st[i + 1][0]) / 2;
            const s = Math.sin(a);
            if (x < 1.75 && x > -0.75 && s > 0.12 && s < 0.86) return ["body", GLASS];
            if (x > -3.2 && x < 2.9 && s > -0.32 && s < -0.12) return ["livery", WHITE];
            if (s < -0.35) return ["body", BELLY];
            return ["body", WHITE];
        }
    });

    // One-piece high wing with slight dihedral and tapered outer panels
    const wingSt = [[-5.55, 1.5, 1.12, 0.09], [-5.4, 1.55, 1.15, 0.12], [-2.6, 1.65, 1.5, 0.14], [0, 1.65, 1.5, 0.14],
        [2.6, 1.65, 1.5, 0.14], [5.4, 1.55, 1.15, 0.12], [5.55, 1.5, 1.12, 0.09]];
    m.skin(wingSt.map(([y, le, chord, t]) => airfoil([le, y, 1.12 + Math.abs(y) * 0.025], chord, t)), {
        paint: solid("body", PANEL)
    });

    for (const s of [1, -1]) {
        // Wing strut, main gear leg and wheel
        m.skin(tubeRings([0.85, s * 0.56, -0.2], [1.05, s * 2.7, 1.08], 0.045), { paint: solid("body", PANEL) });
        m.skin(tubeRings([0.15, s * 0.5, -0.32], [0.05, s * 1.15, -0.92], 0.04), { paint: solid("body", METAL) });
        m.skin(tubeRings([0.05, s * 1.12, -0.98], [0.05, s * 1.28, -0.98], 0.2, 0.2, 12), { paint: solid("body", DARK) });

        // Horizontal stabiliser
        m.skin([
            airfoil([-3.2, s * 0.1, 0.46], 0.9, 0.09),
            airfoil([-3.4, s * 1.7, 0.46], 0.62, 0.08),
            airfoil([-3.45, s * 1.78, 0.46], 0.52, 0.06)
        ], { paint: solid("body", PANEL) });
    }

    // Nose gear
    m.skin(tubeRings([2.75, 0, -0.3], [2.85, 0, -0.85], 0.035), { paint: solid("body", METAL) });
    m.skin(tubeRings([2.86, -0.06, -0.92], [2.86, 0.06, -0.92], 0.16, 0.16, 12), { paint: solid("body", DARK) });

    // Swept fin (livery)
    m.skin([
        airfoil([-2.6, 0, 0.48], 1.55, 0.09, "z"),
        airfoil([-3.55, 0, 1.4], 0.8, 0.09, "z"),
        airfoil([-3.8, 0, 1.78], 0.5, 0.08, "z")
    ], { paint: solid("livery", WHITE) });

    // Spinner and two-blade propeller
    m.skin([[3.34, 0.2], [3.52, 0.17], [3.66, 0.1], [3.74, 0]].map(([x, r]) => section(x, r, r, 0.06, 14)), {
        caps: [false, false],
        paint: solid("body", METAL)
    });
    m.skin(bladeRings([3.5, 0, 0.06], [3.5, 0, 0.98], 0.11, 0.025, [1, 0, 0]), { smooth: false, paint: solid("body", DARK) });
    m.skin(bladeRings([3.5, 0, 0.06], [3.5, 0, -0.86], 0.11, 0.025, [1, 0, 0]), { smooth: false, paint: solid("body", DARK) });

    return m.build();
}

// ---------------------------------------------------------------------------
// Light twin helicopter (~11.4 m long, 11 m rotor)
// ---------------------------------------------------------------------------

function helicopter() {
    const m = new MeshBuilder();
    const N = 22;
    const st = [
        [2.95, 0, 0, 0.95], [2.85, 0.26, 0.3, 0.95], [2.55, 0.55, 0.6, 1.0], [2.0, 0.72, 0.8, 1.08],
        [1.2, 0.8, 0.92, 1.14], [0, 0.82, 0.95, 1.2], [-1.0, 0.75, 0.88, 1.25], [-1.9, 0.44, 0.55, 1.45],
        [-2.6, 0.25, 0.3, 1.6], [-5.5, 0.15, 0.17, 1.75], [-7.3, 0.1, 0.12, 1.8], [-7.45, 0, 0, 1.8]
    ];
    m.skin(st.map(([x, w, h, z]) => section(x, w, h, z, N, { power: 2.2 })), {
        paint: (i, k, a) => {
            const x = (st[i][0] + st[i + 1][0]) / 2;
            const s = Math.sin(a);
            if (x > 1.2 && s > -0.15) return ["body", GLASS];
            if (x > -0.7 && x <= 1.2 && s > 0.1 && s < 0.62) return ["body", GLASS];
            if (x > -2.2 && x < 2.6 && s > -0.42 && s < -0.2) return ["livery", WHITE];
            if (s < -0.45) return ["body", BELLY];
            return ["body", WHITE];
        }
    });

    // Engine cowling
    m.skin([[1.0, 0, 0], [0.7, 0.38, 0.26], [-1.2, 0.42, 0.3], [-1.8, 0.26, 0.18], [-2.05, 0, 0]]
        .map(([x, w, h]) => section(x, w, h, 2.0, 16, { power: 2.4 })), { paint: solid("body", PANEL) });

    // Mast, hub and four-blade main rotor
    m.skin(tubeRings([0.2, 0, 2.2], [0.2, 0, 2.58], 0.1), { paint: solid("body", METAL) });
    m.skin([[2.5, 0.0], [2.52, 0.28], [2.66, 0.28], [2.7, 0.0]].map(([z, r]) => [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]
        .map((k) => [0.2 + r * Math.cos((k / 10) * Math.PI * 2), r * Math.sin((k / 10) * Math.PI * 2), z])), { paint: solid("body", METAL) });
    for (let b = 0; b < 4; b++) {
        const a = Math.PI / 4 + (b * Math.PI) / 2;
        const dir = [Math.cos(a), Math.sin(a), 0];
        const from = add([0.2, 0, 2.6], mul(dir, 0.25));
        const to = add([0.2, 0, 2.6], mul(dir, 5.5));
        m.skin(bladeRings(from, to, 0.34, 0.05), { smooth: false, paint: solid("body", DARK) });
    }

    // Tail surfaces (livery) and tail rotor
    m.skin([
        airfoil([-6.75, 0, 1.65], 0.95, 0.12, "z"),
        airfoil([-7.3, 0, 2.75], 0.55, 0.1, "z")
    ], { paint: solid("livery", WHITE) });
    m.skin([
        airfoil([-6.85, 0, 1.2], 0.6, 0.12, "z"),
        airfoil([-6.75, 0, 1.68], 0.9, 0.12, "z")
    ], { paint: solid("livery", WHITE) });
    m.skin([
        airfoil([-5.55, -0.95, 1.74], 0.55, 0.1),
        airfoil([-5.55, 0.95, 1.74], 0.55, 0.1)
    ], { paint: solid("body", PANEL) });
    for (const a of [Math.PI / 6, Math.PI / 6 + Math.PI]) {
        const c = [-7.2, 0.24, 2.1];
        m.skin(bladeRings(c, add(c, [Math.cos(a) * 0.95, 0, Math.sin(a) * 0.95]), 0.13, 0.03, [0, 1, 0]), {
            smooth: false,
            paint: solid("body", DARK)
        });
    }

    // Skids
    for (const s of [1, -1]) {
        m.skin(tubeRings([1.9, s * 0.95, 0.05], [-1.7, s * 0.95, 0.05], 0.05), { paint: solid("body", METAL) });
        m.skin(tubeRings([1.9, s * 0.95, 0.05], [2.25, s * 0.95, 0.28], 0.05), { paint: solid("body", METAL) });
        for (const x of [0.95, -0.85]) {
            m.skin(tubeRings([x, s * 0.95, 0.05], [x, s * 0.55, 0.55], 0.04), { paint: solid("body", METAL) });
        }
    }

    return m.build();
}

export const MODELS = {
    jet: { ...airliner(), pixels: 46 },
    light: { ...lightAircraft(), pixels: 32 },
    heli: { ...helicopter(), pixels: 34 }
};

// ---------------------------------------------------------------------------
// 2D icons (64×64, nose up). Rendered as masks so deck.gl can tint them.
// ---------------------------------------------------------------------------

const ICON_PATHS = {
    jet: "M32 3c-1.8 0-2.8 2-2.8 5v15L4 37v4.5l25.2-7 .4 14.5-7.6 5.5V58l10-2.5L42 58v-3.5L34.4 49l.4-14.5 25.2 7V37L34.8 23V8c0-3-1-5-2.8-5z M15.5 30.5h4.2v7h-4.2z M44.3 30.5h4.2v7h-4.2z",
    light: "M32 7c-1.5 0-2.2 1.8-2.2 3.6V20H6v6h23.8l.8 20-8.6 1.2V52l10-1 10 1v-4.8L33.4 46l.8-20H58v-6H34.2v-9.4C34.2 8.8 33.5 7 32 7z M24 5h16v2.2H24z",
    heli: "M32 13c5 0 8 5 8 12s-3 11-8 11-8-4-8-11 3-12 8-12z M30.8 34h2.4v22h-2.4z M26 54h12v3H26z M9.5 11.6l2.1-2.1 42.9 42.9-2.1 2.1z M52.4 9.5l2.1 2.1-42.9 42.9-2.1-2.1z",
    ground: "M22 22h20v20H22z"
};

export const ICONS = Object.fromEntries(
    Object.entries(ICON_PATHS).map(([kind, d]) => [kind, {
        id: kind,
        url: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(
            `<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128" viewBox="0 0 64 64"><path fill="#fff" d="${d}"/></svg>`
        )}`,
        width: 128,
        height: 128,
        anchorX: 64,
        anchorY: 64,
        mask: true
    }])
);

export const ICON_PIXELS = { jet: 30, light: 22, heli: 24, ground: 9 };
