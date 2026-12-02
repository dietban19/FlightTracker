"use client";

import { useEffect, useRef, useState } from "react";
import "maplibre-gl/dist/maplibre-gl.css";
import { RadarEngine, isNarrow } from "@/lib/radar/engine";
import { RadarContext, useEngine, useRadar, cx } from "./RadarContext";
import LocationPicker from "./LocationPicker";
import FlightSearch from "./FlightSearch";
import { RadiusControl, DisplayOptions, Legend } from "./SidebarControls";
import AircraftList from "./AircraftList";
import StatusBar from "./StatusBar";
import DetailsDrawer from "./DetailsDrawer";
import { PlaneMark, ChevronLeft, Menu, Fit, Search } from "./Icons";

/** Client-only root: owns the engine and wires it to the map container. */
export default function FlightRadar() {
    const [engine] = useState(() => new RadarEngine());
    return (
        <RadarContext.Provider value={engine}>
            <App />
        </RadarContext.Provider>
    );
}

function App() {
    const engine = useEngine();
    const sidebarOpen = useRadar((s) => s.settings.sidebar !== false);
    const hasDetails = useRadar((s) => Boolean(s.selectedHex));
    const showingPath = useRadar((s) => s.history?.state === "ready");
    const [locationOpen, setLocationOpen] = useState(false);
    const [listOpen, setListOpen] = useState(false); // hidden until asked for
    const mapRef = useRef(null);
    const listFilterRef = useRef(null);

    useEffect(() => {
        engine.mount(mapRef.current);
        return () => engine.destroy();
    }, [engine]);

    // The map keeps its centre on resize, so it shifts only by the change in sidebar width.
    useEffect(() => {
        const id = requestAnimationFrame(() => engine.resize());
        return () => cancelAnimationFrame(id);
    }, [engine, sidebarOpen]);

    // Keyboard shortcuts. Read live values through a ref so the listener is attached once.
    const live = useRef({});
    live.current = { locationOpen, listOpen };
    useEffect(() => {
        const onKeyDown = (e) => {
            const typing = e.target.matches?.("input, select, textarea");
            const { settings, selectedHex } = engine.getSnapshot();
            if (e.key === "Escape") {
                if (live.current.locationOpen) return setLocationOpen(false);
                if (typing) return e.target.blur();
                return engine.deselect();
            }
            if (typing || e.metaKey || e.ctrlKey || e.altKey) return;
            if (e.key === "3") engine.toggleView();
            else if (e.key === "[" && !isNarrow()) engine.setSidebar(settings.sidebar === false);
            else if (e.key === "f" && selectedHex) engine.toggleFollowing();
            else if (e.key === "/") {
                e.preventDefault();
                if (settings.sidebar === false) engine.setSidebar(true);
                setListOpen(true);
                // Focus after the list body is un-hidden.
                requestAnimationFrame(() => listFilterRef.current?.focus());
            }
        };
        document.addEventListener("keydown", onKeyDown);
        return () => document.removeEventListener("keydown", onKeyDown);
    }, [engine]);

    return (
        <div className={cx("app", !sidebarOpen && "sidebar-hidden", hasDetails && "has-details")}>
            <aside className="sidebar" aria-label="Flight radar controls">
                <header className="sidebar__head">
                    <div className="wordmark">
                        <PlaneMark />
                        <span>Flight Radar</span>
                    </div>
                    <button
                        className="icon-btn" id="sidebarClose" type="button" title="Hide sidebar ( [ )"
                        aria-label="Hide sidebar" onClick={() => engine.setSidebar(false)}
                    >
                        <ChevronLeft />
                    </button>
                </header>

                <section className="block">
                    <FlightSearch />
                    <LocationPicker open={locationOpen} setOpen={setLocationOpen} />
                    <RadiusControl />
                    <DisplayOptions />
                </section>

                <AircraftList open={listOpen} setOpen={setListOpen} filterRef={listFilterRef} />

                <footer className="sidebar__foot">
                    <StatusBar />
                    <Legend />
                </footer>
            </aside>

            <main className="stage">
                <div id="map" ref={mapRef} aria-label="Flight map" role="application" />

                <button
                    className="map-btn sidebar-open" type="button" title="Show sidebar ( [ )" aria-label="Show sidebar"
                    hidden={sidebarOpen} onClick={() => engine.setSidebar(true)}
                >
                    <Menu />
                </button>

                <MapTools />
                <SearchAreaButton />
                <HoverTip />
                <DetailsDrawer />

                <p className="credit">
                    Data <a href="https://adsb.fi" target="_blank" rel="noopener">adsb.fi</a>
                    {showingPath && <> · Path <a href="https://opensky-network.org" target="_blank" rel="noopener">OpenSky Network</a></>}
                </p>
            </main>
        </div>
    );
}

function MapTools() {
    const engine = useEngine();
    const view = useRadar((s) => s.settings.view);
    return (
        <div className="map-tools" role="toolbar" aria-label="Map view">
            <div className="seg seg--map" role="radiogroup" aria-label="View mode">
                <button type="button" role="radio" aria-checked={view === "2d"} title="Flat map (3)" onClick={() => engine.setView("2d")}>2D</button>
                <button type="button" role="radio" aria-checked={view === "3d"} title="3D aircraft (3)" onClick={() => engine.setView("3d")}>3D</button>
            </div>
            <button className="map-btn" type="button" title="Fit search area" aria-label="Fit search area" onClick={engine.resetView}>
                <Fit />
            </button>
        </div>
    );
}

function SearchAreaButton() {
    const engine = useEngine();
    const visible = useRadar((s) => s.searchAreaVisible);
    return (
        <button className="map-btn search-area" type="button" hidden={!visible} onClick={engine.searchThisArea}>
            <Search />
            Search this area
        </button>
    );
}

function HoverTip() {
    const hover = useRadar((s) => s.hover);
    if (!hover) return null;
    return (
        <div className="hover-tip" role="tooltip" style={{ left: hover.x, top: hover.y }}>
            <strong>{hover.label}</strong>
            <span> {hover.sub}</span>
        </div>
    );
}
