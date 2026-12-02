"use client";

import { useEffect, useRef } from "react";
import { altitudeColor, rgbCss } from "@/lib/radar/colors";
import { useEngine, useRadar } from "./RadarContext";
import { ChevronDown } from "./Icons";

const RADIUS_MIN = 10;
const RADIUS_MAX = 250;

export function RadiusControl() {
    const engine = useEngine();
    const radius = useRadar((s) => s.settings.radius);
    const inputRef = useRef(null);

    // React's onChange fires on every input; refetch only on the native "change" (slider released).
    useEffect(() => {
        const input = inputRef.current;
        input.addEventListener("change", engine.commitRadius);
        return () => input.removeEventListener("change", engine.commitRadius);
    }, [engine]);

    const pct = ((radius - RADIUS_MIN) / (RADIUS_MAX - RADIUS_MIN)) * 100;

    return (
        <div className="range-row">
            <label className="label" htmlFor="radius">Radius</label>
            <input
                className="range" id="radius" type="range" ref={inputRef}
                min={RADIUS_MIN} max={RADIUS_MAX} step="5" value={radius}
                style={{ "--fill": `${pct}%` }}
                onChange={(e) => engine.previewRadius(Number(e.target.value))}
            />
            <output className="mono" htmlFor="radius">{radius} NM</output>
        </div>
    );
}

const BASEMAP_OPTIONS = [["dark", "Dark"], ["light", "Light"], ["satellite", "Satellite"]];
const TOGGLES = [["labels", "Labels"], ["trails", "Trails"], ["stems", "Altitude lines"], ["ground", "Ground vehicles"]];

export function DisplayOptions() {
    const engine = useEngine();
    const settings = useRadar((s) => s.settings);

    return (
        <details className="display">
            <summary>
                <span>Display</span>
                <ChevronDown />
            </summary>
            <div className="display__body">
                <div className="option-row">
                    <span className="label">Map</span>
                    <div className="seg" role="radiogroup" aria-label="Base map">
                        {BASEMAP_OPTIONS.map(([key, label]) => (
                            <button
                                key={key} type="button" role="radio" aria-checked={settings.basemap === key}
                                onClick={() => engine.setBasemap(key)}
                            >
                                {label}
                            </button>
                        ))}
                    </div>
                </div>
                <div className="checks">
                    {TOGGLES.map(([key, label]) => (
                        <label className="check" key={key}>
                            <input
                                type="checkbox" checked={Boolean(settings[key])}
                                onChange={(e) => engine.setOption(key, e.target.checked)}
                            />
                            <span>{label}</span>
                        </label>
                    ))}
                </div>
            </div>
        </details>
    );
}

/** Altitude key: discrete steps every 5,000 ft read as data rather than decoration. */
export function Legend() {
    return (
        <div className="legend" aria-label="Altitude colour key">
            <div className="legend__scale">
                {[0, 5, 10, 15, 20, 25, 30, 35, 40].map((k) => (
                    <span key={k} style={{ background: rgbCss(altitudeColor(k * 1000 + 1)) }} />
                ))}
            </div>
            <div className="legend__ticks mono">
                <span>0 ft</span><span>10k</span><span>20k</span><span>30k</span><span>40k+</span>
            </div>
        </div>
    );
}
