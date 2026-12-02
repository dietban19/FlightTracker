"use client";

import { useState } from "react";
import { useEngine, useRadar } from "./RadarContext";
import { Search, Close, Fit } from "./Icons";

const time = (ms) => new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

function duration(ms) {
    const min = Math.max(0, Math.round(ms / 60000));
    return min < 60 ? `${min} min` : `${Math.floor(min / 60)} h ${String(min % 60).padStart(2, "0")} min`;
}

/** Find one aircraft by registration, callsign or hex, and show its full flight path. */
export default function FlightSearch() {
    const engine = useEngine();
    const [query, setQuery] = useState("");

    const onSubmit = (e) => {
        e.preventDefault();
        engine.findFlight(query);
    };

    return (
        <form className="find" role="search" onSubmit={onSubmit}>
            <label className="label" htmlFor="findFlight">Find flight</label>
            <div className="search search--field">
                <Search />
                <input
                    id="findFlight" type="search" placeholder="Registration, callsign or hex" autoComplete="off"
                    spellCheck={false} value={query} onChange={(e) => setQuery(e.target.value)}
                />
                <button className="link-btn" type="submit" disabled={!query.trim()}>Find</button>
            </div>
            <HistoryStatus />
        </form>
    );
}

function HistoryStatus() {
    const engine = useEngine();
    const h = useRadar((s) => s.history);
    if (!h) return null;

    let body;
    if (h.state === "searching") body = <span className="find__muted">Looking up {h.query}…</span>;
    else if (h.state === "loading") body = <span className="find__muted">Loading the flight path of {h.label}…</span>;
    else if (h.state === "error") body = <span className="find__error">{h.message}</span>;
    else if (h.state === "empty") body = <><strong className="mono">{h.label}</strong> <span className="find__muted">{h.message}</span></>;
    else {
        body = (
            <>
                <strong className="mono">{h.label}</strong>
                <span className="find__muted mono">
                    {" "}since {time(h.start)} · {duration(h.end - h.start)} · {h.points} points
                </span>
            </>
        );
    }

    return (
        <div className="find__status" role="status" aria-live="polite">
            <p>{body}</p>
            {h.state === "ready" && (
                <button className="icon-btn" type="button" title="Fit path on map" aria-label="Fit path on map" onClick={engine.fitHistory}>
                    <Fit />
                </button>
            )}
            <button className="icon-btn" type="button" title="Clear" aria-label="Clear flight path" onClick={engine.clearHistory}>
                <Close />
            </button>
        </div>
    );
}
