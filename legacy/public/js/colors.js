// Altitude colour scale (feet -> RGB). Hue sweeps orange → green → cyan → blue → violet.

// Slightly muted so aircraft read clearly against the map without looking neon.
const STOPS = [
    { ft: 0, h: 22, s: 72, l: 57 },
    { ft: 2000, h: 32, s: 76, l: 57 },
    { ft: 6000, h: 62, s: 62, l: 52 },
    { ft: 10000, h: 105, s: 48, l: 52 },
    { ft: 20000, h: 168, s: 52, l: 48 },
    { ft: 30000, h: 208, s: 58, l: 60 },
    { ft: 40000, h: 262, s: 46, l: 66 }
];

export const GROUND_COLOR = [150, 156, 168];
export const SELECTED_COLOR = [255, 255, 255];
export const ACCENT = [226, 179, 74];

const cache = new Map();

export function altitudeColor(feet, onGround = false) {
    if (onGround || feet == null || !Number.isFinite(feet)) return GROUND_COLOR;
    const key = Math.round(Math.max(0, feet) / 250);
    let color = cache.get(key);
    if (!color) {
        color = hslToRgb(...interpolate(key * 250));
        cache.set(key, color);
    }
    return color;
}

function interpolate(ft) {
    if (ft <= STOPS[0].ft) return [STOPS[0].h, STOPS[0].s, STOPS[0].l];
    for (let i = 1; i < STOPS.length; i++) {
        const a = STOPS[i - 1];
        const b = STOPS[i];
        if (ft <= b.ft) {
            const t = (ft - a.ft) / (b.ft - a.ft);
            return [a.h + (b.h - a.h) * t, a.s + (b.s - a.s) * t, a.l + (b.l - a.l) * t];
        }
    }
    const last = STOPS[STOPS.length - 1];
    return [last.h, last.s, last.l];
}

function hslToRgb(h, s, l) {
    s /= 100;
    l /= 100;
    const k = (n) => (n + h / 30) % 12;
    const a = s * Math.min(l, 1 - l);
    const f = (n) => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
    return [Math.round(f(0) * 255), Math.round(f(8) * 255), Math.round(f(4) * 255)];
}

export const rgbCss = ([r, g, b], a = 1) => `rgba(${r}, ${g}, ${b}, ${a})`;

/** CSS gradient matching the legend ticks (0 – 40k ft). */
export function legendGradient() {
    const stops = [];
    for (let ft = 0; ft <= 40000; ft += 2500) {
        stops.push(`${rgbCss(altitudeColor(ft))} ${(ft / 40000) * 100}%`);
    }
    return `linear-gradient(90deg, ${stops.join(", ")})`;
}
