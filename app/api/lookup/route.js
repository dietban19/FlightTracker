// GET /api/lookup?q= — find one aircraft by registration, callsign or ICAO hex.
//
// Returns { hex, aircraft }: `aircraft` is the live adsb.fi record when the aircraft is
// broadcasting now, otherwise null. `hex` is still filled in when it can be derived
// without live data (a hex query, or a US N-number), so its track can be looked up.
// Upstream calls go through the shared adsb.fi throttle (at most 1 request per second).

import { ADSBFI_V2, fetchAdsbfi, errorResponse } from "@/lib/server/adsbfi";
import { nNumberToIcao } from "@/lib/server/nnumber";

export const dynamic = "force-dynamic";

const CACHE_TTL_MS = 5000;
const cache = (globalThis.__lookupCache ??= new Map()); // query -> { at, body }

const HEX = /^[0-9A-F]{6}$/;
const QUERY = /^[A-Z0-9-]{2,10}$/;

async function first(path) {
    const body = await fetchAdsbfi(`${ADSBFI_V2}/${path}`);
    const list = Array.isArray(body?.ac) ? body.ac : [];
    // Prefer a record with a position, so it can be shown on the map.
    return list.find((a) => Number.isFinite(a.lat) && Number.isFinite(a.lon)) ?? list[0] ?? null;
}

async function lookup(q) {
    if (HEX.test(q)) {
        const aircraft = await first(`hex/${q.toLowerCase()}`);
        if (aircraft) return { hex: aircraft.hex, aircraft };
        // Six hex characters can also be a callsign ("ABC123").
        const byCallsign = await first(`callsign/${q}`);
        return { hex: byCallsign?.hex ?? q.toLowerCase(), aircraft: byCallsign };
    }

    const aircraft = (await first(`registration/${q}`)) ?? (q.includes("-") ? null : await first(`callsign/${q}`));
    if (aircraft) return { hex: aircraft.hex, aircraft };
    return { hex: nNumberToIcao(q), aircraft: null };
}

export async function GET(request) {
    const q = (request.nextUrl.searchParams.get("q") ?? "").trim().toUpperCase().replace(/\s+/g, "");
    if (!QUERY.test(q)) {
        return Response.json({ error: "Enter a registration, callsign or ICAO hex code." }, { status: 400 });
    }

    const cached = cache.get(q);
    if (cached && Date.now() - cached.at < CACHE_TTL_MS) return Response.json(cached.body);

    try {
        const body = await lookup(q);
        for (const [key, entry] of cache) if (Date.now() - entry.at > CACHE_TTL_MS * 4) cache.delete(key);
        cache.set(q, { at: Date.now(), body });
        return Response.json(body, { headers: { "Cache-Control": "no-store" } });
    } catch (error) {
        return errorResponse(error, "lookup");
    }
}
