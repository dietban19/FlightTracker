"use client";

import { createContext, useContext, useEffect, useState, useSyncExternalStore } from "react";

export const RadarContext = createContext(null);

export function useEngine() {
    const engine = useContext(RadarContext);
    if (!engine) throw new Error("useEngine must be used inside <RadarContext.Provider>");
    return engine;
}

/**
 * Read one slice of the engine snapshot. The selector must return a value that keeps its
 * identity until it changes (a snapshot field or a primitive), or the component re-renders
 * on every engine update.
 */
export function useRadar(selector) {
    const engine = useEngine();
    const read = () => selector(engine.getSnapshot());
    return useSyncExternalStore(engine.subscribe, read, read);
}

/** Re-render every `ms` milliseconds; returns performance.now() at the last tick. */
export function useNow(ms = 1000) {
    const [now, setNow] = useState(() => performance.now());
    useEffect(() => {
        const id = setInterval(() => setNow(performance.now()), ms);
        return () => clearInterval(id);
    }, [ms]);
    return now;
}

export const cx = (...names) => names.filter(Boolean).join(" ");
