// GET /api/route?callsign= — the scheduled departure and arrival airports for a callsign,
// from adsbdb.com. Returns { callsign, airline, origin, destination } (airports or null when unknown).
// Routes change rarely, so answers are cached for hours. Upstream calls are spaced
// MIN_GAP_MS apart and identical requests share one call. State lives on globalThis.

export const dynamic = "force-dynamic";

const API = "https://api.adsbdb.com/v0/callsign";
const TIMEOUT_MS = 8000;
const CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const MIN_GAP_MS = 1000;
const CALLSIGN = /^[A-Z0-9]{3,8}$/;

const state = (globalThis.__routeLookup ??= { cache: new Map(), inFlight: new Map(), lastAt: 0 });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const airport = (a) =>
    a ? { iata: a.iata_code || "", icao: a.icao_code || "", name: a.name || "", city: a.municipality || "", country: a.country_name || "" } : null;

async function fetchRoute(callsign) {
    const wait = state.lastAt + MIN_GAP_MS - Date.now();
    state.lastAt = Math.max(Date.now(), state.lastAt + MIN_GAP_MS);
    if (wait > 0) await sleep(wait);

    const response = await fetch(`${API}/${callsign}`, {
        headers: { Accept: "application/json", "User-Agent": "flight-radar-demo/2.0" },
        signal: AbortSignal.timeout(TIMEOUT_MS),
        cache: "no-store"
    });
    if (response.status === 404) return { callsign, airline: "", origin: null, destination: null };
    if (!response.ok) throw new Error(`Route service error ${response.status}`);
    const route = (await response.json())?.response?.flightroute;
    return { callsign, airline: route?.airline?.name || "", origin: airport(route?.origin), destination: airport(route?.destination) };
}

export async function GET(request) {
    const callsign = (request.nextUrl.searchParams.get("callsign") ?? "").trim().toUpperCase();
    if (!CALLSIGN.test(callsign)) return Response.json({ error: "Invalid callsign." }, { status: 400 });

    const cached = state.cache.get(callsign);
    if (cached && Date.now() - cached.at < CACHE_TTL_MS) return Response.json(cached.body);

    let pending = state.inFlight.get(callsign);
    if (!pending) {
        pending = fetchRoute(callsign).finally(() => state.inFlight.delete(callsign));
        state.inFlight.set(callsign, pending);
    }
    try {
        const body = await pending;
        for (const [key, entry] of state.cache) if (Date.now() - entry.at > CACHE_TTL_MS) state.cache.delete(key);
        state.cache.set(callsign, { at: Date.now(), body });
        return Response.json(body, { headers: { "Cache-Control": "no-store" } });
    } catch (error) {
        const timedOut = error.name === "TimeoutError" || error.name === "AbortError";
        console.error(`[route] ${error.message}`);
        return Response.json({ error: "Route unavailable." }, { status: timedOut ? 504 : 502 });
    }
}
