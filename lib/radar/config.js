// Static configuration: presets, base maps and tuning constants.

export const AIRPORTS = [
    { code: "YEG", name: "Edmonton", lat: 53.3097, lon: -113.5800 },
    { code: "YYC", name: "Calgary", lat: 51.1215, lon: -114.0076 },
    { code: "YVR", name: "Vancouver", lat: 49.1947, lon: -123.1792 },
    { code: "YYZ", name: "Toronto Pearson", lat: 43.6777, lon: -79.6248 },
    { code: "YUL", name: "Montréal", lat: 45.4706, lon: -73.7408 },
    { code: "JFK", name: "New York JFK", lat: 40.6413, lon: -73.7781 },
    { code: "EWR", name: "Newark", lat: 40.6895, lon: -74.1745 },
    { code: "BOS", name: "Boston", lat: 42.3656, lon: -71.0096 },
    { code: "ORD", name: "Chicago O'Hare", lat: 41.9742, lon: -87.9073 },
    { code: "ATL", name: "Atlanta", lat: 33.6407, lon: -84.4277 },
    { code: "DFW", name: "Dallas/Fort Worth", lat: 32.8998, lon: -97.0403 },
    { code: "DEN", name: "Denver", lat: 39.8561, lon: -104.6737 },
    { code: "LAX", name: "Los Angeles", lat: 33.9416, lon: -118.4085 },
    { code: "SFO", name: "San Francisco", lat: 37.6213, lon: -122.3790 },
    { code: "SEA", name: "Seattle", lat: 47.4502, lon: -122.3088 },
    { code: "MIA", name: "Miami", lat: 25.7959, lon: -80.2870 },
    { code: "TPA", name: "Tampa", lat: 27.9755, lon: -82.5332 },
    { code: "LHR", name: "London Heathrow", lat: 51.4700, lon: -0.4543 },
    { code: "CDG", name: "Paris CDG", lat: 49.0097, lon: 2.5479 },
    { code: "AMS", name: "Amsterdam", lat: 52.3105, lon: 4.7683 },
    { code: "FRA", name: "Frankfurt", lat: 50.0379, lon: 8.5622 },
    { code: "DXB", name: "Dubai", lat: 25.2532, lon: 55.3657 },
    { code: "SIN", name: "Singapore", lat: 1.3644, lon: 103.9915 },
    { code: "HKG", name: "Hong Kong", lat: 22.3080, lon: 113.9185 },
    { code: "HND", name: "Tokyo Haneda", lat: 35.5494, lon: 139.7798 },
    { code: "SYD", name: "Sydney", lat: -33.9399, lon: 151.1753 },
        { code: "SRC", name: "Searcy", lat: 35.2106, lon: -91.7375 },
];

export const BASEMAPS = {
    dark: "https://basemaps.cartocdn.com/gl/dark-matter-gl-style/style.json",
    light: "https://basemaps.cartocdn.com/gl/positron-gl-style/style.json",
    satellite: {
        version: 8,
        sources: {
            imagery: {
                type: "raster",
                tiles: ["https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}"],
                tileSize: 256,
                maxzoom: 19,
                attribution: "Imagery © Esri, Maxar, Earthstar Geographics"
            },
            labels: {
                type: "raster",
                tiles: ["https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}"],
                tileSize: 256,
                maxzoom: 19,
                attribution: "Labels © Esri"
            }
        },
        layers: [
            { id: "imagery", type: "raster", source: "imagery" },
            { id: "labels", type: "raster", source: "labels" }
        ]
    }
};

export const POLL_INTERVAL_MS = 2000;
export const MAX_BACKOFF_MS = 30000;
export const STALE_AFTER_S = 30;         // dim aircraft we haven't heard from in a while
export const RETAIN_MISSING_S = 20;      // keep an aircraft this long after it drops out of the responses
export const TRAIL_MAX_POINTS = 240;

