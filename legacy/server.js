const express = require("express");
const path = require("path");

const PORT =  4000;
const UPSTREAM = "https://opendata.adsb.fi/api/v3";
const UPSTREAM_TIMEOUT_MS = 8000;
const CACHE_TTL_MS = 2000;          // identical queries within 2s share one upstream call
const MIN_UPSTREAM_GAP_MS = 1000;   // adsb.fi asks for at most 1 request per second

const app = express();
app.disable("x-powered-by");

app.use((req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
    next();
});

// Always revalidate app files so a browser never mixes an old script with a new page.
// Unchanged files are answered with a cheap 304 thanks to ETags.
app.use(express.static(path.join(__dirname, "public"), {
    etag: true,
    lastModified: true,
    setHeaders: (res) => res.setHeader("Cache-Control", "no-cache")
}));

// ---------------------------------------------------------------------------
// Upstream access: short-lived cache, in-flight de-duplication and throttling
// ---------------------------------------------------------------------------

const cache = new Map();      // key -> { at, status, body }
const inFlight = new Map();   // key -> Promise
let lastUpstreamAt = 0;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function fetchUpstream(url) {
    const wait = lastUpstreamAt + MIN_UPSTREAM_GAP_MS - Date.now();
    lastUpstreamAt = Math.max(Date.now(), lastUpstreamAt + MIN_UPSTREAM_GAP_MS);
    if (wait > 0) await sleep(wait);

    const response = await fetch(url, {
        headers: { Accept: "application/json", "User-Agent": "flight-radar-demo/2.0" },
        signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS)
    });

    const text = await response.text();
    let body;
    try {
        body = JSON.parse(text);
    } catch {
        throw Object.assign(new Error("Upstream returned an invalid response"), { status: 502 });
    }

    if (!response.ok) {
        throw Object.assign(new Error(body?.msg || `Upstream error ${response.status}`), {
            status: response.status === 429 ? 429 : 502
        });
    }

    return body;
}

function getFlights(lat, lon, dist) {
    const key = `${lat.toFixed(3)},${lon.toFixed(3)},${dist}`;

    const cached = cache.get(key);
    if (cached && Date.now() - cached.at < CACHE_TTL_MS) return Promise.resolve(cached.body);

    if (inFlight.has(key)) return inFlight.get(key);

    const url = `${UPSTREAM}/lat/${lat.toFixed(4)}/lon/${lon.toFixed(4)}/dist/${dist}`;
    const promise = fetchUpstream(url)
        .then((body) => {
            cache.set(key, { at: Date.now(), body });
            return body;
        })
        .finally(() => inFlight.delete(key));

    inFlight.set(key, promise);
    return promise;
}

// Drop stale cache entries so memory stays bounded.
setInterval(() => {
    const cutoff = Date.now() - CACHE_TTL_MS * 5;
    for (const [key, entry] of cache) if (entry.at < cutoff) cache.delete(key);
}, 30_000).unref();

// ---------------------------------------------------------------------------
// API
// ---------------------------------------------------------------------------

app.get("/api/flights", async (req, res) => {
    const lat = Number(req.query.lat);
    const lon = Number(req.query.lon);
    const dist = Math.round(Number(req.query.dist));

    if (
        ![lat, lon, dist].every(Number.isFinite) ||
        lat < -90 || lat > 90 ||
        lon < -180 || lon > 180 ||
        dist < 1 || dist > 250
    ) {
        return res.status(400).json({ error: "Invalid coordinates or radius (1–250 NM)." });
    }

    try {
        const data = await getFlights(lat, lon, dist);
        res.setHeader("Cache-Control", "no-store");
        res.json({
            now: data.now ?? Date.now(),
            ac: Array.isArray(data.ac) ? data.ac : []
        });
    } catch (error) {
        const timedOut = error.name === "TimeoutError" || error.name === "AbortError";
        const status = timedOut ? 504 : error.status || 502;
        const message = timedOut ? "The flight data service took too long to respond." : error.message;
        console.error(`[flights] ${status}: ${error.message}`);
        res.status(status).json({ error: message });
    }
});

app.use("/api", (req, res) => res.status(404).json({ error: "Not found" }));

app.listen(PORT, () => {
    console.log(`Flight radar running at http://localhost:${PORT}`);
});
