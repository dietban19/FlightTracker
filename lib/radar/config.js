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
export const MAX_EXTRAPOLATION_S = 20;   // stop dead-reckoning a silent aircraft after this
export const STALE_AFTER_S = 30;         // dim aircraft we haven't heard from in a while
export const TRAIL_MAX_POINTS = 240;
export const CORRECTION_MS = 1200;       // how long a position correction is blended in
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
