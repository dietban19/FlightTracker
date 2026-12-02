// Procedural aircraft models for deck.gl's SimpleMeshLayer, plus 2D map icons.
//
// Mesh convention (metres): nose points along +X, left wing along +Y, up is +Z.
// With deck.gl's [pitch, yaw, roll] Euler order (Rz·Ry·Rx) that gives:
//   yaw   = 90 − track   (track is clockwise from true north)
//   pitch = −climbAngle  (rotation about the wing axis)
//   roll  = bank angle, right wing down positive
//
// Every model has two meshes drawn at the same transform:
//   body   – white airframe with glazing, engines and other details (tinted when selected)
//   livery – tail, cheatline and winglets, tinted with the aircraft's altitude colour

const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const mul = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
const mix = (a, b, t) => add(a, mul(sub(b, a), t));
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
const PANEL = [0.88, 0.9, 0.92];
const CONTROL = [0.78, 0.81, 0.84];
const BELLY = [0.81, 0.84, 0.88];
const METAL = [0.58, 0.63, 0.68];
const GLASS = [0.12, 0.18, 0.24];
const GLASS_HIGHLIGHT = [0.27, 0.37, 0.47];
const SEAL = [0.32, 0.37, 0.43];
const DARK = [0.13, 0.14, 0.16];

class MeshBuilder {
    constructor() {
        this.parts = { body: newBuffer(), livery: newBuffer() };
    }

    tri(target, a, b, c, na, nb, nc, color, cb = color, cc = color) {
        const face = cross(sub(b, a), sub(c, a));
        if (len(face) < 1e-9) return;
        const buf = this.parts[target];
        if (dot(face, add(add(na, nb), nc)) < 0) {
            [b, c] = [c, b];
            [nb, nc] = [nc, nb];
            [cb, cc] = [cc, cb];
        }
        buf.indices.push(buf.vertex(a, na, color), buf.vertex(b, nb, cb), buf.vertex(c, nc, cc));
    }

    /**
     * Skins a series of closed rings (all with the same point count) into a surface.
     * `paint(i, k, angle)` returns [target, color] for the face between rings i/i+1 and
     * points k/k+1; `angle` is the face's position around the ring (radians).
     */
    skin(rings, { paint = solid("body", WHITE), smooth = true, caps = [true, true], capPaint, inward = false } = {}) {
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
                row.push(inward ? mul(f, -1) : f);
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

        return vertN;
    }

