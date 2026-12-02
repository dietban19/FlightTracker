"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { AIRPORTS } from "@/lib/radar/config";
import { useEngine, useRadar, cx } from "./RadarContext";
import { ChevronDown, Crosshair } from "./Icons";

/** Airport combobox with filter, keyboard navigation and "Use my location". */
export default function LocationPicker({ open, setOpen }) {
    const engine = useEngine();
    const location = useRadar((s) => s.settings.location);
    const [query, setQuery] = useState("");
    const [activeIndex, setActiveIndex] = useState(0);
    const [locating, setLocating] = useState(false);
    const comboRef = useRef(null);
    const buttonRef = useRef(null);
    const filterRef = useRef(null);
    const listRef = useRef(null);

    const matches = useMemo(() => {
        const q = query.trim().toLowerCase();
        return AIRPORTS.filter((a) => `${a.code} ${a.name}`.toLowerCase().includes(q));
    }, [query]);

    // Fresh filter each time the menu opens.
    useEffect(() => {
        if (!open) return;
        setQuery("");
        setActiveIndex(0);
        filterRef.current?.focus();
    }, [open]);

    // Close on outside click.
    useEffect(() => {
        if (!open) return;
        const onPointerDown = (e) => {
            if (!comboRef.current?.contains(e.target)) setOpen(false);
        };
        document.addEventListener("pointerdown", onPointerDown);
        return () => document.removeEventListener("pointerdown", onPointerDown);
    }, [open, setOpen]);

    const moveActive = (delta) => {
        if (!matches.length) return;
        const next = (activeIndex + delta + matches.length) % matches.length;
        setActiveIndex(next);
        listRef.current?.querySelector(`#loc-${matches[next].code}`)?.scrollIntoView({ block: "nearest" });
    };

    const choose = (airport) => {
        setOpen(false);
        engine.setLocation(
            { name: `${airport.name} (${airport.code})`, code: airport.code, lat: airport.lat, lon: airport.lon },
            { fly: true }
        );
    };

    const onFilterKeyDown = (e) => {
        if (e.key === "ArrowDown") { e.preventDefault(); moveActive(1); }
        else if (e.key === "ArrowUp") { e.preventDefault(); moveActive(-1); }
        else if (e.key === "Enter") { if (matches[activeIndex]) choose(matches[activeIndex]); }
        else if (e.key === "Escape") {
            e.stopPropagation();
            setOpen(false);
            buttonRef.current?.focus();
        }
    };

    const locateMe = () => {
        if (!navigator.geolocation) {
            engine.reportFailure("Location isn't available in this browser");
            return;
        }
        setLocating(true);
        navigator.geolocation.getCurrentPosition(
            (pos) => {
                setLocating(false);
                setOpen(false);
                engine.setLocation(
                    { name: "My location", code: null, lat: pos.coords.latitude, lon: pos.coords.longitude },
                    { fly: true }
                );
            },
            (err) => {
                setLocating(false);
                engine.reportFailure(err.code === 1 ? "Location permission denied" : "Couldn't get your location");
            },
            { enableHighAccuracy: false, timeout: 10000, maximumAge: 300000 }
        );
    };

    const active = matches[activeIndex];

    return (
        <div className="combo" ref={comboRef}>
            <span className="label" id="locationLabel">Area</span>
            <button
                className="field" id="locationButton" type="button" ref={buttonRef}
                aria-haspopup="listbox" aria-expanded={open} aria-labelledby="locationLabel locationButton"
                onClick={() => setOpen(!open)}
            >
                <span>{location.name}</span>
                <ChevronDown />
            </button>
            <div className="menu" hidden={!open}>
                <input
                    className="input" type="search" placeholder="Search airports" ref={filterRef}
                    autoComplete="off" aria-label="Filter airports" aria-controls="locationList"
                    aria-activedescendant={active ? `loc-${active.code}` : undefined}
                    value={query}
                    onChange={(e) => { setQuery(e.target.value); setActiveIndex(0); }}
                    onKeyDown={onFilterKeyDown}
                />
                <button className="menu__action" type="button" disabled={locating} onClick={locateMe}>
                    <Crosshair />
                    <span>{locating ? "Locating…" : "Use my location"}</span>
                </button>
                <ul className="menu__list" id="locationList" role="listbox" aria-label="Airports" ref={listRef}>
                    {matches.map((a, i) => (
                        <li
                            key={a.code} id={`loc-${a.code}`} role="option"
                            aria-selected={location.code === a.code}
                            className={cx(i === activeIndex && "is-active")}
                            onClick={() => choose(a)}
                        >
                            <span>{a.name}</span>
                            <span className="code">{a.code}</span>
                        </li>
                    ))}
                    {!matches.length && (
                        <li style={{ color: "var(--text-faint)", cursor: "default" }}>No airports match</li>
                    )}
                </ul>
            </div>
        </div>
    );
}