// Aircraft motion (lib/radar/motion.js). Seconds, metres, m/s and degrees.
export const MOTION = {
    // History and display delay
    maxFixes: 6,                 // position fixes kept per aircraft (more while still on screen)
    expectedGapS: 2,             // assumed reporting interval until one is measured (the poll interval)
    expectedLagS: 1.5,           // assumed report latency until one is measured
    delayMarginS: 0.5,           // added to interval + latency (+ 2× latency jitter) to get the delay
    minDelayS: 2,
    maxDelayS: 12,
    gapEmaAlpha: 0.25,           // smoothing of the measured reporting interval
    lagEmaAlpha: 0.25,           // smoothing of the measured latency and its jitter
    coverageHoleS: 10,           // gaps longer than this (and > 3× the average) don't count as cadence

    // Display clock
    clockSlewS: 3,               // time constant for catching up with a changed delay
    clockMinRate: 0.9,           // display clock speed limits while catching up. Aircraft appear up to
    clockMaxRate: 1.1,           //   10% slow or fast meanwhile; always > 0, so never rewinding
    clockResetS: 15,             // re-sync instead of slewing when this far off
    idleResetS: 1,               // re-sync after a pause in rendering (hidden tab)

    // Interpolation
    hermiteMaxGapS: 12,          // longer segments are drawn straight
    minChordSpeed: 1,            // slower segments are drawn straight (parked, creeping)
    tangentMaxAngleDeg: 60,      // reported velocities further off the chord are replaced by it
    tangentMaxRatio: 1.6,        // ...and their speed is kept within this factor of the chord speed
    maxCrabDeg: 25,              // largest believable nose-vs-track difference in flight

    // Extrapolation and discontinuities
    maxExtrapolationS: 10,       // dead reckoning past the newest fix, then hold
    maxTurnExtrapolationS: 6,
    maxClimbExtrapolationS: 8,
    resetGapS: 45,               // a gap this long restarts the history
    jumpBaseM: 1000,             // a report further than this (+ jumpPerSecondM × gap) from the
    jumpPerSecondM: 80,          //   expected position is held until a second report confirms it
    maxSpeed: 350,               // used to judge a confirmation when speed is unknown
    duplicateWindowS: 0.75,      // same position within this time = same measurement
    duplicateDistanceM: 2,
    movingSpeed: 3,              // above this, heading follows the path; below, the reported heading
    snapDistanceM: 1500,         // corrections larger than this snap instead of gliding
    reconcileTauS: 0.45,         // spring time constant for gliding out a correction (~2 s to settle)
    altGlitchM: 450,             // a single altitude this far off the expected one is held back
    altConfirmM: 150,            // ...unless the next report agrees with it within this

    // Smoothing of the drawn state (time constants)
    altTauS: 1.5,
    headingTauS: 0.25,
    pitchTauS: 1.2,
    rollTauS: 0.9,

    // Attitude limits
    attitudeMinSpeed: 30,        // no pitch or bank below this speed (taxi, take-off roll)
    minPitchDeg: -10,
    maxPitchDeg: 15,
    maxBankDeg: 35
};

// Model lighting and ground shadows (3D view). The sun is fixed: azimuth is the compass
// direction it shines from, elevation its height above the horizon.
export const SUN = { azimuthDeg: 155, elevationDeg: 55 };
// Per basemap. "light" and "satellite" are daylight maps: a brighter, warmer sun and stronger
// shadows. "dark" reads as night: dimmer, cooler light. Intensities are deck.gl light intensities;
// shadowAlpha is 0–255.
export const LIGHTING = {
    dark: { ambient: 0.55, sun: 1.0, fill: 0.25, sunColor: [215, 225, 255], shadowAlpha: 70 },
    light: { ambient: 0.85, sun: 2.0, fill: 0.35, sunColor: [255, 247, 232], shadowAlpha: 75 },
    satellite: { ambient: 0.8, sun: 2.0, fill: 0.3, sunColor: [255, 247, 232], shadowAlpha: 105 }
};
export const SHADOW_FADE_M = 1200;       // shadows fade out as aircraft climb to this height

export const CAMERA_TAU_S = 0.17;        // follow camera glide time constant
export const PITCH_3D = 60;

export const DEFAULT_SETTINGS = {
    location: { name: "Edmonton (YEG)", code: "YEG", lat: 53.3097, lon: -113.5800 },
    radius: 50,
    view: "2d",
    basemap: "dark",
    labels: true,
    trails: true,
    stems: true,
    ground: false
};