    build() {
        const out = {};
        for (const [name, b] of Object.entries(this.parts)) {
            out[name] = {
                attributes: {
                    positions: { size: 3, value: new Float32Array(b.positions) },
                    normals: { size: 3, value: new Float32Array(b.normals) },
                    colors: { size: 3, value: new Float32Array(b.colors) }
                },
                indices: { size: 1, value: new Uint16Array(b.indices) }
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
    const positions = [], normals = [], colors = [], indices = [];
    const vertices = new Map();
    return {
        positions, normals, colors, indices,
        vertex(position, normal, color) {
            // Share identical vertices while preserving hard edges and paint boundaries.
            const key = [...position, ...normal, ...color].map(Math.fround).join();
            const existing = vertices.get(key);
            if (existing !== undefined) return existing;
            const index = positions.length / 3;
            vertices.set(key, index);
            positions.push(...position);
            normals.push(...normal);
            colors.push(...color);
            return index;
        }
    };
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

// Clip a convex paint panel against one edge of a fuselage triangle in surface coordinates.
function clipPanel(points, [u0, v0], [u1, v1]) {
    const distance = ([u, v]) => (u1 - u0) * (v - v0) - (v1 - v0) * (u - u0);
    const clipped = [];
    for (let i = 0; i < points.length; i++) {
        const a = points[i], b = points[(i + 1) % points.length];
        const da = distance(a), db = distance(b);
        if (da >= 0) clipped.push(a);
        if ((da > 0 && db < 0) || (da < 0 && db > 0)) {
            const t = da / (da - db);
            clipped.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
        }
    }
    return clipped;
}

// Paint glazing and markings in metres along X and degrees above either side of the hull.
// Clipping to the underlying triangles keeps the panels flush even on the tapered nose.
function fuselage(m, stations, { segments, power, offset, belly, capPaint, tailPaintFrom = -Infinity }) {
    const rings = stations.map(([x, w, h, z]) => section(x, w, h, z, segments, { power }));
    const normals = m.skin(rings, {
        capPaint,
        paint: (i, k, angle) => {
            if (stations[i][0] <= tailPaintFrom) return ["livery", WHITE];
            return ["body", Math.sin(angle) < belly ? BELLY : WHITE];
        }
    });
    const step = 360 / segments;
    const triangles = [[[0, 0], [1, 0], [1, 1]], [[0, 0], [1, 1], [0, 1]]];

    function panel(outline, color, { side, target = "body", level = 1 }) {
        const xs = outline.map(([x]) => x);
        const angles = outline.map(([, a]) => side === 1 ? a : 180 - a);
        const minX = Math.min(...xs), maxX = Math.max(...xs);
        const minA = Math.min(...angles), maxA = Math.max(...angles);
        for (let i = 0; i < rings.length - 1; i++) {
            const x0 = stations[i][0], x1 = stations[i + 1][0];
            if (minX >= x0 || maxX <= x1) continue;
            for (let band = Math.floor(minA / step); band < Math.ceil(maxA / step); band++) {
                const k = (band + segments) % segments, k1 = (k + 1) % segments;
                const local = xs.map((x, j) => [(x - x0) / (x1 - x0), angles[j] / step - band]);
                for (const triangle of triangles) {
                    const clipped = triangle.reduce((points, edge, j) => clipPanel(points, edge, triangle[(j + 1) % 3]), local);
                    if (clipped.length < 3) continue;
                    const [[u0, v0], [u1, v1], [u2, v2]] = triangle;
                    const interpolate = (grid, u, v) => {
                        const a = grid[i + u0][v0 ? k1 : k];
                        const b = grid[i + u1][v1 ? k1 : k];
                        const c = grid[i + u2][v2 ? k1 : k];
                        const [wb, wc] = v1 ? [u, v - u] : [u - v, v];
                        return add(add(mul(a, 1 - wb - wc), mul(b, wb)), mul(c, wc));
                    };
                    const vertices = clipped.map(([u, v]) => {
                        const normal = norm(interpolate(normals, u, v));
                        const position = add(interpolate(rings, u, v), mul(normal, offset * level));
                        const angle = (v + band) * step;
                        const shade = typeof color === "function" ? color(side === 1 ? angle : 180 - angle) : color;
                        return { position, normal, shade };
                    });
                    const [a] = vertices;
                    for (let j = 1; j < vertices.length - 1; j++) {
                        const b = vertices[j], c = vertices[j + 1];
                        m.tri(target, a.position, b.position, c.position, a.normal, b.normal, c.normal, a.shade, b.shade, c.shade);
                    }
                }
            }
        }
    }

    function window(outline, side, { inset = 0.91, frame = SEAL, level = 1 } = {}) {
        const center = centroid(outline.map(([x, a]) => [x, a, 0]));
        const glass = outline.map(([x, a]) => [center[0] + (x - center[0]) * inset, center[1] + (a - center[1]) * inset]);
        const angles = glass.map(([, a]) => a);
        const bottom = Math.min(...angles), top = Math.max(...angles);
        panel(outline, frame, { side, level });
        panel(glass, (angle) => mix(GLASS, GLASS_HIGHLIGHT, (angle - bottom) / (top - bottom)), { side, level: level + 1 });
    }

    return { panel, window };
}

function paintStripe(hull, side, stations) {
    for (let i = 1; i < stations.length; i++) {
        const [x0, bottom0, top0] = stations[i - 1];
        const [x1, bottom1, top1] = stations[i];
        hull.panel([[x0, bottom0], [x1, bottom1], [x1, top1], [x0, top0]], WHITE, { side, target: "livery", level: 3 });
    }
}

// A rectangle with bevelled corners in fuselage surface coordinates.
function roundedPanel(x, angle, width, height, rx, ry) {
    const aft = x - width / 2, fore = x + width / 2;
    const bottom = angle - height / 2, top = angle + height / 2;
    return [[aft + rx, bottom], [fore - rx, bottom], [fore, bottom + ry], [fore, top - ry],
        [fore - rx, top], [aft + rx, top], [aft, top - ry], [aft, bottom + ry]];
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
    const R = 1.98;
    const NOSE = 18.8;

    const hull = fuselage(m, [
        [NOSE, 0, 0, -0.46], [18.70, 0.38, 0.34, -0.43], [18.48, 0.66, 0.56, -0.37],
        [18.14, 0.96, 0.80, -0.27], [17.71, 1.22, 1.08, -0.14], [17.19, 1.49, 1.36, -0.04],
        [16.58, 1.71, 1.65, 0.03], [15.86, 1.86, 1.88, 0.04], [15.05, 1.95, 1.99, 0.02],
        [14.10, R, 2.02, 0], [7, R, 2.02, 0], [0, R, 2.02, 0], [-7, R, 2.02, 0],
        [-10, R, 2.02, 0], [-11.8, 1.93, 1.93, 0.07], [-13.4, 1.76, 1.69, 0.23],
        [-14.9, 1.47, 1.35, 0.45], [-16.2, 1.09, 0.96, 0.70], [-17.35, 0.69, 0.61, 0.92],
        [-18.20, 0.40, 0.39, 1.07], [-18.68, 0.23, 0.24, 1.13], [-18.8, 0.13, 0.14, 1.14]
    ], { segments: 40, offset: 0.012, belly: -0.43, capPaint: solid("body", METAL) });

    for (const side of [1, -1]) {
        const y = (v) => v * side;

        // Three cockpit panes per side, with a centre mullion where the forward panes meet.
        hull.window([[17.85, 59], [17.44, 89], [16.54, 89], [16.72, 62]], side, { inset: 0.93 });
        hull.window([[17.79, 55], [16.71, 58], [16.03, 36], [17.23, 31]], side, { inset: 0.92 });
        hull.window([[17.16, 27], [15.94, 32], [15.16, 22], [16.69, 15]], side, { inset: 0.92 });

        // Leave gaps in the cabin window row for the boarding doors and overwing exits.
        for (const [first, last] of [[12.95, 2.7], [0.9, 0.9], [-0.95, -10.85]]) {
            for (let x = first; x >= last - 0.001; x -= 0.77) {
                hull.window(roundedPanel(x, 13, 0.34, 11, 0.085, 2.5), side, { inset: 0.87, frame: METAL });
            }
        }
        for (const [x, width, height] of [[14, 0.88, 50], [1.75, 0.68, 33], [-0.02, 0.68, 33], [-11.95, 0.88, 50]]) {
            hull.panel(roundedPanel(x, 6, width, height, 0.13, 4), METAL, { side });
            hull.panel(roundedPanel(x, 6, width - 0.05, height - 1.7, 0.12, 3.6), WHITE, { side, level: 2 });
            hull.window(roundedPanel(x, 13, 0.28, 9, 0.07, 2.1), side, { inset: 0.88, frame: METAL, level: 3 });
        }
        paintStripe(hull, side, [[15.35, -14, -14], [12.4, -15, -11], [-12.2, -15, -11], [-16.3, -17, -17]]);

        // Swept wing with a root fairing, trailing-edge controls and flap-track fairings.
        m.skin([
            airfoil([6.55, y(0.8), -1.23], 13.2, 0.14),
            airfoil([4.7, y(1.9), -1.36], 9.95, 0.12),
            airfoil([3.55, y(2.65), -1.40], 7.1, 0.09)
        ], { caps: [false, false], paint: solid("body", BELLY) });
        m.skin([
            airfoil([5.05, y(1.18), -1.31], 7.65, 0.15),
            airfoil([3.9, y(3.9), -1.05], 6.45, 0.14),
            airfoil([2.55, y(6.8), -0.78], 4.67, 0.12),
            airfoil([0.45, y(11.3), -0.39], 2.95, 0.105),
            airfoil([-2.20, y(16.6), 0.15], 1.57, 0.09),
            airfoil([-2.48, y(17.15), 0.28], 1.30, 0.085)
        ], { paint: (i, k) => ["body", i > 0 && (k < 3 || k >= 15) ? CONTROL : PANEL] });
        for (const [x, span, z] of [[-2.1, 4.4, -1.4], [-2.45, 8.8, -0.89]]) {
            m.skin([[x + 0.86, 0], [x + 0.3, 0.16], [x - 0.48, 0.15], [x - 1.25, 0]]
                .map(([fx, r]) => section(fx, r, r * 0.78, z, 12, { yc: y(span) })), { paint: solid("body", CONTROL) });
        }

        const winglet = [
            airfoil([-2.26, y(16.74), 0.11], 1.47, 0.1, "z"),
            airfoil([-2.56, y(17.14), 0.34], 1.26, 0.09, "z"),
            airfoil([-2.97, y(17.44), 0.83], 0.99, 0.09, "z"),
            airfoil([-3.55, y(17.70), 1.61], 0.72, 0.085, "z"),
            airfoil([-3.97, y(17.82), 2.17], 0.42, 0.08, "z"),
            airfoil([-4.08, y(17.84), 2.21], 0.29, 0.07, "z")
        ];
        m.skin(winglet, { paint: (i) => i === 0 ? ["body", PANEL] : ["livery", WHITE] });

        jetEngine(m, y(5.8), -2.28);
        m.skin([
            airfoil([2.60, y(5.8), -1.66], 3.52, 0.13, "z"),
            airfoil([2.88, y(5.8), -1.20], 4.23, 0.12, "z"),
            airfoil([2.70, y(5.8), -0.78], 4.15, 0.09, "z")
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

    // Dorsal fillet and swept vertical fin.
    m.skin([
        airfoil([-9.4, 0, 1.74], 9.01, 0.075, "z"),
        airfoil([-12.9, 0, 2.72], 5.58, 0.12, "z"),
        airfoil([-15.12, 0, 5.15], 3.67, 0.108, "z"),
        airfoil([-17.13, 0, 8.23], 1.65, 0.09, "z"),
        airfoil([-17.46, 0, 8.44], 1.25, 0.07, "z")
    ], { paint: (i, k) => ["livery", k < 2 || k >= 16 ? PANEL : WHITE] });

    return m.build();
}

function jetEngine(m, y, z) {
    const rings = (profile) => profile.map(([x, r]) => section(x, r, r, z, 28, { yc: y }));
    m.skin(rings([[4.14, 0.94], [4.08, 1.05], [3.88, 1.15], [3.48, 1.21], [2.67, 1.22],
        [1.55, 1.15], [0.50, 1.05], [-0.58, 0.89], [-1.02, 0.76]]), {
        caps: [false, true],
        paint: (i) => ["body", i < 2 ? METAL : i === 7 ? CONTROL : WHITE],
        capPaint: solid("body", DARK)
    });
    m.skin(rings([[4.14, 0.94], [4.07, 0.87], [3.78, 0.85], [3.33, 0.89], [2.83, 0.89]]), {
        caps: [false, false], inward: true, paint: (i) => ["body", i === 0 ? METAL : i === 1 ? SEAL : DARK]
    });
    m.skin(rings([[2.83, 0.89], [2.76, 0.89]]), { capPaint: solid("body", DARK), paint: solid("body", DARK) });

    const point = (x, r, angle) => [x, y + r * Math.cos(angle), z + r * Math.sin(angle)];
    const front = [1, 0, 0];
    for (let i = 0; i < 16; i++) {
        const a = (i / 16) * Math.PI * 2;
        const root = point(3.03, 0.19, a + 0.28);
        const shoulder = point(2.99, 0.55, a + 0.13);
        const tip = point(2.92, 0.87, a - 0.12);
        const outerEdge = point(2.90, 0.87, a + 0.04);
        m.tri("body", root, shoulder, outerEdge, front, front, front, CONTROL, METAL, SEAL);
        m.tri("body", shoulder, tip, outerEdge, front, front, front, METAL, CONTROL, SEAL);
    }
    m.skin(rings([[3.42, 0], [3.31, 0.092], [3.15, 0.17], [2.81, 0.22]]), { paint: solid("body", SEAL) });
    m.skin(rings([[-0.90, 0.64], [-1.36, 0.59], [-1.48, 0.53]]), { paint: solid("body", METAL), capPaint: solid("body", DARK) });
    m.skin(rings([[-1.44, 0.38], [-1.70, 0.27], [-2.00, 0]]), { paint: solid("body", SEAL) });
}

// ---------------------------------------------------------------------------
// Light single (high-wing, fixed gear, ~8.3 m long, 11 m span)
// ---------------------------------------------------------------------------

function lightAircraft() {
    const m = new MeshBuilder();
    const hull = fuselage(m, [
        [3.38, 0.27, 0.30, 0.06], [3.29, 0.43, 0.39, 0.07], [3.12, 0.50, 0.46, 0.08],
        [2.60, 0.55, 0.50, 0.12], [2.24, 0.56, 0.54, 0.15], [1.92, 0.58, 0.63, 0.19],
        [1.56, 0.61, 0.72, 0.25], [1.15, 0.63, 0.78, 0.30], [0.18, 0.62, 0.78, 0.30],
        [-0.65, 0.56, 0.72, 0.31], [-1.24, 0.48, 0.61, 0.33], [-1.95, 0.36, 0.46, 0.37],
        [-2.87, 0.24, 0.32, 0.42], [-3.64, 0.14, 0.19, 0.48], [-4.05, 0.08, 0.11, 0.50]
    ], {
        segments: 32, power: 2.55, offset: 0.005, belly: -0.53,
        capPaint: (j) => ["body", j === 0 ? PANEL : WHITE]
    });

    // One-piece high wing with slight dihedral and tapered outer panels
    const wingSt = [[-5.55, 1.5, 1.12, 0.09], [-5.4, 1.55, 1.15, 0.12], [-2.6, 1.65, 1.5, 0.14], [0, 1.65, 1.5, 0.14],
        [2.6, 1.65, 1.5, 0.14], [5.4, 1.55, 1.15, 0.12], [5.55, 1.5, 1.12, 0.09]];
    m.skin(wingSt.map(([y, le, chord, t]) => airfoil([le, y, 1.12 + Math.abs(y) * 0.025], chord, t)), {
        paint: solid("body", PANEL)
    });

    for (const s of [1, -1]) {
        hull.window([[2.14, 48], [2.04, 89.4], [1.46, 89.4], [1.55, 49], [1.74, 33]], s, { inset: 0.94 });
        hull.window([[1.52, 7], [1.58, 27], [1.31, 52], [0.29, 54], [0.14, 43], [0.13, 9]], s);
        hull.window([[0.02, 10], [0.04, 50], [-0.36, 48], [-1.14, 29], [-1.24, 15], [-1.12, 9]], s);
        hull.panel(roundedPanel(0.35, -9, 0.18, 2.6, 0.025, 0.7), SEAL, { side: s });
        paintStripe(hull, s, [[3.35, -25, -25], [2.85, -24, -19], [0.4, -23, -15], [-1.8, -18, -10], [-3.95, -2, -2]]);

        // Wing strut, main gear leg and wheel
        m.skin(tubeRings([0.85, s * 0.56, -0.2], [1.05, s * 2.7, 1.08], 0.038, 0.029), { paint: solid("body", PANEL) });
        m.skin(tubeRings([0.15, s * 0.5, -0.32], [0.05, s * 1.15, -0.92], 0.04), { paint: solid("body", METAL) });
        wheel(m, 0.05, s * 1.2, -0.98, 0.2, 0.15);

        // Horizontal stabiliser
        m.skin([
            airfoil([-3.2, s * 0.1, 0.46], 0.9, 0.09),
            airfoil([-3.4, s * 1.7, 0.46], 0.62, 0.08),
            airfoil([-3.45, s * 1.78, 0.46], 0.52, 0.06)
        ], { paint: solid("body", PANEL) });
    }

    // Nose gear
    m.skin(tubeRings([2.75, 0, -0.3], [2.85, 0, -0.85], 0.035), { paint: solid("body", METAL) });
    wheel(m, 2.86, 0, -0.92, 0.16, 0.12);

    // Swept fin (livery)
    m.skin([
        airfoil([-2.6, 0, 0.48], 1.55, 0.09, "z"),
        airfoil([-3.55, 0, 1.4], 0.8, 0.09, "z"),
        airfoil([-3.8, 0, 1.78], 0.5, 0.08, "z")
    ], { paint: solid("livery", WHITE) });

    // Spinner and two-blade propeller
    m.skin([[3.38, 0.2], [3.49, 0.18], [3.62, 0.135], [3.70, 0.07], [3.74, 0]].map(([x, r]) => section(x, r, r, 0.06, 20)), {
        caps: [false, false],
        paint: solid("body", METAL)
    });
    for (const s of [1, -1]) {
        const propeller = [[3.55, 0.015, 0.15, 0.07], [3.55, 0.055, 0.44, 0.14], [3.52, 0.09, 0.84, 0.09], [3.51, 0.065, 0.92, 0.035]];
        m.skin(propeller.map(([x, y, z, chord]) => airfoil([0, 0, 0.06 + s * z], chord, 0.13, "z")
            .map(([along, thickness, height]) => [x + thickness, s * (y + along), height])),
        { paint: (i) => ["body", i === 2 ? PANEL : DARK] });
    }

    return m.build();
}

function wheel(m, x, y, z, radius, width) {
    const profile = [[-0.5, 0.45], [-0.5, 0.74], [-0.31, 1], [0.31, 1], [0.5, 0.74], [0.5, 0.45]];
    const rings = profile.map(([offset, r]) => section(y + offset * width, radius * r, radius * r, z, 16, { yc: x })
        .map(([axle, px, pz]) => [px, axle, pz]));
    m.skin(rings, { paint: solid("body", DARK), capPaint: solid("body", METAL) });
}

// ---------------------------------------------------------------------------
// Light twin helicopter (~11.4 m long, 11 m rotor)
// ---------------------------------------------------------------------------

function helicopter() {
    const m = new MeshBuilder();
    const hull = fuselage(m, [
        [2.95, 0, 0, 0.77], [2.88, 0.24, 0.26, 0.83], [2.73, 0.45, 0.46, 0.94], [2.50, 0.59, 0.61, 1.01],
        [2.20, 0.69, 0.72, 1.08], [1.76, 0.77, 0.82, 1.14], [1.22, 0.81, 0.9, 1.16], [0.54, 0.84, 0.93, 1.18],
        [-0.40, 0.84, 0.93, 1.2], [-1.10, 0.76, 0.85, 1.25], [-1.64, 0.61, 0.69, 1.35], [-2.13, 0.40, 0.49, 1.46],
        [-2.80, 0.25, 0.30, 1.61], [-5.5, 0.16, 0.18, 1.74], [-6.65, 0.13, 0.15, 1.78],
        [-7.25, 0.11, 0.13, 1.8], [-7.45, 0.065, 0.085, 1.82]
    ], { segments: 32, power: 2.45, offset: 0.007, belly: -0.48, tailPaintFrom: -6.65 });

    for (const s of [1, -1]) {
        hull.window([[2.76, 78], [2.69, 89.4], [1.34, 89.4], [1.48, 54], [2.14, 39], [2.60, 48]], s, { inset: 0.94 });
        hull.window([[2.32, 0], [2.11, 31], [1.49, 47], [1.07, 35], [1.18, -1], [1.38, -7]], s);
        hull.window(roundedPanel(0.57, 13.5, 1, 39, 0.14, 4.5), s);
        hull.window(roundedPanel(-0.67, 15, 1.2, 37, 0.19, 5.5), s);
        hull.window([[2.66, 26], [2.65, 41], [2.29, 32], [2.52, 11]], s, { inset: 0.88 });
        hull.panel(roundedPanel(0.19, -14, 0.17, 2.4, 0.026, 0.6), SEAL, { side: s });
        paintStripe(hull, s, [[2.76, -25, -25], [2.17, -23, -13], [-1.25, -24, -13], [-2.86, -12, 3], [-5.25, 5, 9], [-6.65, 7, 11]]);
    }

    // Twin-engine cowling blends into the roof ahead of the tail boom.
    m.skin([[1.30, 0, 0, 1.94], [0.95, 0.35, 0.26, 2.00], [0.45, 0.48, 0.34, 2.04], [-0.85, 0.47, 0.32, 2.05],
        [-1.48, 0.39, 0.26, 2.00], [-1.86, 0.28, 0.17, 1.93], [-2.3, 0, 0, 1.91]]
        .map(([x, w, h, z]) => section(x, w, h, z, 20, { power: 2.35 })), { paint: solid("body", PANEL) });
    for (const s of [1, -1]) {
        const start = [-1.03, s * 0.35, 2.13], end = [-1.54, s * 0.43, 2.15];
        m.skin(tubeRings(start, end, 0.128, 0.104, 12), { paint: solid("body", METAL), capPaint: solid("body", DARK) });
    }

    // Mast, hub and four tapered main rotor blades.
    const mastX = 0.2;
    m.skin(tubeRings([mastX, 0, 2.28], [mastX, 0, 2.58], 0.095), { paint: solid("body", METAL) });
    m.skin(tubeRings([mastX, 0, 2.52], [mastX, 0, 2.64], 0.245, 0.19, 12), { paint: solid("body", METAL) });
    for (let b = 0; b < 4; b++) {
        const a = Math.PI / 4 + (b * Math.PI) / 2;
        const dir = [Math.cos(a), Math.sin(a), 0];
        const center = [mastX, 0, 2.6];
        const stations = [[0.19, 0.15], [0.68, 0.30], [4.93, 0.29], [5.27, 0.23], [5.49, 0.12]];
        const blade = stations.map(([r, width]) => {
            const p = add(center, mul(dir, r));
            return bladeRings(p, add(p, dir), width, 0.035)[0];
        });
        m.skin(blade, { smooth: false, paint: (i) => ["body", i === 2 ? PANEL : DARK] });
    }

    // Tail surfaces (livery) and tail rotor.
    m.skin([
        airfoil([-6.92, 0, 1.20], 0.55, 0.12, "z"),
        airfoil([-6.45, 0, 1.65], 1.37, 0.12, "z"),
        airfoil([-6.91, 0, 2.24], 0.87, 0.10, "z"),
        airfoil([-7.23, 0, 2.77], 0.53, 0.09, "z"),
        airfoil([-7.29, 0, 2.80], 0.41, 0.07, "z")
    ], { paint: solid("livery", WHITE) });
    m.skin([
        airfoil([-5.60, -0.98, 1.73], 0.45, 0.09),
        airfoil([-5.42, 0, 1.74], 0.65, 0.1),
        airfoil([-5.60, 0.98, 1.73], 0.45, 0.09)
    ], { paint: solid("body", PANEL) });
    m.skin(tubeRings([-7.2, 0.02, 2.10], [-7.2, 0.26, 2.10], 0.095, 0.075), { paint: solid("body", METAL) });
    for (const a of [Math.PI / 6, Math.PI / 6 + Math.PI]) {
        const c = [-7.2, 0.24, 2.1];
        m.skin(bladeRings(c, add(c, [Math.cos(a) * 0.95, 0, Math.sin(a) * 0.95]), 0.13, 0.03, [0, 1, 0]), {
            smooth: false,
            paint: solid("body", DARK)
        });
    }

    // Continuous landing skids with upturned noses and two cross tubes.
    for (const s of [1, -1]) {
        const y = s * 0.96;
        const skid = [[-1.85, 0.085, 0.032], [-1.65, 0.055, 0.055], [1.62, 0.055, 0.055], [1.91, 0.095, 0.054],
            [2.15, 0.20, 0.05], [2.30, 0.34, 0.034]];
        m.skin(skid.map(([x, z, r]) => section(x, r, r, z, 12, { yc: y })), { paint: solid("body", METAL) });
        for (const x of [1.05, -0.83]) {
            m.skin(tubeRings([x, y, 0.07], [x, s * 0.62, 0.54], 0.052, 0.049), { paint: solid("body", PANEL) });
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
