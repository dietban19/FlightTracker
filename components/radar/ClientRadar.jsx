"use client";

import dynamic from "next/dynamic";

// MapLibre and deck.gl need the browser (window, WebGL), so the app renders client-only.
const FlightRadar = dynamic(() => import("./FlightRadar"), { ssr: false });

export default function ClientRadar() {
    return <FlightRadar />;
}
