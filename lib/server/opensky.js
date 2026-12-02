// Server-only client for the OpenSky Network track API: the path an aircraft has flown on
// its current flight. Anonymous access works with a small daily quota. Set
// OPENSKY_CLIENT_ID and OPENSKY_CLIENT_SECRET (an API client from your OpenSky account
// page) to use your account's larger quota.
//
// Identical requests within CACHE_TTL_MS share one upstream call, and upstream calls are
// spaced MIN_GAP_MS apart. State lives on globalThis so dev hot reloads keep it.

import { UpstreamError } from "./adsbfi.js";

const API = "https://opensky-network.org/api";
const TOKEN_URL = "https://auth.opensky-network.org/auth/realms/opensky-network/protocol/openid-connect/token";
const TIMEOUT_MS = 12000;
const CACHE_TTL_MS = 30000;
const MIN_GAP_MS = 1000;

const state = (globalThis.__openSky ??= {
    cache: new Map(),     // hex -> { at, body }
    inFlight: new Map(),  // hex -> Promise
    lastAt: 0,
    token: null           // { value, expiresAt }
});

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function authHeader() {
    const id = process.env.OPENSKY_CLIENT_ID;
    const secret = process.env.OPENSKY_CLIENT_SECRET;
    if (!id || !secret) return {};
    if (!state.token || state.token.expiresAt < Date.now() + 30000) {
        const response = await fetch(TOKEN_URL, {
            method: "POST",
            headers: { "Content-Type": "application/x-www-form-urlencoded" },
            body: new URLSearchParams({ grant_type: "client_credentials", client_id: id, client_secret: secret }),
            signal: AbortSignal.timeout(TIMEOUT_MS),
            cache: "no-store"
        });
        if (!response.ok) throw new UpstreamError("OpenSky sign-in failed: check OPENSKY_CLIENT_ID and OPENSKY_CLIENT_SECRET", 502);
        const body = await response.json();
        state.token = { value: body.access_token, expiresAt: Date.now() + (body.expires_in ?? 1800) * 1000 };
    }
    return { Authorization: `Bearer ${state.token.value}` };
}

async function fetchTrack(hex) {
    const wait = state.lastAt + MIN_GAP_MS - Date.now();
    state.lastAt = Math.max(Date.now(), state.lastAt + MIN_GAP_MS);
    if (wait > 0) await sleep(wait);

    const response = await fetch(`${API}/tracks/all?icao24=${hex}&time=0`, {
        headers: { Accept: "application/json", "User-Agent": "flight-radar-demo/2.0", ...(await authHeader()) },
        signal: AbortSignal.timeout(TIMEOUT_MS),
        cache: "no-store"
    });

    // 404: no flight on record for this aircraft right now.
    if (response.status === 404) return { hex, callsign: "", start: null, end: null, path: [] };
    if (response.status === 429) throw new UpstreamError("OpenSky's request limit was reached. Try again later.", 429);
    if (!response.ok) throw new UpstreamError(`OpenSky error ${response.status}`, 502);

    let body;
    try {
        body = await response.json();
    } catch {
        throw new UpstreamError("OpenSky returned an invalid response", 502);
    }

    // Waypoints are [time s, lat, lon, baro altitude m | null, true track, on ground].
    // Normalised to [lon, lat, alt m, time ms, on ground], carrying a missing altitude forward.
    const path = [];
    let lastAlt = 0;
    for (const p of Array.isArray(body?.path) ? body.path : []) {
        const [t, lat, lon, alt, , onGround] = p;
        if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
        if (Number.isFinite(alt)) lastAlt = Math.max(0, alt);
        path.push([lon, lat, onGround ? 0 : lastAlt, t * 1000, Boolean(onGround)]);
    }

    return {
        hex,
        callsign: body?.callsign?.trim() || "",
        start: Number.isFinite(body?.startTime) ? body.startTime * 1000 : null,
        end: Number.isFinite(body?.endTime) ? body.endTime * 1000 : null,
        path
    };
}

/** The current flight's track for a lower-case ICAO hex id. */
export function getTrack(hex) {
    const cached = state.cache.get(hex);
    if (cached && Date.now() - cached.at < CACHE_TTL_MS) return Promise.resolve(cached.body);

    const pending = state.inFlight.get(hex);
    if (pending) return pending;

    for (const [key, entry] of state.cache) if (Date.now() - entry.at > CACHE_TTL_MS * 4) state.cache.delete(key);

    const promise = fetchTrack(hex)
        .then((body) => {
            state.cache.set(hex, { at: Date.now(), body });
            return body;
        })
        .finally(() => state.inFlight.delete(hex));
    state.inFlight.set(hex, promise);
    return promise;
}
