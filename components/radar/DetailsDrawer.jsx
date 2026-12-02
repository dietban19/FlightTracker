"use client";

import { useEffect, useRef, useState } from "react";
import { distance, bearing, compassPoint, NM_TO_M } from "@/lib/radar/geo";
import { fmt, nf, titleCase, SOURCES, CATEGORY_NAMES } from "@/lib/radar/format";
import { useEngine, useRadar, useNow } from "./RadarContext";
import { Close, External, ChevronDown } from "./Icons";

/** The selected aircraft: route, key readouts and actions; everything else under "More details". */
export default function DetailsDrawer() {
    const engine = useEngine();
    const selectedHex = useRadar((s) => s.selectedHex);
    const a = useRadar((s) => s.selected);
    const lost = useRadar((s) => s.lost);
    const following = useRadar((s) => s.following);
    const pathHex = useRadar((s) => s.history?.hex);
    const pathState = useRadar((s) => s.history?.state);
    useRadar((s) => s.dataVersion); // re-render on each poll: the aircraft object mutates in place
    const center = useRadar((s) => s.settings.location);
    const [moreOpen, setMoreOpen] = useState(false);
    const route = useFlightRoute(a?.callsign);
    const ref = useRef(null);

    // Scroll back to the top when switching to a different aircraft.
    useEffect(() => {
        if (ref.current) ref.current.scrollTop = 0;
    }, [selectedHex]);

    if (!selectedHex || !a) return <aside className="drawer" aria-label="Selected aircraft" hidden ref={ref} />;

    const raw = a.raw;
    const alt = fmt.altitude(a);
    const speed = fmt.speed(raw);
    const type = titleCase(raw.desc) || raw.t || "Unknown type";
    const alertText = lost ? "Signal lost — this aircraft is no longer being tracked." : a.emergency;

    return (
        <aside className="drawer" aria-label="Selected aircraft" ref={ref}>
            <header className="drawer__head">
                <div className="drawer__title">
                    <h2 className="callsign mono">{a.label}</h2>
                    <p className="operator">{route.airline || raw.ownOp || ""}</p>
                </div>
                <button className="icon-btn" type="button" title="Close (Esc)" aria-label="Close details" onClick={engine.deselect}>
                    <Close />
                </button>
            </header>

            <p className="alert" role="alert" hidden={!alertText}>{alertText || ""}</p>

            <RouteSummary route={route} />

            <div className="readout">
                <Readout label="Altitude" value={alt.value} sub={alt.sub} />
                <Readout label="Speed" value={speed.value} sub={speed.sub} />
                <div className="readout__wide">
                    <span className="readout__label">Aircraft</span>
                    <span className="readout__value readout__value--text">{type}</span>
                    <span className="readout__sub mono">{[raw.r, raw.t !== type ? raw.t : null].filter(Boolean).join(" · ")}</span>
                </div>
            </div>

            <div className="drawer__actions">
                <button
                    className="btn" type="button" aria-pressed={following} disabled={lost}
                    title="Keep this aircraft centred (F)" onClick={engine.toggleFollowing}
                >
                    Follow
                </button>
                <button className="btn" type="button" disabled={lost} title="Centre the map on this aircraft" onClick={engine.centerOnSelected}>
                    Centre
                </button>
                <button
                    className="btn" type="button" disabled={lost}
                    aria-pressed={pathHex === a.hex && pathState !== "error"}
                    title="Show the full path of this flight"
                    onClick={() => (pathHex === a.hex && pathState !== "error" ? engine.clearHistory() : engine.showPath(a.hex))}
                >
                    {pathHex === a.hex && pathState === "loading" ? "Path…" : "Path"}
                </button>
            </div>

            <button
                className="more-toggle" type="button" aria-expanded={moreOpen} aria-controls="moreDetails"
                onClick={() => setMoreOpen(!moreOpen)}
            >
                {moreOpen ? "Hide details" : "More details"}
                <ChevronDown />
            </button>

            {moreOpen && <MoreDetails a={a} center={center} route={route} />}
        </aside>
    );
}

/** Departure → arrival, fetched once per callsign (cached for the session). */
function RouteSummary({ route }) {
    if (route.state === "loading") {
        return <div className="route route--muted">Looking up route…</div>;
    }
    if (!route.origin && !route.destination) {
        return <div className="route route--muted">Route unknown</div>;
    }
    return (
        <div className="route">
            <RouteEnd label="From" airport={route.origin} />
            <svg className="route__arrow" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 12h15M14 7l5 5-5 5" /></svg>
            <RouteEnd label="To" airport={route.destination} align="end" />
        </div>
    );
}

function RouteEnd({ label, airport, align }) {
    return (
        <div className={align === "end" ? "route__end route__end--right" : "route__end"} title={airport?.name || ""}>
            <span className="readout__label">{label}</span>
            <span className="route__code mono">{airport?.iata || airport?.icao || "—"}</span>
            <span className="route__city">{airport?.city || airport?.name || ""}</span>
        </div>
    );
}

const routeCache = new Map(); // callsign -> { origin, destination, airline } | Promise

