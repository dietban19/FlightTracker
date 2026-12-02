// GET /api/flights?lat=&lon=&dist= — proxy to adsb.fi open data.
//
// Identical queries within CACHE_TTL_MS share one upstream call, concurrent identical
// queries share one in-flight request, and all upstream calls are spaced at least
// MIN_UPSTREAM_GAP_MS apart because adsb.fi asks for at most 1 request per second.
//
// The cache and throttle live in this server process. They hold on `next start` or any
// single long-running server; on serverless hosts each instance throttles on its own.

export const dynamic = "force-dynamic";

const UPSTREAM = "https://opendata.adsb.fi/api/v3";
const UPSTREAM_TIMEOUT_MS = 8000;
const CACHE_TTL_MS = 2000;
const MIN_UPSTREAM_GAP_MS = 1000;

// Kept on globalThis so dev-mode hot reloads don't reset the throttle.
const proxy = (globalThis.__flightsProxy ??= {
    cache: new Map(),      // key -> { at, body }
    inFlight: new Map(),   // key -> Promise
    lastUpstreamAt: 0
});

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

class UpstreamError extends Error {
    constructor(message, status) {
        super(message);
        this.status = status;
    }
}

async function fetchUpstream(url) {
    const wait = proxy.lastUpstreamAt + MIN_UPSTREAM_GAP_MS - Date.now();
    proxy.lastUpstreamAt = Math.max(Date.now(), proxy.lastUpstreamAt + MIN_UPSTREAM_GAP_MS);
    if (wait > 0) await sleep(wait);

    const response = await fetch(url, {
        headers: { Accept: "application/json", "User-Agent": "flight-radar-demo/2.0" },
        signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
        cache: "no-store"
    });

    const text = await response.text();
    let body;
    try {
        body = JSON.parse(text);
    } catch {
        throw new UpstreamError("Upstream returned an invalid response", 502);
    }

    if (!response.ok) {
        throw new UpstreamError(body?.msg || `Upstream error ${response.status}`, response.status === 429 ? 429 : 502);
    }
    return body;
}

function pruneCache() {
    const cutoff = Date.now() - CACHE_TTL_MS * 5;
    for (const [key, entry] of proxy.cache) if (entry.at < cutoff) proxy.cache.delete(key);
}

function getFlights(lat, lon, dist) {
    const key = `${lat.toFixed(3)},${lon.toFixed(3)},${dist}`;

    const cached = proxy.cache.get(key);
    if (cached && Date.now() - cached.at < CACHE_TTL_MS) return Promise.resolve(cached.body);

    const pending = proxy.inFlight.get(key);
    if (pending) return pending;

    pruneCache();
    const url = `${UPSTREAM}/lat/${lat.toFixed(4)}/lon/${lon.toFixed(4)}/dist/${dist}`;
    const promise = fetchUpstream(url)
        .then((body) => {
            proxy.cache.set(key, { at: Date.now(), body });
            return body;
        })
        .finally(() => proxy.inFlight.delete(key));

    proxy.inFlight.set(key, promise);
    return promise;
}

export async function GET(request) {
    const params = request.nextUrl.searchParams;
    const num = (name) => Number(params.get(name) ?? NaN); // a missing param must not read as 0
    const lat = num("lat");
    const lon = num("lon");
    const dist = Math.round(num("dist"));

    if (
        ![lat, lon, dist].every(Number.isFinite) ||
        lat < -90 || lat > 90 ||
        lon < -180 || lon > 180 ||
        dist < 1 || dist > 250
    ) {
        return Response.json({ error: "Invalid coordinates or radius (1–250 NM)." }, { status: 400 });
    }

    try {
        const data = await getFlights(lat, lon, dist);
        return Response.json(
            { now: data.now ?? Date.now(), ac: Array.isArray(data.ac) ? data.ac : [] },
            { headers: { "Cache-Control": "no-store" } }
        );
    } catch (error) {
        const timedOut = error.name === "TimeoutError" || error.name === "AbortError";
        const status = timedOut ? 504 : error.status || 502;
        const message = timedOut ? "The flight data service took too long to respond." : error.message;
        console.error(`[flights] ${status}: ${error.message}`);
        return Response.json({ error: message }, { status });
    }
}
