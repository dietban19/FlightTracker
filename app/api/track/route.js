// GET /api/track?hex= — the path an aircraft has flown on its current flight, from the
// OpenSky Network. Returns { hex, callsign, start, end, path: [[lon, lat, alt m, time ms, onGround]] };
// `path` is empty when OpenSky has no flight on record for the aircraft right now.

import { errorResponse } from "@/lib/server/adsbfi";
import { getTrack } from "@/lib/server/opensky";

export const dynamic = "force-dynamic";

export async function GET(request) {
    const hex = (request.nextUrl.searchParams.get("hex") ?? "").trim().toLowerCase();
    if (!/^[0-9a-f]{6}$/.test(hex)) {
        return Response.json({ error: "Invalid ICAO hex code." }, { status: 400 });
    }
    try {
        const body = await getTrack(hex);
        return Response.json(body, { headers: { "Cache-Control": "no-store" } });
    } catch (error) {
        return errorResponse(error, "track");
    }
}