/** Looks up the scheduled route for a callsign through /api/route. Local UI state, not engine state. */
function useFlightRoute(callsign) {
    const [, force] = useState(0);
    useEffect(() => {
        if (!callsign || routeCache.has(callsign)) return;
        let live = true;
        const pending = fetch(`/api/route?callsign=${encodeURIComponent(callsign)}`)
            .then((r) => (r.ok ? r.json() : null))
            .catch(() => null)
            .then((body) => {
                const value = body && !body.error ? body : { origin: null, destination: null, failed: true };
                routeCache.set(callsign, value);
                // A failed lookup may be retried when the aircraft is selected again later.
                if (value.failed) setTimeout(() => routeCache.get(callsign) === value && routeCache.delete(callsign), 60000);
                if (live) force((n) => n + 1);
            });
        routeCache.set(callsign, pending);
        return () => { live = false; };
    }, [callsign]);

    if (!callsign) return { state: "none", origin: null, destination: null };
    const entry = routeCache.get(callsign);
    if (!entry || entry instanceof Promise) return { state: "loading", origin: null, destination: null };
    return { state: "ready", ...entry };
}

function MoreDetails({ a, center, route }) {
    const now = useNow(1000); // keeps "Last update" fresh
    const track = fmt.track(a);
    const vr = fmt.verticalRate(a);
    return (
        <div className="more" id="moreDetails">
            <div className="readout">
                <div>
                    <span className="readout__label">Track</span>
                    <span className="readout__value mono">
                        <svg className="compass" viewBox="0 0 24 24" aria-hidden="true" style={{ transform: `rotate(${a.track ?? 0}deg)` }}>
                            <path d="M12 3l5 16-5-3.5L7 19z" />
                        </svg>
                        <span>{track.value}</span>
                    </span>
                    <span className="readout__sub mono">{track.sub}</span>
                </div>
                <Readout label="Vertical" value={vr.value} sub={vr.sub} cls={vr.cls} />
            </div>

            <div className="facts">
                {factGroups(a, center, now, route).map(({ title, rows }) => (
                    <section key={title}>
                        <h3>{title}</h3>
                        <dl>
                            {rows.map(([label, value, cls]) => (
                                <Fact key={label} label={label} value={value} cls={cls} />
                            ))}
                        </dl>
                    </section>
                ))}
                <a
                    className="btn btn--quiet facts__link" target="_blank" rel="noopener" title="Open full history on globe.adsb.fi"
                    href={`https://globe.adsb.fi/?icao=${encodeURIComponent(a.hex)}`}
                >
                    Full history on adsb.fi
                    <External />
                </a>
            </div>
        </div>
    );
}

function Readout({ label, value, sub, cls = "" }) {
    return (
        <div>
            <span className="readout__label">{label}</span>
            <span className={`readout__value mono ${cls}`.trim()}>{value}</span>
            <span className="readout__sub mono">{sub}</span>
        </div>
    );
}

function Fact({ label, value, cls }) {
    return (
        <>
            <dt>{label}</dt>
            <dd className={cls || undefined}>{value}</dd>
        </>
    );
}

function factGroups(a, center, now, route) {
    const raw = a.raw;
    const groups = [];
    const group = (title) => {
        const rows = [];
        groups.push({ title, rows });
        return (label, value, cls) => value != null && value !== "" && rows.push([label, value, cls]);
    };

    const flight = group("Flight");
    const airportName = (ap) => ap && [ap.name, ap.country].filter(Boolean).join(", ");
    flight("Departure", airportName(route.origin));
    flight("Arrival", airportName(route.destination));
    flight("Squawk", raw.squawk, a.emergency ? "is-danger" : "");
    if (Number.isFinite(raw.nav_altitude_mcp)) flight("Selected altitude", `${nf.format(raw.nav_altitude_mcp)} ft`);
    if (Number.isFinite(raw.ias)) flight("Airspeed", `${raw.ias} kt IAS${Number.isFinite(raw.tas) ? ` · ${raw.tas} TAS` : ""}`);
    if (Number.isFinite(raw.mach)) flight("Mach", raw.mach.toFixed(3));
    if (Number.isFinite(raw.ws) && Number.isFinite(raw.wd)) flight("Wind", `${String(raw.wd).padStart(3, "0")}° / ${raw.ws} kt`);
    if (Number.isFinite(raw.oat)) flight("Outside air", `${raw.oat} °C`);

    const aircraft = group("Aircraft");
    aircraft("Type code", raw.t);
    aircraft("Category", CATEGORY_NAMES[raw.category]);
    aircraft("Registration", raw.r);
    aircraft("Operator", raw.ownOp);
    aircraft("Built", raw.year);
    aircraft("ICAO address", a.hex.toUpperCase());

    const position = group("Position");
    if (center) {
        const d = distance(center.lat, center.lon, raw.lat, raw.lon) / NM_TO_M;
        const b = bearing(center.lat, center.lon, raw.lat, raw.lon);
        position("From centre", `${d.toFixed(1)} NM ${compassPoint(b)}`);
    }
    position("Coordinates", `${raw.lat.toFixed(4)}, ${raw.lon.toFixed(4)}`);
    position("Source", SOURCES[raw.type]);
    if (Number.isFinite(raw.rssi)) position("Signal", `${raw.rssi.toFixed(1)} dBFS`);
    position("Last update", fmt.ago(Math.max(0, (Math.max(now, performance.now()) - a.fix.time) / 1000)));

    return groups.filter((g) => g.rows.length);
}
