// Server-only client for adsb.fi open data, shared by every API route that calls it.
//
// All upstream calls go through one throttle, spaced at least MIN_UPSTREAM_GAP_MS apart,
// because adsb.fi asks for at most 1 request per second. The state lives on globalThis so
// dev-mode hot reloads don't reset it. It is per-process: on serverless hosts each
// instance throttles on its own.

const UPSTREAM_TIMEOUT_MS = 8000;
const MIN_UPSTREAM_GAP_MS = 1000;

export const ADSBFI_V2 = "https://opendata.adsb.fi/api/v2";
export const ADSBFI_V3 = "https://opendata.adsb.fi/api/v3";

const throttle = (globalThis.__adsbfiThrottle ??= { lastUpstreamAt: 0 });

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export class UpstreamError extends Error {
    constructor(message, status) {
        super(message);
        this.status = status;
    }
}

export async function fetchAdsbfi(url) {
    const wait = throttle.lastUpstreamAt + MIN_UPSTREAM_GAP_MS - Date.now();
    throttle.lastUpstreamAt = Math.max(Date.now(), throttle.lastUpstreamAt + MIN_UPSTREAM_GAP_MS);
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

/** Maps a thrown error to { status, message } for a JSON error response. */
export function errorResponse(error, tag) {
    const timedOut = error.name === "TimeoutError" || error.name === "AbortError";
    const status = timedOut ? 504 : error.status || 502;
    const message = timedOut ? "The flight data service took too long to respond." : error.message;
    console.error(`[${tag}] ${status}: ${error.message}`);
    return Response.json({ error: message }, { status });
}
