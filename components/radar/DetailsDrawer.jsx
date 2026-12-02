"use client";

import { useEffect, useRef } from "react";
import { distance, bearing, compassPoint, NM_TO_M } from "@/lib/radar/geo";
import { fmt, nf, titleCase, SOURCES, CATEGORY_NAMES } from "@/lib/radar/format";
import { useEngine, useRadar, useNow } from "./RadarContext";
import { Close, External } from "./Icons";

/** The selected aircraft: readouts, actions and grouped facts. */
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
    const now = useNow(1000); // keeps "Last update" fresh
    const ref = useRef(null);

    // Scroll back to the top when switching to a different aircraft.
    useEffect(() => {
        if (ref.current) ref.current.scrollTop = 0;
    }, [selectedHex]);

    if (!selectedHex || !a) return <aside className="drawer" aria-label="Selected aircraft" hidden ref={ref} />;

    const raw = a.raw;
    const alt = fmt.altitude(a);
    const speed = fmt.speed(raw);
    const track = fmt.track(a);
    const vr = fmt.verticalRate(a);
    const alertText = lost ? "Signal lost — this aircraft is no longer being tracked." : a.emergency;

    return (
        <aside className="drawer" aria-label="Selected aircraft" ref={ref}>
            <header className="drawer__head">
                <div className="drawer__title">
                    <h2 className="callsign mono">{a.label}</h2>
                    <p className="operator">{raw.ownOp || ""}</p>
                    <p className="meta">{[titleCase(raw.desc) || raw.t, raw.r].filter(Boolean).join("  ·  ")}</p>
                </div>
                <button className="icon-btn" type="button" title="Close (Esc)" aria-label="Close details" onClick={engine.deselect}>
                    <Close />
                </button>
            </header>

            <p className="alert" role="alert" hidden={!alertText}>{alertText || ""}</p>

            <div className="readout">
                <Readout label="Altitude" value={alt.value} sub={alt.sub} />
                <Readout label="Speed" value={speed.value} sub={speed.sub} />
                <div>
                    <span className="readout__label">Track</span>
                    <span className="readout__value mono">
                        <svg className="compass" viewBox="0 0 24 24" aria-hidden="true" style={{ transform: `rotate(${a.fix?.track ?? 0}deg)` }}>
                            <path d="M12 3l5 16-5-3.5L7 19z" />
                        </svg>
                        <span>{track.value}</span>
                    </span>
                    <span className="readout__sub mono">{track.sub}</span>
                </div>
                <Readout label="Vertical" value={vr.value} sub={vr.sub} cls={vr.cls} />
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
                <a
                    className="btn btn--quiet" target="_blank" rel="noopener" title="Open full history on globe.adsb.fi"
                    href={`https://globe.adsb.fi/?icao=${encodeURIComponent(a.hex)}`}
                >
                    History
                    <External />
                </a>
            </div>

            <div className="facts">
                {factGroups(a, center, now).map(({ title, rows }) => (
                    <section key={title}>
                        <h3>{title}</h3>
                        <dl>
                            {rows.map(([label, value, cls]) => (
                                <Fact key={label} label={label} value={value} cls={cls} />
                            ))}
                        </dl>
                    </section>
                ))}
            </div>
        </aside>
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

function factGroups(a, center, now) {
    const raw = a.raw;
    const groups = [];
    const group = (title) => {
        const rows = [];
        groups.push({ title, rows });
        return (label, value, cls) => value != null && value !== "" && rows.push([label, value, cls]);
    };

    const flight = group("Flight");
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
    position("Last update", fmt.ago(Math.max(0, (Math.max(now, performance.now()) - a.fix.t) / 1000)));

    return groups.filter((g) => g.rows.length);
}
