"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { rgbCss } from "@/lib/radar/colors";
import { distance } from "@/lib/radar/geo";
import { nf } from "@/lib/radar/format";
import { useEngine, useRadar } from "./RadarContext";
import { Search, ChevronDown } from "./Icons";

const SORTS = {
    distance: (x, y) => x.dist - y.dist,
    altitude: (x, y) => (y.a.altFt ?? -1) - (x.a.altFt ?? -1),
    speed: (x, y) => (y.a.raw.gs ?? -1) - (x.a.raw.gs ?? -1),
    callsign: (x, y) => x.a.label.localeCompare(y.a.label)
};

export default function AircraftList({ open, setOpen, filterRef }) {
    const engine = useEngine();
    const items = useRadar((s) => s.items);
    const dataVersion = useRadar((s) => s.dataVersion); // aircraft objects mutate in place
    const selectedHex = useRadar((s) => s.selectedHex);
    const center = useRadar((s) => s.settings.location);
    const [query, setQuery] = useState("");
    const [sort, setSort] = useState("distance");
    const rowRefs = useRef(new Map());

    const rows = useMemo(() => {
        const q = query.trim().toLowerCase();
        const out = [];
        for (const a of items) {
            const raw = a.raw;
            if (q) {
                const haystack = `${a.callsign} ${raw.r ?? ""} ${raw.t ?? ""} ${raw.desc ?? ""} ${raw.ownOp ?? ""} ${a.hex}`.toLowerCase();
                if (!haystack.includes(q)) continue;
            }
            out.push({ a, dist: distance(center.lat, center.lon, raw.lat, raw.lon) });
        }
        const by = SORTS[sort];
        // Emergencies always float to the top.
        out.sort((x, y) => (y.a.emergency ? 1 : 0) - (x.a.emergency ? 1 : 0) || by(x, y));
        return out;
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [items, dataVersion, query, sort, center]);

    useEffect(() => {
        if (selectedHex) rowRefs.current.get(selectedHex)?.scrollIntoView({ block: "nearest" });
    }, [selectedHex]);

    const onRowKeyDown = (e, hex) => {
        if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            engine.select(hex, { reveal: true });
        } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault();
            const li = e.currentTarget;
            (e.key === "ArrowDown" ? li.nextElementSibling : li.previousElementSibling)?.focus();
        }
    };

    return (
        <section className={open ? "traffic is-open" : "traffic"} aria-label="Aircraft list">
            <div className="traffic__head">
                <button
                    className="btn traffic__toggle" type="button" aria-expanded={open} aria-controls="listBody"
                    title="Show or hide the aircraft list ( / )" onClick={() => setOpen(!open)}
                >
                    {open ? "Hide aircraft" : "Show aircraft"} <span className="count mono">{items.length}</span>
                    <ChevronDown />
                </button>
                {open && (
                    <select className="select-plain" aria-label="Sort aircraft" value={sort} onChange={(e) => setSort(e.target.value)}>
                        <option value="distance">Nearest</option>
                        <option value="altitude">Highest</option>
                        <option value="speed">Fastest</option>
                        <option value="callsign">A–Z</option>
                    </select>
                )}
            </div>
            <div className="traffic__body" id="listBody" hidden={!open}>
                <div className="search">
                    <Search />
                    <input
                        type="search" placeholder="Callsign, registration, type" autoComplete="off"
                        aria-label="Filter aircraft" ref={filterRef}
                        value={query} onChange={(e) => setQuery(e.target.value)}
                    />
                    <kbd>/</kbd>
                </div>
                <ul className="aircraft-list" role="listbox" aria-label="Tracked aircraft">
                    {rows.map(({ a }) => (
                        <AircraftRow
                            key={a.hex}
                            a={a}
                            selected={a.hex === selectedHex}
                            rowRefs={rowRefs}
                            onSelect={() => engine.select(a.hex, { reveal: true })}
                            onKeyDown={(e) => onRowKeyDown(e, a.hex)}
                        />
                    ))}
                </ul>
                <p className="empty" hidden={rows.length > 0}>
                    {items.length ? "No aircraft match your search." : "No aircraft in this area right now."}
                </p>
            </div>
        </section>
    );
}

function AircraftRow({ a, selected, rowRefs, onSelect, onKeyDown }) {
    const raw = a.raw;
    const altitude = a.onGround ? "GND" : a.altFt != null ? `${nf.format(Math.round(a.altFt / 100) * 100)} ft` : "—";
    return (
        <li
            ref={(el) => {
                if (el) rowRefs.current.set(a.hex, el);
                else rowRefs.current.delete(a.hex);
            }}
            tabIndex={0}
            role="option"
            aria-selected={selected}
            className={a.emergency ? "emergency" : undefined}
            onClick={onSelect}
            onKeyDown={onKeyDown}
        >
            <span className="dot" style={{ background: rgbCss(a.color) }} />
            <div>
                <div className="primary">{a.label}</div>
                <div className="secondary">{[raw.t, raw.r, raw.ownOp].filter(Boolean).join(" · ") || "Unknown type"}</div>
            </div>
            <div className="meta">
                <strong>{altitude}</strong>
                <span>{Number.isFinite(raw.gs) ? `${Math.round(raw.gs)} kt` : ""}</span>
            </div>
        </li>
    );
}
